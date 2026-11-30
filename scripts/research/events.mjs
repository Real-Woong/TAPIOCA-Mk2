#!/usr/bin/env node
// 연구용: ver2-v1 발견 신호(A)를 «이벤트 성격»별로 쪼개 10일 시장초과수익을 비교합니다. 운영과 무관(읽기 전용).
//
// 사전 고정(시도 횟수를 늘리지 않으려고 분류를 미리 정해 둠 — 4분류, 주 지표는 10일 하나):
//   WIDE      그날 RVOL≥3 종목이 전체의 8% 이상인 시장 전체 급증일
//   CALENDAR  분기 만기일(3·6·9·12월 셋째 금요일) 또는 러셀 재조정일(6월 넷째 금요일) — 날짜 규칙 근사
//   GAP       급증일 시가가 전일 종가 대비 ±5% 이상 (실적·뉴스 이벤트의 대리 지표; 실적일 데이터는 아직 없음)
//   CLEAN     위 셋 어디에도 해당하지 않는 신호
// 우선순위: WIDE > CALENDAR > GAP > CLEAN (겹치면 앞 분류).
// 가설(사전): CLEAN 이 가장 낫다. 그렇지 않으면 가설 기각으로 기록.

import fs from "node:fs";

import { evaluateDay } from "../../src/compute/indicators.js";
import { SETTINGS } from "../../src/compute/settings.js";

const file = "data/research/bars-5y.jsonl";
const HOR = [5, 10, 20];
const bars = new Map();
const avgV = (a, from, to) => { let s = 0; for (let k = from; k < to; k += 1) s += a[k].v; return s / (to - from); };
for (const line of fs.readFileSync(file, "utf8").split("\n")) {
  if (!line.trim()) continue;
  const r = JSON.parse(line);
  if (r.suspect || r.bars.length < 250) continue;
  let jump = false;
  for (let i = 5; i < r.bars.length - 5; i += 1) {
    const x = r.bars[i].c / r.bars[i - 1].c;
    if (x >= 0.4 && x <= 2.5) continue;
    const vr = avgV(r.bars, i, i + 5) / Math.max(1, avgV(r.bars, i - 5, i));
    if (x * vr > 0.5 && x * vr < 2) { jump = true; break; }
  }
  if (!jump) bars.set(r.ticker, r.bars);
}

const ev = [];
for (const [t, b] of bars) {
  for (let i = SETTINGS.rvolWindow; i < b.length; i += 1) {
    const d = evaluateDay(b, i);
    if (!d) continue;
    const rec = { t, date: d.date, p: d.pass, all: d.all, gap: b[i].o / b[i - 1].c - 1 };
    for (const k of HOR) rec[`f${k}`] = i + k < b.length ? b[i + k].c / b[i].c - 1 : null;
    ev.push(rec);
  }
}
const byDate = new Map();
for (const e of ev) { const r = byDate.get(e.date) ?? { n: 0, s: 0 }; r.n += 1; if (e.p.rvol) r.s += 1; byDate.set(e.date, r); }
const wide = new Set([...byDate].filter(([, r]) => r.s / r.n >= 0.08).map(([d]) => d));
const dates = [...byDate.keys()].sort();
const dateIdx = new Map(dates.map((d, i) => [d, i]));

const base = {};
for (const k of HOR) {
  const m = new Map();
  for (const e of ev) if (e.p.addv20 && e[`f${k}`] !== null) { const r = m.get(e.date) ?? [0, 0]; r[0] += e[`f${k}`]; r[1] += 1; m.set(e.date, r); }
  base[k] = new Map([...m].map(([d, [s, n]]) => [d, s / n]));
}

function nthFriday(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  return d.getUTCDay() === 5 && Math.ceil(d.getUTCDate() / 7) === n;
}
function calendar(date) {
  const m = Number(date.slice(5, 7));
  if ([3, 6, 9, 12].includes(m) && nthFriday(date, 3)) return true;
  return m === 6 && nthFriday(date, 4);
}
function classify(e) {
  if (wide.has(e.date)) return "WIDE";
  if (calendar(e.date)) return "CALENDAR";
  if (Math.abs(e.gap) >= 0.05) return "GAP";
  return "CLEAN";
}

function cooldown(list, gap = 20) {
  const last = new Map();
  const out = [];
  for (const e of [...list].sort((x, y) => x.date.localeCompare(y.date))) {
    const i = dateIdx.get(e.date);
    if (last.has(e.t) && i - last.get(e.t) < gap) continue;
    last.set(e.t, i);
    out.push(e);
  }
  return out;
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
function stat(list, k) {
  const perDate = new Map();
  for (const e of list) {
    const b = base[k].get(e.date);
    if (e[`f${k}`] === null || b === undefined) continue;
    const r = perDate.get(e.date) ?? [];
    r.push(e[`f${k}`] - b);
    perDate.set(e.date, r);
  }
  const ds = [...perDate.values()].map(mean);
  const n = [...perDate.values()].reduce((s, a) => s + a.length, 0);
  if (ds.length < 5) return `n=${n}(${ds.length}일) 표본부족`;
  const m = mean(ds), se = sd(ds) / Math.sqrt(ds.length);
  return `n=${String(n).padStart(4)}(${String(ds.length).padStart(3)}일) 초과 ${(m * 100).toFixed(2).padStart(6)}% t=${(m / se).toFixed(2).padStart(5)} 날짜승률 ${(ds.filter((x) => x > 0).length / ds.length * 100).toFixed(0)}%`;
}

const A = cooldown(ev.filter((e) => e.all));
console.log(`신호 A (쿨다운 20일 후) ${A.length}건 · 종목 ${new Set(A.map((e) => e.t)).size}개`);
const groups = { WIDE: [], CALENDAR: [], GAP: [], CLEAN: [] };
for (const e of A) groups[classify(e)].push(e);
for (const [name, list] of Object.entries(groups)) {
  console.log(`\n${name}  (${list.length}건, 종목 ${new Set(list.map((e) => e.t)).size}개)`);
  for (const k of HOR) console.log(`  ${String(k).padStart(2)}일 ${stat(list, k)}`);
}
// 대조군: 같은 분류 규칙을 «급증 없는 유동+횡보+CLV»에도 적용해 CLEAN 끼리 비교
const D = cooldown(ev.filter((e) => !e.p.rvol && e.p.addv20 && e.p.return20 && e.p.range20 && e.p.clv));
const dClean = D.filter((e) => classify(e) === "CLEAN");
console.log(`\n대조군 D(급증 없음) CLEAN  (${dClean.length}건)`);
for (const k of HOR) console.log(`  ${String(k).padStart(2)}일 ${stat(dClean, k)}`);
// 전후반 안정성 (CLEAN)
const mid = dates[dates.length >> 1];
console.log(`\nCLEAN 전반(~${mid}) / 후반 10일`);
console.log(`  전반 ${stat(groups.CLEAN.filter((e) => e.date <= mid), 10)}\n  후반 ${stat(groups.CLEAN.filter((e) => e.date > mid), 10)}`);
