#!/usr/bin/env node
// 연구용(B1, docs/HYPOTHESIS_B1_EARNINGS.md v0.2 5장): 판정 P1(기울기)·P2(신호 그룹 비용 후)와 대조군·견고성을 계산합니다.
//
//   node scripts/research/backtest-earnings.mjs [--period dev|holdout]   → data/research/earnings-<period>.txt
//
// · 기본은 dev(개발 구간). holdout(보류 구간)은 가설 문서에 «### 개발 구간 판정 기록»과 «개발 P1: 통과»가 적힌 뒤에만 돈다(한 번만 열기).
// · 판정 규칙은 문서에 고정된 그대로다. 견고성 점검은 보고만 하고 판정에 쓰지 않는다.
// · 표준오차: day 0 날짜 군집(주), 달 군집(참고). 군집 수 G 로 G/(G−1) 보정.

import fs from "node:fs";

import { COST, DEV, H, HOLD, buildEvents, buildUniverse, inPeriod, loadBars, loadEdgar } from "./earnings-lib.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (i % 2 === 0 ? [...a, [x.replace(/^--/, ""), arr[i + 1]]] : a), []));
const period = args.period ?? "dev";
if (!["dev", "holdout"].includes(period)) throw new Error("--period 는 dev 또는 holdout");
const DOC = "docs/HYPOTHESIS_B1_EARNINGS.md";
if (period === "holdout") {
  const doc = fs.readFileSync(DOC, "utf8");
  if (!doc.includes("### 개발 구간 판정 기록")) {
    console.error(`✖ 보류 구간은 ${DOC} 에 «### 개발 구간 판정 기록»을 먼저 적은 뒤에만 엽니다.`);
    process.exit(2);
  }
  if (!doc.includes("개발 P1: 통과")) {
    console.error("✖ 개발 구간 P1 이 통과하지 않았습니다. 문서 5장 규칙 1에 따라 보류 구간은 열지 않습니다.");
    process.exit(2);
  }
}
const P = period === "dev" ? DEV : HOLD;
const T_P1 = period === "dev" ? 2.0 : 1.5;

const out = [];
const log = (s = "") => { console.log(s); out.push(s); };
const pc = (x, d = 2) => (x === null || Number.isNaN(x) ? "  —" : `${(x * 100).toFixed(d)}%`);
const f2 = (x) => (x === null || Number.isNaN(x) ? "—" : x.toFixed(2));

// ── 통계 도구 ──
const pctl = (arr, q) => { const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.max(0, Math.floor(q * (a.length - 1))))]; };
const winsor = (arr) => { const lo = pctl(arr, 0.01), hi = pctl(arr, 0.99); return arr.map((x) => Math.min(hi, Math.max(lo, x))); };
function clusterSum(keys, vals) {
  const m = new Map();
  keys.forEach((k, i) => m.set(k, (m.get(k) ?? 0) + vals[i]));
  return [...m.values()];
}
/** 평균과 군집 t */
function meanT(ys, keys) {
  const n = ys.length;
  if (n < 2) return { n, mean: n ? ys[0] : null, se: null, t: null };
  const mean = ys.reduce((a, x) => a + x, 0) / n;
  const sums = clusterSum(keys, ys.map((y) => y - mean));
  const G = sums.length;
  const se = Math.sqrt((sums.reduce((a, s) => a + s * s, 0) / (n * n)) * (G / Math.max(1, G - 1)));
  return { n, mean, se, t: se > 0 ? mean / se : null, G };
}
/** 단순 OLS y = a + b·x, 군집 견고 SE */
function ols(xs, ys, keys) {
  const n = xs.length;
  const mx = xs.reduce((a, x) => a + x, 0) / n, my = ys.reduce((a, x) => a + x, 0) / n;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i += 1) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); }
  const b = sxy / sxx, a = my - b * mx;
  const score = xs.map((x, i) => (x - mx) * (ys[i] - a - b * x));
  const sums = clusterSum(keys, score);
  const G = sums.length;
  const se = Math.sqrt((sums.reduce((s, v) => s + v * v, 0) / (sxx * sxx)) * (G / Math.max(1, G - 1)));
  return { n, a, b, se, t: b / se, G };
}

// ── 데이터 ──
const { bars } = loadBars();
const uni = buildUniverse(bars);
const { edgar } = loadEdgar();
const { groups } = buildEvents(bars, uni, edgar);

/** 사건 → 초과수익(day1 시가 → day h 종가, 그날 유동 종목 평균 차감). 봉이 없으면 null */
function excess(e, h = H) {
  const b = bars.get(e.t);
  if (e.i0 + h >= b.length) return null;
  const base = uni.fwdMean(e.date, h);
  if (base === null) return null;
  return b[e.i0 + h].c / b[e.i0 + 1].o - 1 - base;
}
const sel = (list) => list.filter((e) => inPeriod(e, P)).map((e) => ({ ...e, y: excess(e) })).filter((e) => e.y !== null);
const S = sel(groups.S), C1 = sel(groups.C1), C2 = sel(groups.C2), C3 = sel(groups.C3);

function slope(list, { cut = true, key = (e) => e.date } = {}) {
  const xs = list.map((e) => e.ear), ys = list.map((e) => e.y);
  return ols(cut ? winsor(xs) : xs, cut ? winsor(ys) : ys, list.map(key));
}
const month = (e) => e.date.slice(0, 7);

log(`B1 v0.2 — ${period === "dev" ? "개발" : "보류"} 구간 ${P[0]} ~ ${P[1]} · 보유 day1 시가 → day${H} 종가 · 초과 = 그날 유동 종목 평균 차감`);
log(`표본: C3 ${C3.length} · 신호 ${S.length} · C1 ${C1.length} · C2 ${C2.length}`);

// ── P1 ──
const p1 = slope(C3);
const p1m = slope(C3, { key: month });
log();
log("══ P1 (H1, 주): C3 기울기 — EAR → 20일 초과 (x·y 상하위 1% 자르기) ══");
log(`b = ${f2(p1.b)} (EAR +10%p 당 ${pc(p1.b * 0.1)}) · 날짜 군집 t = ${f2(p1.t)} (G=${p1.G}) · 달 군집 t = ${f2(p1m.t)} (G=${p1m.G})`);
const P1pass = p1.b > 0 && p1.t >= T_P1;
log(`판정 기준: b > 0 이고 t ≥ ${T_P1} → ${P1pass ? "통과" : "실패"}`);

// ── P2 ──
const p2 = meanT(S.map((e) => e.y - COST), S.map((e) => e.date));
const p2m = meanT(S.map((e) => e.y - COST), S.map(month));
log();
log("══ P2 (H1′, 보조): 신호 그룹 평균 초과 − 60bp (자르지 않음) ══");
log(`n ${p2.n} · 비용 후 평균 ${pc(p2.mean)} · 날짜 군집 t ${f2(p2.t)} · 달 군집 t ${f2(p2m.t)} (t는 보고만)`);
const P2pass = p2.mean > 0;
log(`판정 기준: 비용 후 평균 > 0 → ${P2pass ? "통과" : "실패"}`);

// ── 대조군 ──
log();
log("══ 대조군 (비용 전 평균 초과, 날짜 군집 t) ══");
for (const [name, list] of [["신호", S], ["C1 비실적 급등", C1], ["C2 실적 급락", C2], ["C3 실적 전체", C3]]) {
  const r = meanT(list.map((e) => e.y), list.map((e) => e.date));
  log(`${name.padEnd(14)} n ${String(r.n).padStart(5)} · 평균 ${pc(r.mean).padStart(7)} · t ${f2(r.t)}`);
}
{
  const a = meanT(S.map((e) => e.y), S.map((e) => e.date)), c = meanT(C1.map((e) => e.y), C1.map((e) => e.date));
  const se = Math.sqrt(a.se ** 2 + c.se ** 2);
  log(`신호 − C1 차이 ${pc(a.mean - c.mean)} · 근사 t ${f2((a.mean - c.mean) / se)} (두 그룹 독립 가정)`);
}

// ── EAR 5분위 (C3, y 자름) ──
log();
log("══ C3 EAR 5분위별 평균 초과 (보고만) ══");
{
  const sorted = [...C3].sort((p, q) => p.ear - q.ear);
  const yw = winsor(C3.map((e) => e.y));
  const yMap = new Map(C3.map((e, i) => [e, yw[i]]));
  const qs = [];
  for (let q = 0; q < 5; q += 1) {
    const part = sorted.slice(Math.floor((q * sorted.length) / 5), Math.floor(((q + 1) * sorted.length) / 5));
    const r = meanT(part.map((e) => yMap.get(e)), part.map((e) => e.date));
    qs.push(r.mean);
    log(`Q${q + 1} EAR ${pc(part[0].ear, 1)} ~ ${pc(part.at(-1).ear, 1)} · n ${part.length} · 평균 ${pc(r.mean)} · t ${f2(r.t)}`);
  }
  log(`Q5 − Q1 = ${pc(qs[4] - qs[0])}`);
}

// ── 견고성 (판정에 쓰지 않음) ──
log();
log("══ 견고성 (보고만, 판정 불변) ══");
const raw = slope(C3, { cut: false });
log(`기울기 자르지 않음: b ${f2(raw.b)} · t ${f2(raw.t)}`);
{
  const ds = [...new Set(C3.map((e) => e.date))].sort();
  const mid = ds[Math.floor(ds.length / 2)];
  const h1 = slope(C3.filter((e) => e.date < mid)), h2 = slope(C3.filter((e) => e.date >= mid));
  const s1 = meanT(S.filter((e) => e.date < mid).map((e) => e.y - COST), S.filter((e) => e.date < mid).map((e) => e.date));
  const s2 = meanT(S.filter((e) => e.date >= mid).map((e) => e.y - COST), S.filter((e) => e.date >= mid).map((e) => e.date));
  log(`전반(< ${mid}): 기울기 b ${f2(h1.b)} t ${f2(h1.t)} · 신호 비용 후 ${pc(s1.mean)} (n ${s1.n})`);
  log(`후반(≥ ${mid}): 기울기 b ${f2(h2.b)} t ${f2(h2.t)} · 신호 비용 후 ${pc(s2.mean)} (n ${s2.n})`);
}
{
  const ad = [...C3].map((e) => e.addv).sort((a, b) => a - b);
  const c1 = ad[Math.floor(ad.length / 3)], c2 = ad[Math.floor((2 * ad.length) / 3)];
  for (const [name, f] of [["ADDV 하위 1/3", (e) => e.addv < c1], ["ADDV 중간 1/3", (e) => e.addv >= c1 && e.addv < c2], ["ADDV 상위 1/3", (e) => e.addv >= c2]]) {
    const r = slope(C3.filter(f));
    const s = S.filter(f);
    const m = meanT(s.map((e) => e.y - COST), s.map((e) => e.date));
    log(`${name}: 기울기 b ${f2(r.b)} t ${f2(r.t)} (n ${r.n}) · 신호 비용 후 ${pc(m.mean)} (n ${m.n})`);
  }
}
{
  const wide = (e) => (uni.breadth(e.date) ?? 0) >= 0.08;
  const r = slope(C3.filter((e) => !wide(e)));
  const s = S.filter((e) => !wide(e));
  const m = meanT(s.map((e) => e.y - COST), s.map((e) => e.date));
  log(`시장 전체 급증일(≥8%) 제외: 기울기 b ${f2(r.b)} t ${f2(r.t)} · 신호 비용 후 ${pc(m.mean)} (n ${m.n})`);
}
{
  const contrib = new Map();
  for (const e of S) contrib.set(e.t, (contrib.get(e.t) ?? 0) + e.y);
  const top = new Set([...contrib.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([t]) => t));
  const s = S.filter((e) => !top.has(e.t));
  const m = meanT(s.map((e) => e.y - COST), s.map((e) => e.date));
  log(`신호 상위 10종목 제외: 비용 후 ${pc(m.mean)} · t ${f2(m.t)} (n ${m.n})`);
}
for (const h of [5, 60]) {
  const withH = (list) => list.filter((e) => inPeriod(e, P)).map((e) => ({ ...e, y: excess(e, h) })).filter((e) => e.y !== null);
  const c3 = withH(groups.C3), s = withH(groups.S);
  const r = slope(c3);
  const m = meanT(s.map((e) => e.y - COST), s.map((e) => e.date));
  log(`보유 ${h}일: 기울기 b ${f2(r.b)} t ${f2(r.t)} (n ${r.n}) · 신호 비용 후 ${pc(m.mean)} (n ${m.n})`);
}
{
  const neg = slope(C3.filter((e) => e.ear < 0)), pos = slope(C3.filter((e) => e.ear >= 0));
  log(`기울기 EAR<0 쪽: b ${f2(neg.b)} t ${f2(neg.t)} · EAR≥0 쪽: b ${f2(pos.b)} t ${f2(pos.t)}`);
}

log();
log(`══ 요약: P1 ${P1pass ? "통과" : "실패"} · P2 ${P2pass ? "통과" : "실패"} ══`);
const file = `data/research/earnings-${period}.txt`;
fs.writeFileSync(file, out.join("\n") + "\n");
console.log(`→ ${file}`);
