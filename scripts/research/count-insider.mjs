#!/usr/bin/env node
// 연구용(B2, docs/HYPOTHESIS_B2_INSIDER.md 7장 3단계): 수익률을 보기 전에 «사건 수»와 «검정력»만 계산합니다.
//
//   node scripts/research/count-insider.mjs   → data/research/insider-count.txt
//
// 지켜야 할 것: 사건 종목의 «앞으로의 수익률»은 읽지 않는다.
//  · 사건 정의에 쓰는 값은 공시일까지의 정보와 day 0 의 ADDV20 뿐.
//  · 검정력용 분산은 «Form 4 종목군 유동 종목 전체 종목-일»의 20일 초과수익(그날 평균을 뺀 값)에서 추정한다(사건과 무관한 모집단).
//  · 규칙(2-3·7장): N=3 의 개발 구간 최소 검출 효과(사건 독립 ~ 날짜 완전 군집의 중간값)가 3%를 넘으면 N=2 로 내린다.

import fs from "node:fs";

import { DEV, inPeriod } from "./earnings-lib.mjs";
import { HOLD, MIN_USD, WINDOW, loadInsiderEvents } from "./insider-events.mjs";

const T_DEV = 2.0, T_HOLD = 1.5, Z_POWER = 0.84, MDE_MAX = 0.03;

const out = [];
const log = (s = "") => { console.log(s); out.push(s); };

const { allBars, skipped, bars, uni, txStat, drop, groups: g } = loadInsiderEvents();
// 이 스크립트는 N 을 정하는 단계라 N≥2·N≥3 을 이름 그대로 센다
const groups = { S3: g.S3, S2: g.S, C1: g.C1, C2: g.C2, C3: g.C3 };
log(`종목: 일봉 ${allBars.size}(제외: 의심 ${skipped.suspect} · 봉부족 ${skipped.short} · 점프 ${skipped.jump}) → Form 4 종목군 ${bars.size} (CIK 없음·Form 4 없음 ${allBars.size - bars.size})`);
log(`거래: 이사·임원 P·S ${txStat.rows}행 → 셀 수 있는 매수 ${txStat.P} · 매도 ${txStat.S} (종목군 밖 ${txStat.noTicker} · 주식 종류 모호 ${txStat.ambiguous})`);
log(`기준: 창 ${WINDOW}일(달력) · 내부자별 $${MIN_USD.toLocaleString()} 이상 · 10b5-1 표시 거래 제외 · day 1 = 공시일 다음 거래일`);
log(`사건 변환 탈락(전 그룹 합): 봉 없음 ${drop.noBar} · 앞뒤 봉 부족 ${drop.noWindow} · 유동성 미달 ${drop.notLiquid}`);

const stats = (list) => ({
  n: list.length,
  dates: new Set(list.map((e) => e.date)).size,
  months: new Set(list.map((e) => e.date.slice(0, 7))).size,
  tickers: new Set(list.map((e) => e.t)).size,
});
log();
log("══ 사건 수 (수익률은 보지 않음) ══");
log("그룹                      구간     n    날짜   달   종목");
const names = { S3: "S  집단 매수 N≥3", S2: "S′ 집단 매수 N≥2(대체)", C1: "C1 단독 매수", C2: "C2 집단 매도 N≥3", C3: "C3 S 중 실적 직후" };
const counts = {};
for (const k of ["S3", "S2", "C1", "C2", "C3"]) {
  for (const [pn, p] of [["개발", DEV], ["보류", HOLD]]) {
    const s = stats(groups[k].filter((e) => inPeriod(e, p)));
    counts[`${k}-${pn}`] = s;
    log(`${names[k].padEnd(22)}  ${pn} ${String(s.n).padStart(6)} ${String(s.dates).padStart(6)} ${String(s.months).padStart(4)} ${String(s.tickers).padStart(6)}`);
  }
}

// ── 분산: 개발 구간 Form 4 종목군 유동 종목-일, 그날 평균을 뺀 20일 수익률(자르지 않음 — P1 이 자르지 않으므로) ──
const ex = [];
for (const d of uni.dates()) {
  if (d < DEV[0] || d > DEV[1]) continue;
  const list = uni.fwdList(d);
  if (list.length < 20) continue;
  const m = list.reduce((a, x) => a + x, 0) / list.length;
  for (const x of list) ex.push(x - m);
}
const mean = ex.reduce((a, x) => a + x, 0) / ex.length;
const sigma = Math.sqrt(ex.reduce((a, x) => a + (x - mean) ** 2, 0) / (ex.length - 1));

log();
log("══ 검정력 (P1: 평균 초과 > 0, 비용 전, 자르지 않음) ══");
log(`σ(20일 초과, Form 4 종목군 유동 종목-일 ${ex.length}, 개발 구간) = ${(sigma * 100).toFixed(1)}%`);
log("최소 검출 효과(검정력 80%) = (t 기준 + 0.84) × SE · SE 하한 σ/√n(사건 독립) · 상한 σ/√날짜수(같은 날 완전 동조)");
log();
log("그룹  구간  σ 가정        n   날짜   최소효과 하한 ~ 상한   (중간)");
const mdeMid = {};
for (const k of ["S3", "S2"]) {
  for (const [pn, tp] of [["개발", T_DEV], ["보류", T_HOLD]]) {
    const { n, dates } = counts[`${k}-${pn}`];
    for (const [label, sg] of [["Form4 전체", sigma], ["×1.5", sigma * 1.5]]) {
      if (!n) { log(`${k}   ${pn}  ${label.padEnd(10)} 사건 없음`); continue; }
      const lo = (tp + Z_POWER) * sg / Math.sqrt(n), hi = (tp + Z_POWER) * sg / Math.sqrt(dates), mid = (lo + hi) / 2;
      if (label === "Form4 전체") mdeMid[`${k}-${pn}`] = mid;
      log(`${k}   ${pn}  ${label.padEnd(10)} ${String(n).padStart(5)} ${String(dates).padStart(5)}   ${(lo * 100).toFixed(2)}% ~ ${(hi * 100).toFixed(2)}%   (${(mid * 100).toFixed(2)}%)`);
    }
  }
}

log();
log(`══ 규칙 적용 (2-3·7장): 개발 구간 중간값 > ${MDE_MAX * 100}% 이면 N 을 내린다 ══`);
const m3 = mdeMid["S3-개발"], m2 = mdeMid["S2-개발"];
let decision;
if (m3 !== undefined && m3 <= MDE_MAX) decision = `N = 3 유지 (최소효과 중간값 ${(m3 * 100).toFixed(2)}% ≤ 3%)`;
else if (m2 !== undefined && m2 <= MDE_MAX) decision = `N = 2 로 내림 (N=3 중간값 ${m3 === undefined ? "—" : `${(m3 * 100).toFixed(2)}%`} > 3%, N=2 중간값 ${(m2 * 100).toFixed(2)}% ≤ 3%)`;
else decision = "N = 2 에서도 3% 초과 → 결과를 보지 않고 설계를 다시 검토";
log(`→ ${decision}`);
log("이 판정은 사건 수와 모집단 분산만으로 나온 것이다(사건 수익률은 계산하지 않음).");

fs.writeFileSync("data/research/insider-count.txt", out.join("\n") + "\n");
