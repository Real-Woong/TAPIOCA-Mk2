#!/usr/bin/env node
// 연구용 백테스트: data/research/bars-<range>.jsonl (fetch-long.mjs 가 받은 장기 일봉) 위에서
// 전략 ver2-v1 을 «규칙을 바꾸지 않고» 재생해 성과를 대조군과 비교합니다. 운영 파이프라인과 무관(읽기 전용).
//
//   node scripts/research/backtest.mjs [--range 5y] [--liq 1e7]
//
// 핵심 질문: 급증 신호가 «유동적이고 조용한 종목» 대조군보다 정보를 더하는가?
//  · 수익률은 종가→종가 초과분(그날 유동 종목 평균을 뺌). 표준오차는 «날짜 군집»(같은 날 신호를 한 표본으로) 기준.
//  · 한계: 생존편향(현재 상장 종목만) · 일봉 종가 체결 가정 · 거래비용 별도 표기.

import fs from "node:fs";

import { replayTicker } from "../../src/candidates/replay.js";
import { evaluateDay } from "../../src/compute/indicators.js";
import { SETTINGS } from "../../src/compute/settings.js";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (i % 2 === 0 ? [...a, [x.replace(/^--/, ""), arr[i + 1]]] : a), []));
const range = args.range ?? "5y";
const LIQ = Number(args.liq ?? 1e7);
const HOR = [5, 10, 20];
const file = `data/research/bars-${range}.jsonl`;

const bars = new Map();
let skippedSuspect = 0, skippedShort = 0, skippedJump = 0;
for (const line of fs.readFileSync(file, "utf8").split("\n")) {
  if (!line.trim()) continue;
  const r = JSON.parse(line);
  if (r.suspect) { skippedSuspect += 1; continue; }
  if (r.bars.length < 250) { skippedShort += 1; continue; }
  // 한 번에 받은 시계열이라 분할은 조정돼 있어야 함. 그래도 남은 «하루 ±60% 이상 점프»(데이터 오류·미조정 분할)는 종목째 제외.
  let jump = false;
  // 미조정 분할의 지문 = 가격이 크게 바뀌는데(×0.4 미만 / ×2.5 초과) 거래량 5일 평균이 정확히 반대로 움직여 가격×거래량이 거의 보존됨.
  // 진짜 급락·급등은 거래량이 같이 폭증해 곱이 보존되지 않으므로 남긴다(작은 종목의 큰 변동을 지우면 편향이 생김).
  const avgV = (a, from, to) => { let s = 0; for (let k = from; k < to; k += 1) s += a[k].v; return s / (to - from); };
  for (let i = 5; i < r.bars.length - 5; i += 1) {
    const x = r.bars[i].c / r.bars[i - 1].c;
    if (x >= 0.4 && x <= 2.5) continue;
    const vr = avgV(r.bars, i, i + 5) / Math.max(1, avgV(r.bars, i - 5, i));
    if (x * vr > 0.5 && x * vr < 2) { jump = true; break; }
  }
  if (jump) { skippedJump += 1; continue; }
  bars.set(r.ticker, r.bars);
}
console.log(`종목 ${bars.size} (제외: 의심 ${skippedSuspect} · 봉부족 ${skippedShort} · 점프 ${skippedJump}) — 생존편향 있음`);

// ── 1. 종목-일 평가표 ──
const ev = [];
for (const [t, b] of bars) {
  for (let i = SETTINGS.rvolWindow; i < b.length; i += 1) {
    const d = evaluateDay(b, i);
    if (!d) continue;
    const rec = { t, date: d.date, p: d.pass, all: d.all, v: d.values };
    for (const k of HOR) rec[`f${k}`] = i + k < b.length ? b[i + k].c / b[i].c - 1 : null;
    ev.push(rec);
  }
}
const dates = [...new Set(ev.map((e) => e.date))].sort();
console.log(`평가 종목-일 ${ev.length} · ${dates[0]} ~ ${dates.at(-1)} (${dates.length}영업일)`);

// 시장 폭(그날 RVOL≥3 비율) → 시장 전체 급증일
const byDate = new Map();
for (const e of ev) { const r = byDate.get(e.date) ?? { n: 0, s: 0 }; r.n += 1; if (e.p.rvol) r.s += 1; byDate.set(e.date, r); }
const wide = new Set([...byDate].filter(([, r]) => r.s / r.n >= 0.08).map(([d]) => d));
console.log(`시장 전체 급증일(≥8%) ${wide.size}일`);

// 기준선: 그날 유동 종목(ADDV≥LIQ) 평균
const base = {};
for (const k of HOR) {
  const m = new Map();
  for (const e of ev) if (e.p.addv20 && e[`f${k}`] !== null) { const r = m.get(e.date) ?? [0, 0]; r[0] += e[`f${k}`]; r[1] += 1; m.set(e.date, r); }
  base[k] = new Map([...m].map(([d, [s, n]]) => [d, s / n]));
}

// ── 2. 그룹별 날짜 군집 통계 ──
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
  const ds = [...perDate.values()].map(mean); // 날짜당 1표본
  const n = [...perDate.values()].reduce((s, a) => s + a.length, 0);
  if (ds.length < 3) return { n, days: ds.length };
  const m = mean(ds), se = sd(ds) / Math.sqrt(ds.length);
  return { n, days: ds.length, m, t: m / se, hit: ds.filter((x) => x > 0).length / ds.length };
}
const f = (s) => (s.m === undefined ? `n=${s.n}(${s.days}일) 표본부족` : `n=${String(s.n).padStart(5)}(${String(s.days).padStart(4)}일) 초과 ${(s.m * 100).toFixed(2).padStart(6)}% t=${s.t.toFixed(2).padStart(5)} 날짜승률 ${(s.hit * 100).toFixed(0)}%`);
// ── 종목 고착(anchoring) 점검 ──
// 목록이 «현재 상장 종목»이라 생존편향이 있고, 같은 종목이 여러 번 잡히면 소수 종목이 결과를 좌우한다.
// 그래서 모든 그룹을 세 가지로 본다: ① 전체 ② 같은 종목 20영업일 쿨다운(한 사건 한 번)
// ③ 쿨다운 + 신호가 가장 많았던 상위 10종목 제외 — ②→③ 에서 결과가 무너지면 «종목 몇 개의 이야기»다.
const dateIdx = new Map(dates.map((d, i) => [d, i]));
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
function dropTop(list, n = 10) {
  const count = new Map();
  for (const e of list) count.set(e.t, (count.get(e.t) ?? 0) + 1);
  const top = new Set([...count].sort((a, b) => b[1] - a[1]).slice(0, n).map(([t]) => t));
  return list.filter((e) => !top.has(e.t));
}
function report(name, list) {
  const dd = cooldown(list);
  const tickers = new Set(dd.map((e) => e.t)).size;
  console.log(`\n${name}  [쿨다운 후 ${dd.length}건 · 서로 다른 종목 ${tickers}개]`);
  for (const k of HOR) {
    console.log(`  ${String(k).padStart(2)}일 전체      ${f(stat(list, k))}`);
    console.log(`      쿨다운      ${f(stat(dd, k))}`);
    console.log(`      상위10제외  ${f(stat(dropTop(dd), k))}`);
  }
}
const flat = (e) => e.p.return20 && e.p.range20;
console.log("\n══ 신호 vs 대조군 (초과수익 = 그날 유동 종목 평균 대비, 날짜 군집 t) ══");
report("A. 5조건 전부 (ver2-v1 발견)", ev.filter((e) => e.all));
report("A'. 5조건 전부, 시장 전체 급증일 제외", ev.filter((e) => e.all && !wide.has(e.date)));
report("B. 급증+유동 (횡보 무관)", ev.filter((e) => e.p.rvol && e.p.addv20));
report("C. 급증+유동+횡보 (CLV 무관)", ev.filter((e) => e.p.rvol && e.p.addv20 && flat(e)));
report("D. 대조군: 유동+횡보+CLV (급증 없음)", ev.filter((e) => !e.p.rvol && e.p.addv20 && flat(e) && e.p.clv));
report("E. 대조군: 유동+횡보 (CLV·급증 무관 전체)", ev.filter((e) => e.p.addv20 && flat(e)));

// ── 2-1. 시간 분할 검증: 규칙을 조정한 적이 없으므로 «앞 절반으로 고르고 뒤 절반으로 확인»은 아니지만,
//        두 구간에서 같은 방향인지(국면 의존이 아닌지) 본다 ──
const mid = dates[dates.length >> 1];
console.log(`\n══ 전반(~${mid}) vs 후반 10일 초과수익, 쿨다운 적용 ══`);
for (const [name, g] of [["A 5조건", (e) => e.all], ["D 대조군", (e) => !e.p.rvol && e.p.addv20 && flat(e) && e.p.clv]]) {
  console.log(`  ${name}  전반 ${f(stat(cooldown(ev.filter((e) => g(e) && e.date <= mid)), 10))}\n  ${" ".repeat(name.length)}  후반 ${f(stat(cooldown(ev.filter((e) => g(e) && e.date > mid)), 10))}`);
}

// ── 3. 연도별 안정성 (A vs D) ──
console.log("\n══ 연도별 10일 초과수익 (국면 의존성 확인) ══");
for (const y of [...new Set(dates.map((d) => d.slice(0, 4)))]) {
  const pick = (g) => ev.filter((e) => e.date.startsWith(y) && g(e));
  console.log(`  ${y}  A ${f(stat(pick((e) => e.all), 10))}\n        D ${f(stat(pick((e) => !e.p.rvol && e.p.addv20 && flat(e) && e.p.clv), 10))}`);
}

// ── 4. 돌파 매매 시뮬레이션 (후보 상태 기계 재생) ──
// 진입: BREAKOUT 신호일 다음 날 시가. 청산: 종가가 급증일 저가 이하면 다음 날 시가, 아니면 10영업일째 종가.
// 비용: 왕복 40bp (슬리피지 10bp+수수료 10bp, 양쪽) — paper-v4 가정. 손절·추적 ATR 규칙은 단순화함(별도 단계에서 정교화).
console.log("\n══ 돌파 매매 (후보 재생, 단순 청산) ══");
const COST = 0.004;
const trades = [];
let candCount = 0;
const states = {};
for (const [t, b] of bars) {
  const idx = new Map(b.map((x, i) => [x.date, i]));
  for (const r of replayTicker(t, b)) {
    candCount += 1;
    states[r.candidate.state] = (states[r.candidate.state] ?? 0) + 1;
    const bo = r.events.find((e) => e.type === "BREAKOUT");
    if (!bo) continue;
    const s = idx.get(bo.date) + 1; // 진입일 = 신호 다음 날
    if (s >= b.length) continue;
    const surgeLow = r.events[0].surgeLow;
    const entry = b[s].o;
    let exit = null;
    for (let j = s; j < Math.min(s + 10, b.length); j += 1) {
      if (b[j].c <= surgeLow && j + 1 < b.length) { exit = b[j + 1].o; break; }
      if (j === s + 9) exit = b[j].c;
    }
    if (exit === null) continue;
    const hold = Math.min(10, b.length - s);
    const bm = base[10].get(bo.date);
    trades.push({ t, date: bo.date, ret: exit / entry - 1, wide: wide.has(r.events[0].date), bm: bm ?? 0, hold });
  }
}
console.log(`후보 ${candCount}건 상태 ${JSON.stringify(states)} · 돌파 거래 ${trades.length}건`);
function tradeStat(name, list) {
  if (list.length < 3) { console.log(`  ${name}: n=${list.length} 표본부족`); return; }
  const gross = list.map((x) => x.ret), net = gross.map((x) => x - COST), ex = list.map((x) => x.ret - x.bm);
  console.log(`  ${name}: n=${list.length} 평균 ${(mean(gross) * 100).toFixed(2)}% (비용후 ${(mean(net) * 100).toFixed(2)}%) 중앙 ${(gross.sort((a, b) => a - b)[gross.length >> 1] * 100).toFixed(2)}% 승률 ${(net.filter((x) => x > 0).length / net.length * 100).toFixed(0)}% 시장초과 ${(mean(ex) * 100).toFixed(2)}% (t=${(mean(ex) / (sd(ex) / Math.sqrt(ex.length))).toFixed(2)})`);
}
tradeStat("전체", trades);
tradeStat("시장 전체 급증일 후보 제외", trades.filter((x) => !x.wide));
for (const y of [...new Set(trades.map((x) => x.date.slice(0, 4)))].sort()) tradeStat(y, trades.filter((x) => x.date.startsWith(y)));
