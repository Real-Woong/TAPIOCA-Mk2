#!/usr/bin/env node
// 연구용(M1, docs/HYPOTHESIS_M1_MOMENTUM_BASELINE.md 6장 3단계): 12-2 모멘텀 상위 10분위의 «월간 교체율»과 «유동성 통과 비율»만 잰다.
//
//   node scripts/research/turnover-momentum.mjs   → data/research/m1-turnover.txt
//
// 지켜야 할 것: 순위를 매기는 데 쓰는 값은 신호일(월말)까지의 과거 가격뿐이다. 신호일 뒤의 수익률은 읽지 않는다.
//  · 모멘텀 = 종가(월말 − 21거래일) / 종가(월말 − 252거래일) − 1  (직전 12개월에서 최근 1개월 제외, French 12-2 와 같은 취지)
//  · 포트폴리오 = 그날 유동 종목(ADDV20 ≥ $10M) 중 모멘텀 상위 10%, 동일가중
//  · 교체율 = 새로 들어온 종목 수 / 포트폴리오 종목 수 (편도). 월 비용 = (매수 비중 + 매도 비중) × 편도 30bp = 2 × 교체율 × 30bp

import fs from "node:fs";

import { LIQ, buildUniverse, loadBars } from "./earnings-lib.mjs";

const ONE_WAY = 0.003, SKIP = 21, LOOK = 252;
const out = [];
const log = (s = "") => { console.log(s); out.push(s); };

const { bars, skipped } = loadBars();
const uni = buildUniverse(bars, []);
log(`종목 ${bars.size} (제외: 의심 ${skipped.suspect} · 봉부족 ${skipped.short} · 점프 ${skipped.jump})`);

// 월말 거래일(유동 종목이 하나라도 있는 날 기준)
const dates = uni.dates();
const monthEnd = [];
for (let i = 0; i < dates.length; i += 1) if (i === dates.length - 1 || dates[i].slice(0, 7) !== dates[i + 1].slice(0, 7)) monthEnd.push(dates[i]);
// 마지막 달은 달이 끝나지 않았을 수 있어 제외
monthEnd.pop();

const idx = new Map([...bars].map(([t, b]) => [t, new Map(b.map((x, i) => [x.date, i]))]));

let prev = null;
const rows = [];
for (const d of monthEnd) {
  const cands = [], all = [];
  for (const [t, b] of bars) {
    const i = idx.get(t).get(d);
    if (i === undefined || i < LOOK) continue;
    const mom = b[i - SKIP].c / b[i - LOOK].c - 1;
    if (!Number.isFinite(mom)) continue;
    all.push({ t, mom, liquid: uni.evals.get(t)[i]?.addv20 >= LIQ });
  }
  for (const x of all) if (x.liquid) cands.push(x);
  if (cands.length < 100) continue;
  cands.sort((a, b) => b.mom - a.mom);
  const k = Math.max(10, Math.round(cands.length / 10));
  const top = new Set(cands.slice(0, k).map((x) => x.t));
  // 유동성 통과 비율: 전 종목 기준 상위 10%(유동성 무시) 중 유동 종목 비율
  const allSorted = [...all].sort((a, b) => b.mom - a.mom);
  const topAll = allSorted.slice(0, Math.max(10, Math.round(allSorted.length / 10)));
  const liqShare = topAll.filter((x) => x.liquid).length / topAll.length;
  let rep = null;
  if (prev) rep = [...top].filter((t) => !prev.has(t)).length / top.size;
  rows.push({ d, n: top.size, universe: cands.length, rep, liqShare });
  prev = top;
}

log();
log("월말       유동종목 상위10%종목  교체율(편도)  전종목 상위10% 중 유동 비율");
for (const r of rows) log(`${r.d}   ${String(r.universe).padStart(6)}   ${String(r.n).padStart(6)}   ${r.rep === null ? "      —" : (r.rep * 100).toFixed(1).padStart(6) + "%"}   ${(r.liqShare * 100).toFixed(1).padStart(8)}%`);
const reps = rows.filter((r) => r.rep !== null).map((r) => r.rep);
const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const mean = avg(reps);
const sorted = [...reps].sort((a, b) => a - b);
log();
log("══ 요약 ══");
log(`월 수 ${rows.length} (${rows[0].d} ~ ${rows.at(-1).d}) · 교체율 평균 ${(mean * 100).toFixed(1)}% · 중앙 ${(sorted[Math.floor(sorted.length / 2)] * 100).toFixed(1)}% · 범위 ${(sorted[0] * 100).toFixed(1)}% ~ ${(sorted.at(-1) * 100).toFixed(1)}%`);
log(`월 비용 = 2 × 교체율 × 편도 ${ONE_WAY * 1e4}bp = ${(2 * mean * ONE_WAY * 1e4).toFixed(1)}bp → 연 ${(12 * 2 * mean * ONE_WAY * 100).toFixed(2)}% (평균 교체율 기준)`);
log(`상위 10% 종목 수 평균 ${avg(rows.map((r) => r.n)).toFixed(0)} · 전종목 상위 10% 중 유동성 통과 평균 ${(avg(rows.map((r) => r.liqShare)) * 100).toFixed(1)}%`);
fs.writeFileSync("data/research/m1-turnover.txt", out.join("\n") + "\n");
