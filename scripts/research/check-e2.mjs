#!/usr/bin/env node
// 연구용(ver3-e2, docs/HYPOTHESIS_E2_EARNINGS_VS_SPIKE.md): 실적 급등(S) vs 비실적 급등(C1)의 20일 초과수익 차이 d.
//
//   node scripts/research/check-e2.mjs --period dev|holdout|forward   → data/research/e2-<period>.txt
//
// · 통계: S∪C1 에서 y = a + d·E (E=1 실적일), day 0 날짜 군집 SE(G/(G−1) 보정). 수익률은 자르지 않음(자른 d 는 보고만).
// · holdout: 문서 상태가 «확정»이어야 하고, 한 번 돌면 data/research/e2-holdout.done 을 남겨 다시 못 돈다.
// · forward: S(20일 수익률이 끝난 것)가 400건 미만이면 사건 수만 출력하고 끝(수익률 계산 안 함). 이상이면 한 번 판정.
// · dev: 이미 본 데이터. 언제든 다시 계산 가능.
// · ver3-e2.1(12/1 확정): forward 의 C1 은 «받은 EDGAR 데이터에 2.02 공시가 1건 이상 있는 종목»으로 제한한다.
//   holdout(1차)은 e2 원 정의로 이미 판정했다. dev 는 --c1 filer 로 같은 제한을 걸어 볼 수 있다(보고용).

import fs from "node:fs";

import { COST, DEV, H, HOLD, buildEvents, buildUniverse, inPeriod, loadBars, loadEdgar } from "./earnings-lib.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (i % 2 === 0 ? [...a, [x.replace(/^--/, ""), arr[i + 1]]] : a), []));
const period = args.period;
const PERIODS = { dev: DEV, holdout: HOLD, forward: ["2026-10-19", "9999-12-31"] };
if (!PERIODS[period]) { console.error("✖ --period dev|holdout|forward"); process.exit(2); }
const P = PERIODS[period];
const T_PASS = 1.5, FORWARD_MIN = 400;
const DOC = "docs/HYPOTHESIS_E2_EARNINGS_VS_SPIKE.md";
const doneFile = `data/research/e2-${period}.done`;

if (period !== "dev") {
  if (!fs.readFileSync(DOC, "utf8").includes("> 상태: **확정")) { console.error(`✖ ${DOC} 상태가 «확정»이 아닙니다.`); process.exit(2); }
  if (fs.existsSync(doneFile)) { console.error(`✖ ${period} 는 이미 한 번 열었습니다(${doneFile}). 다시 돌리지 않습니다.`); process.exit(2); }
}

const out = [];
const log = (s = "") => { console.log(s); out.push(s); };
const pc = (x) => (x === null || Number.isNaN(x) ? "—" : `${(x * 100).toFixed(2)}%`);
const f2 = (x) => (x === null || Number.isNaN(x) ? "—" : x.toFixed(2));

// ── 통계 ──
const pctl = (arr, q) => { const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.max(0, Math.floor(q * (a.length - 1))))]; };
const winsor = (arr) => { const lo = pctl(arr, 0.01), hi = pctl(arr, 0.99); return arr.map((x) => Math.min(hi, Math.max(lo, x))); };
/** y = a + d·E, 군집 SE */
function diffReg(rows, key = (r) => r.date, ys = rows.map((r) => r.y)) {
  const n = rows.length;
  const mx = rows.reduce((s, r) => s + r.E, 0) / n, my = ys.reduce((s, y) => s + y, 0) / n;
  let sxx = 0, sxy = 0;
  rows.forEach((r, i) => { sxx += (r.E - mx) ** 2; sxy += (r.E - mx) * (ys[i] - my); });
  const d = sxy / sxx, a = my - d * mx;
  const g = new Map();
  rows.forEach((r, i) => { const k = key(r); g.set(k, (g.get(k) ?? 0) + (r.E - mx) * (ys[i] - a - d * r.E)); });
  const G = g.size;
  const se = Math.sqrt(([...g.values()].reduce((s, v) => s + v * v, 0) / (sxx * sxx)) * (G / Math.max(1, G - 1)));
  return { n, d, se, t: d / se, G, nS: rows.filter((r) => r.E === 1).length, nC: rows.filter((r) => r.E === 0).length };
}
function meanT(ys, keys) {
  const n = ys.length;
  if (n < 2) return { n, mean: n ? ys[0] : null, t: null };
  const mean = ys.reduce((a, x) => a + x, 0) / n;
  const g = new Map();
  keys.forEach((k, i) => g.set(k, (g.get(k) ?? 0) + ys[i] - mean));
  const G = g.size;
  const se = Math.sqrt(([...g.values()].reduce((s, v) => s + v * v, 0) / (n * n)) * (G / Math.max(1, G - 1)));
  return { n, mean, t: mean / se };
}

// ── 데이터 ──
const { bars } = loadBars();
const uni = buildUniverse(bars);
const { edgar } = loadEdgar();
const { groups } = buildEvents(bars, uni, edgar); // buildEvents 는 day 0 뒤 H봉이 있는 사건만 남긴다
const filerOnly = period === "forward" || (period === "dev" && args.c1 === "filer");
const isFiler = (e) => (edgar.get(e.t)?.length ?? 0) > 0;
const S0 = groups.S.filter((e) => inPeriod(e, P));
const C0 = groups.C1.filter((e) => inPeriod(e, P) && (!filerOnly || isFiler(e)));

log(`${filerOnly ? "ver3-e2.1 (C1 = 2.02 공시 종목만)" : "ver3-e2"} — ${period} 구간 ${P[0]} ~ ${period === "forward" ? "(지금까지)" : P[1]} · 20일 수익률이 끝난 사건 S ${S0.length} · C1 ${C0.length}`);

if (period === "forward" && S0.length < FORWARD_MIN) {
  log(`S 가 ${FORWARD_MIN}건 미만이라 수익률은 계산하지 않습니다(문서 4장). 데이터가 최신인지 확인: 일봉 마지막 날짜를 보세요.`);
  fs.writeFileSync(`data/research/e2-${period}-count.txt`, out.join("\n") + "\n");
  process.exit(0);
}

const ex = (e) => {
  const b = bars.get(e.t);
  const base = uni.fwdMean(e.date, H);
  return base === null ? null : b[e.i0 + H].c / b[e.i0 + 1].o - 1 - base;
};
const rows = [...S0.map((e) => ({ ...e, E: 1 })), ...C0.map((e) => ({ ...e, E: 0 }))].map((r) => ({ ...r, y: ex(r) })).filter((r) => r.y !== null);
const month = (r) => r.date.slice(0, 7);

// ── 판정 ──
const main = diffReg(rows);
const mainM = diffReg(rows, month);
log();
log("══ 판정: d = 평균(S) − 평균(C1), 20일 초과, 자르지 않음 ══");
log(`d = ${pc(main.d)} · 날짜 군집 SE ${pc(main.se)} · t = ${f2(main.t)} (G ${main.G}) · 달 군집 t = ${f2(mainM.t)} (G ${mainM.G}) · S ${main.nS} · C1 ${main.nC}`);
const verdict = main.d > 0 && main.t >= T_PASS ? "통과" : main.d < 0 ? "기각(부호 반대)" : "판단 불가(d > 0 이나 t < 1.5, 검정력 부족)";
log(`기준: d > 0 이고 t ≥ ${T_PASS} → ${verdict}`);

// ── 보고만 ──
log();
log("══ 보고만 (판정 불변) ══");
const S = rows.filter((r) => r.E === 1), C = rows.filter((r) => r.E === 0);
const ms = meanT(S.map((r) => r.y), S.map((r) => r.date)), mc = meanT(C.map((r) => r.y), C.map((r) => r.date));
const msn = meanT(S.map((r) => r.y - COST), S.map((r) => r.date));
log(`S 평균 ${pc(ms.mean)} (t ${f2(ms.t)}) · 비용 후 ${pc(msn.mean)} (t ${f2(msn.t)}) · C1 평균 ${pc(mc.mean)} (t ${f2(mc.t)})`);
const w = diffReg(rows, (r) => r.date, winsor(rows.map((r) => r.y)));
log(`상하위 1% 자른 d ${pc(w.d)} · t ${f2(w.t)}`);
{
  const ds = [...new Set(rows.map((r) => r.date))].sort();
  const mid = ds[Math.floor(ds.length / 2)];
  const a = diffReg(rows.filter((r) => r.date < mid)), b = diffReg(rows.filter((r) => r.date >= mid));
  log(`전반(< ${mid}) d ${pc(a.d)} t ${f2(a.t)} · 후반 d ${pc(b.d)} t ${f2(b.t)}`);
}
{
  const ad = rows.map((r) => r.addv).sort((x, y) => x - y);
  const c1 = ad[Math.floor(ad.length / 3)], c2 = ad[Math.floor((2 * ad.length) / 3)];
  for (const [name, f] of [["ADDV 하위 1/3", (r) => r.addv < c1], ["ADDV 중간 1/3", (r) => r.addv >= c1 && r.addv < c2], ["ADDV 상위 1/3", (r) => r.addv >= c2]]) {
    const r = diffReg(rows.filter(f));
    log(`${name}: d ${pc(r.d)} t ${f2(r.t)} (S ${r.nS} · C1 ${r.nC})`);
  }
}

const file = `data/research/e2-${period}.txt`;
fs.writeFileSync(file, out.join("\n") + "\n");
if (period !== "dev") fs.writeFileSync(doneFile, `${new Date().toISOString()} ${verdict}\n`);
console.log(`→ ${file}`);
