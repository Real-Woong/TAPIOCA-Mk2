#!/usr/bin/env node
// 연구용(M1, docs/HYPOTHESIS_M1_MOMENTUM_BASELINE.md 4·5장): 12-2 모멘텀 상위 10분위(롱 온리, 월간) 기준선 판정.
//
//   node scripts/research/backtest-momentum.mjs --period dev|holdout   → data/research/m1-<period>.txt
//
// · 전략 = French 「10 Portfolios Formed on Momentum (prior 12-2)」 Hi PRIOR(가치가중, 월간, 비용 전 총수익).
// · 시장 = Mkt-RF + RF (비용 없음, 사고 그대로 보유).
// · 비용(고정): 월 18bp = 2 × 교체율 30.0% × 편도 30bp (turnover-momentum.mjs, 문서 6장 3단계). 전략에서만 뺀다.
// · 세금 두 경우(문서 4장, 투자금을 모르므로 둘 다):
//     세금0  : 세금 없음(연 이익이 공제 안에 드는 경우)
//     세금22 : 최악 — 공제 무시, 양(+)의 해 이익의 22%. 전략은 매년 이익이 실현돼 그해 세금을 내고(손실 이월 무시),
//              시장 보유는 기간 끝에 한 번 총이익의 22%(양수일 때).
// · 판정(고정): 연 초과수익 = CAGR(전략) − CAGR(시장) > +2% 가 개발·보류 모두에서 성립해야 «기준선 합격». 세금 두 경우를 따로 본다.
// · holdout: 문서에 «### 개발 구간 판정 기록»이 있고, m1-dev.txt 에 개발 판정이 통과로 찍혀 있어야 하며, 한 번만 열린다.

import fs from "node:fs";

import { parseFrenchMonthly } from "./french-lib.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (i % 2 === 0 ? [...a, [x.replace(/^--/, ""), arr[i + 1]]] : a), []));
const period = args.period ?? "dev";
const PERIODS = { dev: ["2011-01", "2018-12"], holdout: ["2019-01", "2026-09"] };
if (!PERIODS[period]) { console.error("✖ --period dev|holdout"); process.exit(2); }
const [FROM, TO] = PERIODS[period];
const DOC = "docs/HYPOTHESIS_M1_MOMENTUM_BASELINE.md";
const doneFile = "data/research/m1-holdout.done";
const COST_M = 2 * 0.300 * 0.003; // 월 비용(고정)
const TAX = 0.22, HURDLE = 0.02;

if (period === "holdout") {
  if (!fs.readFileSync(DOC, "utf8").includes("### 개발 구간 판정 기록")) { console.error(`✖ ${DOC} 에 «### 개발 구간 판정 기록»이 없습니다.`); process.exit(2); }
  const devOut = "data/research/m1-dev.txt";
  if (!fs.existsSync(devOut) || !/→ 개발 세금0: 통과\n/.test(fs.readFileSync(devOut, "utf8"))) { console.error(`✖ ${devOut} 의 개발 판정이 통과가 아닙니다. 보류 구간을 열 수 없습니다.`); process.exit(2); }
  if (fs.existsSync(doneFile)) { console.error(`✖ 보류 구간은 이미 한 번 열었습니다(${doneFile}).`); process.exit(2); }
}

const out = [];
const log = (s = "") => { console.log(s); out.push(s); };
const pc = (x) => (x === null || Number.isNaN(x) ? "—" : `${(x * 100).toFixed(2)}%`);

// ── 자료 ──
const mom = parseFrenchMonthly(fs.readFileSync("data/research/french/10_Portfolios_Prior_12_2.csv", "utf8"));
const fac = parseFrenchMonthly(fs.readFileSync("data/research/french/F-F_Research_Data_Factors.csv", "utf8"));
const hi = mom.cols.indexOf("Hi PRIOR"), mk = fac.cols.indexOf("Mkt-RF"), rf = fac.cols.indexOf("RF");
if (hi < 0 || mk < 0 || rf < 0) throw new Error("열을 찾지 못했습니다");
const months = [...mom.rows.keys()].filter((m) => m >= FROM && m <= TO && fac.rows.has(m)).sort();
const S = months.map((m) => mom.rows.get(m)[hi] / 100);
const M = months.map((m) => (fac.rows.get(m)[mk] + fac.rows.get(m)[rf]) / 100);
if (S.some(Number.isNaN) || M.some(Number.isNaN)) throw new Error("결측 월이 있습니다");

// ── 통계 ──
const years = months.length / 12;
const growth = (r) => r.reduce((w, x) => w * (1 + x), 1);
const cagr = (w) => w ** (1 / years) - 1;
const sd = (a) => { const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const mdd = (r) => { let w = 1, peak = 1, d = 0; for (const x of r) { w *= 1 + x; peak = Math.max(peak, w); d = Math.min(d, w / peak - 1); } return d; };
const tstat = (a) => (a.reduce((s, x) => s + x, 0) / a.length) / (sd(a) / Math.sqrt(a.length));

/** 전략: 해마다 이익이 실현돼 세금(양의 해만) */
function taxedStrategy(r, ms) {
  let w = 1;
  const byYear = new Map();
  r.forEach((x, i) => { const y = ms[i].slice(0, 4); byYear.set(y, (byYear.get(y) ?? 1) * (1 + x)); });
  for (const g of byYear.values()) { const ret = g - 1; w *= 1 + ret - TAX * Math.max(0, ret); }
  return w;
}
/** 시장 보유: 기간 끝에 한 번, 총이익의 22%(양수일 때) */
const taxedHold = (w) => 1 + (w - 1) - TAX * Math.max(0, w - 1);

const Snet = S.map((x) => x - COST_M);
const w = { sGross: growth(S), sNet: growth(Snet), m: growth(M) };
const cases = {
  "세금0": { s: w.sNet, m: w.m },
  "세금22": { s: taxedStrategy(Snet, months), m: taxedHold(w.m) },
};

log(`M1 ver3-m1 — ${period} 구간 ${FROM} ~ ${TO} (${months.length}개월) · 전략 = 12-2 모멘텀 상위 10분위(French 가치가중) · 비용 월 ${(COST_M * 1e4).toFixed(0)}bp 고정`);
log();
log("══ 판정: 연 초과수익 = CAGR(전략, 비용·세금 후) − CAGR(시장 보유, 세금 후) ══");
const verdicts = {};
for (const [name, c] of Object.entries(cases)) {
  const ex = cagr(c.s) - cagr(c.m);
  verdicts[name] = ex > HURDLE;
  log(`${name.padEnd(6)} 전략 ${pc(cagr(c.s))} · 시장 ${pc(cagr(c.m))} · 초과 ${pc(ex)} → 기준 +${HURDLE * 100}% ${ex > HURDLE ? "통과" : "미달"}`);
}
const lbl = period === "dev" ? "개발" : "보류";
for (const [name, ok] of Object.entries(verdicts)) log(`→ ${lbl} ${name}: ${ok ? "통과" : "미달"}`);

log();
log("══ 보고만 (판정 불변) ══");
const exM = S.map((x, i) => x - M[i]);
log(`비용 전 연 초과 ${pc(cagr(w.sGross) - cagr(w.m))} · 비용 후(세금 전) ${pc(cagr(w.sNet) - cagr(w.m))} · 비용 자체 연 ${pc(cagr(w.sGross) - cagr(w.sNet))}`);
log(`월 초과수익(전략 − 시장, 비용 후) 평균 ${pc(Snet.reduce((a, x, i) => a + x - M[i], 0) / months.length)} · t ${tstat(Snet.map((x, i) => x - M[i])).toFixed(2)} (참고용, 검정력 부족)`);
log(`변동성(연) 전략 ${pc(sd(Snet) * Math.sqrt(12))} · 시장 ${pc(sd(M) * Math.sqrt(12))} · 최대 낙폭 전략 ${pc(mdd(Snet))} · 시장 ${pc(mdd(M))}`);
log("비용 민감도(세금 전 연 초과): " + [0.5, 1, 2].map((k) => `비용×${k} ${pc(cagr(growth(S.map((x) => x - COST_M * k))) - cagr(w.m))}`).join(" · "));
log("연도별 초과(비용 후, 세금 전):");
const ys = [...new Set(months.map((m) => m.slice(0, 4)))];
for (const y of ys) {
  const idx = months.map((m, i) => (m.startsWith(y) ? i : -1)).filter((i) => i >= 0);
  const s = growth(idx.map((i) => Snet[i])) - 1, m = growth(idx.map((i) => M[i])) - 1;
  log(`  ${y}  전략 ${pc(s).padStart(8)}  시장 ${pc(m).padStart(8)}  초과 ${pc(s - m).padStart(8)}${idx.length < 12 ? `  (${idx.length}개월)` : ""}`);
}

const file = `data/research/m1-${period}.txt`;
fs.writeFileSync(file, out.join("\n") + "\n");
if (period === "holdout") fs.writeFileSync(doneFile, `${new Date().toISOString()} ${Object.entries(verdicts).map(([k, v]) => `${k}:${v ? "통과" : "미달"}`).join(" ")}\n`);
console.log(`→ ${file}`);
