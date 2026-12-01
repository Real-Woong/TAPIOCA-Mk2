#!/usr/bin/env node
// 연구용(B1, docs/HYPOTHESIS_B1_EARNINGS.md 7-3): 수익률을 보기 전에 «사건 수»와 «검정력»만 계산합니다.
//
//   node scripts/research/count-earnings.mjs   → data/research/earnings-count.txt
//
// 지켜야 할 것: 신호·대조군 사건의 «앞으로의 수익률»(평균이든 분산이든)은 읽지 않는다.
//  · 사건 정의에 쓰는 값은 day 0 까지의 정보뿐(EAR·RVOL·CLV·ADDV20).
//  · 검정력에 필요한 수익률 분산은 «유동 종목 전체 종목-일»의 20일 초과수익에서 추정한다(사건과 무관한 모집단).
//    실적 직후 종목은 이보다 변동이 클 수 있어 ×1.5 민감도와 ver2-v1 사전값(11.6%)을 같이 보고한다.

import fs from "node:fs";

import { COST, DEV, HOLD, buildEvents, buildUniverse, inPeriod, loadBars, loadEdgar } from "./earnings-lib.mjs";

const T_PASS = 2.0, Z_POWER = 0.84; // 80% 검정력

const out = [];
const log = (s = "") => { console.log(s); out.push(s); };

const { bars, skipped } = loadBars();
log(`종목 ${bars.size} (제외: 의심 ${skipped.suspect} · 봉부족 ${skipped.short} · 점프 ${skipped.jump})`);
const uni = buildUniverse(bars);
const { edgar, total202 } = loadEdgar();
let fails = 0;
if (fs.existsSync("data/research/edgar-failures.jsonl")) fails = fs.readFileSync("data/research/edgar-failures.jsonl", "utf8").trim().split("\n").filter(Boolean).length;
log(`EDGAR: 받은 종목 ${edgar.size} · 실패/CIK 없음 ${fails} · 2.02 공시 ${total202}건`);
const { groups, drop } = buildEvents(bars, uni, edgar);
log(`사건 변환: 봉 없음 ${drop.noBar} · 10일 안 중복 ${drop.dedup} · 앞뒤 봉 부족 ${drop.noWindow} · 유동성 미달 ${drop.notLiquid}`);

// ── 사건 수 ──
const stats = (list) => ({
  n: list.length,
  dates: new Set(list.map((e) => e.date)).size,
  months: new Set(list.map((e) => e.date.slice(0, 7))).size,
  tickers: new Set(list.map((e) => e.t)).size,
});
log();
log("══ 사건 수 (수익률은 보지 않음) ══");
log("그룹                    구간     n     날짜  달   종목");
const names = { S: "신호(실적 급등)", C1: "C1 비실적 급등", C2: "C2 실적 급락", C3: "C3 실적 전체" };
const counts = {};
for (const [k, list] of Object.entries(groups)) {
  for (const [pn, p] of [["개발", DEV], ["보류", HOLD]]) {
    const s = stats(list.filter((e) => inPeriod(e, p)));
    counts[`${k}-${pn}`] = s;
    log(`${names[k].padEnd(18)}  ${pn}  ${String(s.n).padStart(6)} ${String(s.dates).padStart(6)} ${String(s.months).padStart(4)} ${String(s.tickers).padStart(6)}`);
  }
}

// ── 분산 추정(사건과 무관한 모집단: 개발 구간 유동 종목 전체, 그날 평균을 뺀 값) ──
const uniEx = [];
for (const d of uni.dates()) {
  if (d < DEV[0] || d > DEV[1]) continue;
  const list = uni.fwdList(d);
  if (list.length < 20) continue;
  const mean = list.reduce((a, x) => a + x, 0) / list.length;
  for (const x of list) uniEx.push(x - mean);
}
const sd = (arr) => { const m = arr.reduce((a, x) => a + x, 0) / arr.length; return Math.sqrt(arr.reduce((a, x) => a + (x - m) ** 2, 0) / (arr.length - 1)); };
const pct = (arr, q) => { const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.max(0, Math.floor(q * (a.length - 1))))]; };
const wins = (arr) => { const lo = pct(arr, 0.01), hi = pct(arr, 0.99); return arr.map((x) => Math.min(hi, Math.max(lo, x))); };
const sigmaUni = sd(uniEx);

log();
log(`══ 검정력 (v0.1 방식: 신호 그룹 평균) ══`);
log(`20일 초과수익 표준편차 — 유동 종목 전체(개발 구간 종목-일 ${uniEx.length}): ${(sigmaUni * 100).toFixed(1)}% · ver2-v1 사전값 11.6%`);
log(`판정: (초과 − ${COST * 100}%) / SE ≥ ${T_PASS} → 검정력 80%로 가려낼 수 있는 최소 총초과 = ${COST * 100}% + ${(T_PASS + Z_POWER).toFixed(2)} × SE`);
log(`SE 하한 = σ/√n (사건 독립) · SE 상한 = σ/√날짜수 (같은 날 사건이 완전히 같이 움직임)`);
log();
log("구간  σ 가정            n    날짜   SE하한  SE상한   최소효과(하한~상한)");
for (const pn of ["개발", "보류"]) {
  const { n, dates } = counts[`S-${pn}`];
  for (const [label, sg] of [["유동 전체", sigmaUni], ["×1.5", sigmaUni * 1.5], ["사전 11.6%", 0.116]]) {
    if (!n) continue;
    const lo = sg / Math.sqrt(n), hi = sg / Math.sqrt(dates);
    const mde = (se) => COST + (T_PASS + Z_POWER) * se;
    log(`${pn}  ${label.padEnd(12)} ${String(n).padStart(6)} ${String(dates).padStart(6)}  ${(lo * 100).toFixed(2)}%  ${(hi * 100).toFixed(2)}%   ${(mde(lo) * 100).toFixed(2)}% ~ ${(mde(hi) * 100).toFixed(2)}%`);
  }
}

// ── 주 검정(v0.2): C3 전체 «EAR → 20일 초과» 기울기, 상하위 1% 자르기 ──
const sigmaY = sd(wins(uniEx));
log();
log("══ 주 검정 검정력 (v0.2): 기울기 (EAR → 20일 초과, 상하위 1% 자르기) ══");
log(`σy(유동 전체, 자른 뒤) = ${(sigmaY * 100).toFixed(1)}%  (자르기 전 ${(sigmaUni * 100).toFixed(1)}%)`);
log("구간  σ 가정        n     날짜   σx(EAR)   «EAR +10%p 당» 최소 검출 초과(하한~상한)");
for (const [pn, p, tp] of [["개발", DEV, 2.0], ["보류", HOLD, 1.5]]) {
  const ev3 = groups.C3.filter((e) => inPeriod(e, p));
  const sx = sd(wins(ev3.map((e) => e.ear)));
  const dates = new Set(ev3.map((e) => e.date)).size;
  for (const [label, sg] of [["유동 전체", sigmaY], ["×1.5", sigmaY * 1.5]]) {
    const lo = sg / (sx * Math.sqrt(ev3.length)), hi = sg / (sx * Math.sqrt(dates));
    const k = (tp + Z_POWER) * 0.10;
    log(`${pn}  ${label.padEnd(10)} ${String(ev3.length).padStart(6)} ${String(dates).padStart(6)}   ${(sx * 100).toFixed(1)}%    ${(lo * k * 100).toFixed(2)}% ~ ${(hi * k * 100).toFixed(2)}%   (t 기준 ${tp})`);
  }
}
log("해석: «EAR 이 10%p 높을 때 20일 초과가 이만큼 높다»를 80% 확률로 잡아내는 최소 크기.");
log();
log("규칙(가설 문서 7-3): 최소효과가 3%를 넘으면 결과를 보지 않고 설계를 다시 검토한다.");

fs.writeFileSync("data/research/earnings-count.txt", out.join("\n") + "\n");
