#!/usr/bin/env node
// 연구용(S1, docs/HYPOTHESIS_S1_SPINOFF.md §6): 수익률을 보기 전에 «사건 수»와 «검정력»만 계산한다.
//
//   node scripts/research/count-spinoffs.mjs [--from 2021-12-01] [--to 9999-12-31]   → data/research/spinoff-count.txt
//
// 지켜야 할 것: 분사 사건 종목의 «앞으로의 수익률»은 읽지 않는다.
//  · 사건 정의에 쓰는 값: 10-12B 제출일, 첫 봉 날짜(day 0), day 0 거래대금, day 1 시가.
//  · σ 는 «사건과 무관한 모집단»(첫 봉이 2022-06 이후이고 분사 후보 목록에 없는 NASDAQ 종목)의 120일 초과수익(SPY 기준)에서 추정한다.
//  · --from/--to: 문서 §5 범위. (가) 는 day 0 ≥ 2021-12-01(기본). (나) 로 넓히면 --from 2012-01-01.

import fs from "node:fs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (i % 2 === 0 ? [...a, [x.replace(/^--/, ""), arr[i + 1]]] : a), []));
const FROM = args.from ?? "2021-12-01", TO = args.to ?? "9999-12-31";
const H = 120, DV_MIN = 1e7, PX_MIN = 2, MONTHS_MAX = 18, SPLIT_MIN = 40, T_SPLIT = 2.0, T_ONE = 2.5, Z = 0.84, MDE_MAX = 0.08;

const out = [];
const log = (s = "") => { console.log(s); out.push(s); };

const readJsonl = (f) => fs.readFileSync(f, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
const bars10 = new Map(readJsonl("data/research/bars-10y.jsonl").filter((r) => r.bars?.length).map((r) => [r.ticker, r.bars]));
const cands = readJsonl("data/research/spinoff-candidates.jsonl");
const spy = bars10.get("SPY"), iwm = bars10.get("IWM");
if (!spy || !iwm) throw new Error("SPY/IWM 가격이 없습니다(fetch-long --range 10y --tickers SPY,IWM)");

const addMonths = (iso, m) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + m); return d.toISOString().slice(0, 10); };
const idxOf = (b) => new Map(b.map((x, i) => [x.date, i]));
const spyIdx = idxOf(spy);

// ── 분사 사건: 단계별로 센다 ──
const st = { cik: cands.length, ticker: 0, bars: 0, afterFiling: 0, within18: 0, inRange: 0, liquid: 0, matured: 0 };
const events = [];
for (const c of cands) {
  if (!c.tickers.length) continue;
  st.ticker += 1;
  const opts = c.tickers.filter((t) => bars10.has(t.ticker)).map((t) => ({ ...t, b: bars10.get(t.ticker) }));
  if (!opts.length) continue;
  st.bars += 1;
  // 주식 종류가 여럿이면 day 0 거래대금이 가장 큰 쪽(유동성만 본다)
  opts.sort((a, b) => b.b[0].c * b.b[0].v - a.b[0].c * a.b[0].v);
  const { ticker, exchange, b } = opts[0];
  const d0 = b[0].date;
  if (!(d0 > c.filed)) continue;       // 규칙 1: 첫 봉이 제출일 이후
  st.afterFiling += 1;
  if (d0 > addMonths(c.filed, MONTHS_MAX)) continue; // 규칙 2: 18개월 안
  st.within18 += 1;
  if (d0 < FROM || d0 > TO) continue;
  st.inRange += 1;
  if (b.length < 2) continue;
  const dv0 = b[0].c * b[0].v;
  if (!(dv0 >= DV_MIN) || !(b[1].o >= PX_MIN)) continue;
  st.liquid += 1;
  const matured = b.length > H; // day 1 = 인덱스 1, 청산 = 인덱스 H
  if (matured) st.matured += 1;
  events.push({ ticker, exchange, name: c.name, filed: c.filed, d0, dv0, matured, months: d0.slice(0, 7) });
}

log(`S1 사건 수 — 범위 day 0 ${FROM} ~ ${TO} · H = ${H}거래일 · 유동성(day 0 거래대금 ≥ $${DV_MIN / 1e6}M, day 1 시가 ≥ $${PX_MIN})`);
log();
log("══ 사건 만들기 단계 (수익률은 보지 않음) ══");
log(`10-12B 후보 CIK ${st.cik} → 현재 티커 있음 ${st.ticker} → 가격 있음 ${st.bars} → 첫 봉이 제출일 이후 ${st.afterFiling} → 18개월 안 ${st.within18} → 범위 안 ${st.inRange} → 유동성 통과 ${st.liquid} → ${H}일 지남 ${st.matured}`);
log(`가격 있음 ${st.bars}개 중 (규칙 1·2 탈락) ${st.bars - st.within18}: 이미 거래되던 회사의 등록·늦은 상장 등`);
const ex = {};
for (const e of events.filter((x) => x.matured)) ex[e.exchange ?? "없음"] = (ex[e.exchange ?? "없음"] ?? 0) + 1;
log(`거래소(성숙 사건): ${Object.entries(ex).map(([k, v]) => `${k} ${v}`).join(" · ")}`);

const mat = events.filter((e) => e.matured).sort((a, b) => (a.d0 < b.d0 ? -1 : 1));
log();
log("사건 목록(성숙 = 120일이 지난 것):");
for (const e of events.sort((a, b) => (a.d0 < b.d0 ? -1 : 1))) log(`  ${e.d0}  ${e.ticker.padEnd(6)} ${String(e.exchange).padEnd(7)} 거래대금 $${(e.dv0 / 1e6).toFixed(0).padStart(5)}M  ${e.matured ? "성숙" : "미성숙"}  ${e.name}`);

// ── 분할 여부 ──
const half = Math.floor(mat.length / 2);
const devN = half, holdN = mat.length - half;
const split = devN >= SPLIT_MIN && holdN >= SPLIT_MIN;
log();
log(`성숙 사건 ${mat.length} · 달 ${new Set(mat.map((e) => e.months)).size} → 날짜 반분 시 개발 ${devN} / 보류 ${holdN} → ${split ? `각각 ${SPLIT_MIN}건 이상 → 분할 판정(t ≥ ${T_SPLIT})` : `${SPLIT_MIN}건 미만 → 분할 없이 한 번 판정(t ≥ ${T_ONE})`}`);

// ── σ: 첫 봉이 2022-06 이후이고 분사 후보 목록에 없는 NASDAQ 종목의 120일 초과수익(SPY 기준) ──
const candTickers = new Set(cands.flatMap((c) => c.tickers.map((t) => t.ticker)));
const pop = [];
for (const r of readJsonl("data/research/bars-5y.jsonl")) {
  if (!r.bars.length || r.suspect || candTickers.has(r.ticker)) continue;
  const b = r.bars;
  if (b[0].date <= "2022-06-01" || b.length <= H) continue;
  if (!(b[0].c * b[0].v >= DV_MIN) || !(b[1].o >= PX_MIN)) continue;
  const iEnt = spyIdx.get(b[1].date), iEx = spyIdx.get(b[H].date);
  if (iEnt === undefined || iEx === undefined) continue;
  pop.push(b[H].c / b[1].o - 1 - (spy[iEx].c / spy[iEnt].o - 1));
}
const mean = pop.reduce((a, x) => a + x, 0) / Math.max(1, pop.length);
const sigma = pop.length > 2 ? Math.sqrt(pop.reduce((a, x) => a + (x - mean) ** 2, 0) / (pop.length - 1)) : NaN;
log();
log("══ 검정력 ══");
log(`σ(${H}일 초과, SPY 기준) = ${(sigma * 100).toFixed(1)}%  ← 모집단 ${pop.length}종목(2022-06 이후 신규 상장, 후보 목록 밖, 같은 유동성 기준)`);
log(`최소 검출 효과(검정력 80%) = (t 기준 + ${Z}) × SE · SE 하한 σ/√사건 수 · 상한 σ/√달 수 · 중간값을 종료 규칙에 사용`);
const months = new Set(mat.map((e) => e.months)).size;
let mdeUsed = NaN;
for (const [label, t] of [["분할 판정 t 2.0", T_SPLIT], ["분할 없음 t 2.5", T_ONE]]) {
  for (const [sl, sg] of [["σ", sigma], ["σ×1.5", sigma * 1.5]]) {
    if (!mat.length || !months) continue;
    const lo = (t + Z) * sg / Math.sqrt(mat.length), hi = (t + Z) * sg / Math.sqrt(months), mid = (lo + hi) / 2;
    log(`${label.padEnd(16)} ${sl.padEnd(6)} n ${String(mat.length).padStart(3)} 달 ${String(months).padStart(3)}  ${(lo * 100).toFixed(1)}% ~ ${(hi * 100).toFixed(1)}%  (중간 ${(mid * 100).toFixed(1)}%)`);
    if (sl === "σ" && ((split && t === T_SPLIT) || (!split && t === T_ONE))) mdeUsed = mid;
  }
}

log();
log(`══ 종료 규칙 (문서 §6): 최소 검출 효과 중간값 > ${MDE_MAX * 100}% 이면 시험하지 않는다 ══`);
let decision;
if (!mat.length) decision = "성숙 사건이 없다 → 이 범위에서는 검정 불가";
else if (mdeUsed <= MDE_MAX) decision = `통과: 최소 검출 효과 ${(mdeUsed * 100).toFixed(1)}% ≤ ${MDE_MAX * 100}% → 판정 단계로 진행`;
else decision = `걸림: 최소 검출 효과 ${(mdeUsed * 100).toFixed(1)}% > ${MDE_MAX * 100}% → ${FROM <= "2012-01-01" ? "범위 (나)에서도 걸렸다 → 시험 없이 종료" : "범위 (나)(--from 2012-01-01)로 한 번만 넓힌다"}`;
log(`→ ${decision}`);
log("이 판정은 사건 수와 모집단 분산만으로 나온 것이다(분사 사건의 수익률은 계산하지 않음).");

fs.writeFileSync(`data/research/spinoff-count${FROM <= "2012-01-01" ? "-b" : ""}.txt`, out.join("\n") + "\n");
