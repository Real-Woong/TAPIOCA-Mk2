#!/usr/bin/env node
// 연구용(B3, docs/HYPOTHESIS_B3_BUYBACK.md 4장 2단계): 공시 본문을 받기 전의 검정력 사전 점검.
//
//   node scripts/research/precheck-buyback.mjs   → data/research/buyback-precheck.txt
//
// 자사주 매입 공시는 읽지 않는다. 모집단 = 8-K 를 내는 종목의 유동(ADDV20 ≥ $10M) 종목-일 전체.
// 초과수익 = day 1 시가 → day 60 종가 − 같은 구간 SPY. 사건 수를 무한대로 놓은 중간값 = (달 수만으로 정한 상한)/2.

import fs from "node:fs";

import { LIQ, buildUniverse, loadBars } from "./earnings-lib.mjs";

const H = 60, T = 2.0, Z = 0.84, MDE_MAX = 0.08, FROM = "2022-01-01";
const out = [];
const log = (s = "") => { console.log(s); out.push(s); };
const readJsonl = (f) => fs.readFileSync(f, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));

const filers = new Set(readJsonl("data/research/edgar-8k.jsonl").filter((r) => r.filings.length).map((r) => r.ticker));
const { bars: all } = loadBars();
const bars = new Map([...all].filter(([t]) => filers.has(t)));
const { evals } = buildUniverse(bars, [H]);
const spy = readJsonl("data/research/bars-10y.jsonl").find((r) => r.ticker === "SPY").bars;
const spyIdx = new Map(spy.map((x, i) => [x.date, i]));

const rows = [];
let noSpy = 0;
for (const [t, b] of bars) {
  const ev = evals.get(t);
  for (let i = 0; i + H < b.length; i += 1) {
    if (b[i].date < FROM || !ev[i] || ev[i].addv20 === null || ev[i].addv20 < LIQ || !(b[i + 1].o > 0)) continue;
    const a = spyIdx.get(b[i + 1].date), z = spyIdx.get(b[i + H].date);
    if (a === undefined || z === undefined) { noSpy += 1; continue; }
    rows.push({ date: b[i].date, x: b[i + H].c / b[i + 1].o - 1 - (spy[z].c / spy[a].o - 1) });
  }
}

const months = [...new Set(rows.map((r) => r.date.slice(0, 7)))].sort();
const half = Math.floor(months.length / 2);
const parts = { 개발: months.slice(0, half), 보류: months.slice(half) };
const sd = (a) => { const m = a.reduce((s, x) => s + x, 0) / a.length; return { m, s: Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)) }; };
const pc = (x) => `${(x * 100).toFixed(1)}%`;

log(`B3 사전 점검 — H ${H} · t ${T} · 문턱 ${MDE_MAX * 100}% · 종목 ${bars.size} · 종목-일 ${rows.length} (SPY 날짜 없음 ${noSpy})`);
log(`day 0 ${rows.reduce((a, r) => (r.date < a ? r.date : a), "9999")} ~ ${rows.reduce((a, r) => (r.date > a ? r.date : a), "")} · 달 ${months.length}`);
let devMid;
for (const [name, ms] of Object.entries(parts)) {
  const set = new Set(ms);
  const xs = rows.filter((r) => set.has(r.date.slice(0, 7))).map((r) => r.x);
  const { m, s } = sd(xs);
  const sorted = [...xs].sort((a, b) => a - b), lo1 = sorted[Math.floor(xs.length * 0.01)], hi1 = sorted[Math.floor(xs.length * 0.99)];
  const w = sd(xs.map((x) => Math.min(hi1, Math.max(lo1, x)))).s;
  const hi = (T + Z) * s / Math.sqrt(ms.length);
  log();
  log(`[${name}] ${ms[0]} ~ ${ms.at(-1)} (${ms.length}개월) · σ ${pc(s)} (양끝 1% 절단 참고 ${pc(w)}) · 모집단 평균 초과 ${pc(m)}`);
  log(`  n 무한대 중간값 ${pc(hi / 2)} (상한 ${pc(hi)})`);
  for (const n of [200, 500, 1000]) log(`  n ${String(n).padStart(4)} 중간값 ${pc(((T + Z) * s / Math.sqrt(n) + hi) / 2)}`);
  if (name === "개발") devMid = hi / 2;
}
log();
log(devMid > MDE_MAX
  ? `→ 걸림: 개발 구간에서 n 무한대 중간값 ${pc(devMid)} > ${MDE_MAX * 100}% → 본문을 받지 않고 «검정 불가»`
  : `→ 사전 점검 통과: n 무한대 중간값 ${pc(devMid)} ≤ ${MDE_MAX * 100}% (실제 사건 수로 다시 판정해야 함)`);
fs.writeFileSync("data/research/buyback-precheck.txt", out.join("\n") + "\n");
