#!/usr/bin/env node
// 연구용(B2, docs/HYPOTHESIS_B2_INSIDER.md 3·6장): 내부자 집단 매수(N≥2) 판정.
//
//   node scripts/research/backtest-insider.mjs --period dev|holdout   → data/research/insider-<period>.txt
//
// · P1: S 평균 초과(day 1 시가 → day 20 종가 − 같은 날 Form 4 종목군 유동 종목 평균), 자르지 않음, day 0 날짜 군집 t.
//       개발 t ≥ 2.0 / 보류 t ≥ 1.5, 그리고 «반전 점검»(같은 날·직전 20일 수익률 5분위가 같은 종목 평균을 뺀 값)의 부호 +.
// · P2: S 평균 초과 − 60bp > 0 (점추정).
// · holdout: 문서에 «### 개발 구간 판정 기록»과 «개발 P1: 통과»가 있고, insider-dev.txt 의 판정도 통과여야 돌고, 한 번 돌면 insider-holdout.done 으로 잠긴다.

import fs from "node:fs";

import { COST, DEV, H, LIQ, inPeriod } from "./earnings-lib.mjs";
import { HOLD, N_MAIN, loadInsiderEvents } from "./insider-events.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (i % 2 === 0 ? [...a, [x.replace(/^--/, ""), arr[i + 1]]] : a), []));
const period = args.period ?? "dev";
const PERIODS = { dev: DEV, holdout: HOLD };
if (!PERIODS[period]) { console.error("✖ --period dev|holdout"); process.exit(2); }
const P = PERIODS[period];
const T_PASS = period === "dev" ? 2.0 : 1.5;
const H_LONG = 60, PRIOR = 20;
const DOC = "docs/HYPOTHESIS_B2_INSIDER.md";
const doneFile = "data/research/insider-holdout.done";

if (period === "holdout") {
  const doc = fs.readFileSync(DOC, "utf8");
  if (!doc.includes("### 개발 구간 판정 기록") || !doc.includes("개발 P1: 통과")) { console.error(`✖ ${DOC} 에 개발 구간 판정(«개발 P1: 통과»)이 없습니다. 보류 구간을 열 수 없습니다.`); process.exit(2); }
  // 문서 문구만으로는 실수로 통과될 수 있어(12/1 실제로 한 번 겪음), 스크립트가 쓴 개발 결과 파일도 확인한다
  const devOut = "data/research/insider-dev.txt";
  if (!fs.existsSync(devOut) || !/→ 개발 P1: 통과\n/.test(fs.readFileSync(devOut, "utf8"))) { console.error(`✖ ${devOut} 의 개발 판정이 «통과»가 아닙니다. 보류 구간을 열 수 없습니다.`); process.exit(2); }
  if (fs.existsSync(doneFile)) { console.error(`✖ 보류 구간은 이미 한 번 열었습니다(${doneFile}).`); process.exit(2); }
}

const out = [];
const log = (s = "") => { console.log(s); out.push(s); };
const pc = (x) => (x === null || x === undefined || Number.isNaN(x) ? "—" : `${(x * 100).toFixed(2)}%`);
const f2 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? "—" : x.toFixed(2));

/** 평균과 군집 t (G/(G−1) 보정) */
function meanT(ys, keys) {
  const n = ys.length;
  if (n < 2) return { n, mean: n ? ys[0] : null, se: null, t: null, G: n };
  const mean = ys.reduce((a, x) => a + x, 0) / n;
  const g = new Map();
  keys.forEach((k, i) => g.set(k, (g.get(k) ?? 0) + ys[i] - mean));
  const G = g.size;
  const se = Math.sqrt(([...g.values()].reduce((s, v) => s + v * v, 0) / (n * n)) * (G / Math.max(1, G - 1)));
  return { n, mean, se, t: se > 0 ? mean / se : null, G };
}

// ── 데이터 ──
const { bars, uni, groups } = loadInsiderEvents({ horizons: [H, H_LONG] });
const inP = (list) => list.filter((e) => inPeriod(e, P));

const fwd = (e, h = H) => {
  const b = bars.get(e.t);
  if (e.i0 + h >= b.length) return null;
  const base = uni.fwdMean(e.date, h);
  return base === null ? null : b[e.i0 + h].c / b[e.i0 + 1].o - 1 - base;
};

// 반전 점검용: 사건 날짜마다 Form 4 종목군 유동 종목의 (직전 20일 수익률, 20일 앞 수익률)
const S = inP(groups.S).map((e) => ({ ...e, y: fwd(e) })).filter((e) => e.y !== null);
const needDates = new Set(S.map((e) => e.date));
const day = new Map(); // date → [{p, f}]
for (const [t, b] of bars) {
  const ev = uni.evals.get(t);
  for (let i = PRIOR; i + H < b.length; i += 1) {
    if (!needDates.has(b[i].date)) continue;
    const v = ev[i];
    if (!v || v.addv20 === null || v.addv20 < LIQ) continue;
    if (!day.has(b[i].date)) day.set(b[i].date, []);
    day.get(b[i].date).push({ p: b[i].c / b[i - PRIOR].c - 1, f: b[i + H].c / b[i + 1].o - 1 });
  }
}
const quint = (arr, x) => { // arr 정렬됨 → 0..4
  let k = 0;
  for (let q = 1; q < 5; q += 1) if (x > arr[Math.floor((q * arr.length) / 5)]) k = q;
  return k;
};
const revEx = (e) => {
  const list = day.get(e.date);
  if (!list || list.length < 25) return null;
  const ps = list.map((x) => x.p).sort((a, b) => a - b);
  const b = bars.get(e.t);
  const q = quint(ps, b[e.i0].c / b[e.i0 - PRIOR].c - 1);
  const same = list.filter((x) => quint(ps, x.p) === q);
  const raw = b[e.i0 + H].c / b[e.i0 + 1].o - 1;
  return raw - same.reduce((a, x) => a + x.f, 0) / same.length;
};

// ── 판정 ──
log(`B2 ver3-i1 — ${period} 구간 ${P[0]} ~ ${P[1]} · 신호 S = 내부자 집단 매수 N≥${N_MAIN} · 보유 ${H}거래일`);
const m = meanT(S.map((e) => e.y), S.map((e) => e.date));
const mM = meanT(S.map((e) => e.y), S.map((e) => e.date.slice(0, 7)));
const rv = S.map((e) => ({ e, y: revEx(e) })).filter((x) => x.y !== null);
const mR = meanT(rv.map((x) => x.y), rv.map((x) => x.e.date));
const p1 = m.mean > 0 && m.t !== null && m.t >= T_PASS && mR.mean > 0;
const p2 = m.mean - COST > 0;
log();
log("══ 판정 ══");
log(`P1 평균 초과 ${pc(m.mean)} · 날짜 군집 SE ${pc(m.se)} · t ${f2(m.t)} (n ${m.n}, G ${m.G}) · 달 군집 t ${f2(mM.t)} (G ${mM.G})`);
log(`   반전 점검(같은 날·직전 20일 5분위 기준) ${pc(mR.mean)} · t ${f2(mR.t)} (n ${mR.n}) → 부호 ${mR.mean > 0 ? "+" : "−"}`);
log(`   기준: > 0 이고 t ≥ ${T_PASS} 이고 반전 점검 부호 + → ${period === "dev" ? "개발" : "보류"} P1: ${p1 ? "통과" : "실패"}`);
log(`P2 비용 후 ${pc(m.mean - COST)} → ${p2 ? "통과" : "실패"} (점추정)`);

// ── 보고만 ──
log();
log("══ 보고만 (판정 불변) ══");
const line = (name, list, h = H) => {
  const ys = [], ks = [];
  for (const e of list) { const y = fwd(e, h); if (y !== null) { ys.push(y); ks.push(e.date); } }
  const r = meanT(ys, ks);
  log(`${name.padEnd(28)} n ${String(r.n).padStart(5)} · 평균 초과 ${pc(r.mean).padStart(7)} · t ${f2(r.t).padStart(5)}`);
};
log("[그룹]");
line("C1 단독 매수(1명)", inP(groups.C1));
line(`S  N≥${N_MAIN}`, inP(groups.S));
line("S3 N≥3", inP(groups.S3));
line("S 중 정확히 2명", inP(groups.S).filter((e) => e.n === 2));
line("C2 집단 매도 N≥3", inP(groups.C2));
line("S 중 실적 직후(10거래일)", inP(groups.SE));
line("S 중 실적 직후 아님", inP(groups.S).filter((e) => !inP(groups.SE).some((x) => x.t === e.t && x.i0 === e.i0)));
line("C3 N≥3 중 실적 직후", inP(groups.C3));
log("[견고성 — S]");
{
  const sum = new Map();
  for (const e of S) sum.set(e.t, (sum.get(e.t) ?? 0) + e.y);
  const top = new Set([...sum].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([t]) => t));
  line("상위 10종목(합계) 제외", S.filter((e) => !top.has(e.t)));
  const ds = [...new Set(S.map((e) => e.date))].sort();
  const mid = ds[Math.floor(ds.length / 2)];
  line(`전반(< ${mid})`, S.filter((e) => e.date < mid));
  line("후반", S.filter((e) => e.date >= mid));
  const terc = (key, name) => {
    const v = S.map(key).sort((a, b) => a - b);
    const c1 = v[Math.floor(v.length / 3)], c2 = v[Math.floor((2 * v.length) / 3)];
    line(`${name} 하위 1/3`, S.filter((e) => key(e) < c1));
    line(`${name} 중간 1/3`, S.filter((e) => key(e) >= c1 && key(e) < c2));
    line(`${name} 상위 1/3`, S.filter((e) => key(e) >= c2));
  };
  terc((e) => e.addv, "ADDV");
  terc((e) => e.usd, "매수 금액");
  line("CEO·CFO 포함", S.filter((e) => e.cx));
  line("CEO·CFO 없음", S.filter((e) => !e.cx));
  line("2023-04 이후(10b5-1 표시 기간)", S.filter((e) => e.date >= "2023-04-01"));
  line(`보유 ${H_LONG}일`, S, H_LONG);
}

const file = `data/research/insider-${period}.txt`;
fs.writeFileSync(file, out.join("\n") + "\n");
if (period === "holdout") fs.writeFileSync(doneFile, `${new Date().toISOString()} P1 ${p1 ? "통과" : "실패"}\n`);
console.log(`→ ${file}`);
