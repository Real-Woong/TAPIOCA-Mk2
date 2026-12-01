// B1(docs/HYPOTHESIS_B1_EARNINGS.md) 사건 만들기 — count-earnings.mjs 와 backtest-earnings.mjs 가 같이 쓴다.
// 정의를 한곳에 둬서 «센 사건»과 «분석한 사건»이 어긋나지 않게 한다.

import fs from "node:fs";

import { evaluateDay } from "../../src/compute/indicators.js";
import { SETTINGS } from "../../src/compute/settings.js";

export const DEV = ["2022-05-01", "2025-04-30"];
export const HOLD = ["2025-05-01", "2026-10-16"];
export const H = 20; // day 1 시가 → day 20 종가
export const EAR_MIN = 0.05;
export const RVOL_MIN = SETTINGS.rvolMin;
export const CLV_MIN = SETTINGS.clvMin;
export const LIQ = SETTINGS.addvMinUsd;
export const COST = 0.006;
const DEDUP = 10;

/** backtest.mjs 와 같은 제외 규칙 */
export function loadBars(file = "data/research/bars-5y.jsonl") {
  const bars = new Map();
  const skipped = { suspect: 0, short: 0, jump: 0 };
  const avgV = (a, from, to) => { let s = 0; for (let k = from; k < to; k += 1) s += a[k].v; return s / (to - from); };
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    if (r.suspect) { skipped.suspect += 1; continue; }
    if (r.bars.length < 250) { skipped.short += 1; continue; }
    let jump = false;
    for (let i = 5; i < r.bars.length - 5; i += 1) {
      const x = r.bars[i].c / r.bars[i - 1].c;
      if (x >= 0.4 && x <= 2.5) continue;
      const vr = avgV(r.bars, i, i + 5) / Math.max(1, avgV(r.bars, i - 5, i));
      if (x * vr > 0.5 && x * vr < 2) { jump = true; break; }
    }
    if (jump) { skipped.jump += 1; continue; }
    bars.set(r.ticker, r.bars);
  }
  return { bars, skipped };
}

/**
 * 종목-일 지표와 «그날 유동 종목» 기준값.
 *  mktRet(date)      : 유동 종목 당일 수익률 평균 (EAR 용)
 *  fwdMean(date, h)  : 유동 종목 «다음 날 시가 → h일째 종가» 평균 (초과수익 기준)
 *  fwdList(date)     : 유동 종목의 20일 수익률 목록 (검정력용 분산 추정 — 사건과 무관한 모집단)
 *  breadth(date)     : 유동 종목 중 RVOL≥3 비율 (시장 전체 급증일 판정)
 */
export function buildUniverse(bars, horizons = [5, H, 60]) {
  const evals = new Map();
  const day = new Map(); // date → {r:[합,수], f:{h:[합,수]}, list:[], spike:[합,수]}
  const get = (d) => {
    let x = day.get(d);
    if (!x) { x = { r: [0, 0], f: Object.fromEntries(horizons.map((h) => [h, [0, 0]])), list: [], spike: [0, 0] }; day.set(d, x); }
    return x;
  };
  for (const [t, b] of bars) {
    const arr = new Array(b.length);
    for (let i = SETTINGS.rvolWindow; i < b.length; i += 1) {
      const d = evaluateDay(b, i);
      if (!d) continue;
      arr[i] = d.values;
      if (d.values.addv20 === null || d.values.addv20 < LIQ) continue;
      const x = get(b[i].date);
      x.r[0] += b[i].c / b[i - 1].c - 1; x.r[1] += 1;
      x.spike[0] += d.values.rvol !== null && d.values.rvol >= RVOL_MIN ? 1 : 0; x.spike[1] += 1;
      for (const h of horizons) {
        if (i + h >= b.length) continue;
        const r = b[i + h].c / b[i + 1].o - 1;
        x.f[h][0] += r; x.f[h][1] += 1;
        if (h === H) x.list.push(r);
      }
    }
    evals.set(t, arr);
  }
  const avg = (a) => (a && a[1] ? a[0] / a[1] : null);
  return {
    evals,
    mktRet: (date) => avg(day.get(date)?.r),
    fwdMean: (date, h = H) => avg(day.get(date)?.f[h]),
    fwdList: (date) => day.get(date)?.list ?? [],
    breadth: (date) => avg(day.get(date)?.spike),
    dates: () => [...day.keys()].sort(),
  };
}

const nyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** EDGAR acceptanceDateTime(진짜 UTC, 11/30 확인) → 뉴욕 날짜·분 */
export function nyLocal(iso) {
  const p = Object.fromEntries(nyFmt.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
/** 첫 봉 인덱스: date 이상(strict=false) / 초과(strict=true) */
export function firstBar(b, date, strict) {
  let lo = 0, hi = b.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (strict ? b[m].date <= date : b[m].date < date) lo = m + 1; else hi = m; }
  return lo < b.length ? lo : null;
}

export function loadEdgar(file = "data/research/edgar-8k.jsonl") {
  const edgar = new Map();
  let total202 = 0;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    const list = r.filings.filter((f) => f.items.includes("2.02"));
    edgar.set(r.ticker, list);
    total202 += list.length;
  }
  return { edgar, total202 };
}

/**
 * 사건 그룹. 각 사건: {t, i0, date, ear, rvol, clv, addv}
 *  C3 실적 전체 · S 신호 · C2 실적 급락 · C1 비실적 급등(EDGAR 를 받은 종목만)
 * 앞뒤 봉: day 0 앞 60봉(RVOL), 뒤 H봉이 있어야 한다.
 */
export function buildEvents(bars, uni, edgar) {
  const groups = { S: [], C1: [], C2: [], C3: [] };
  const drop = { noBar: 0, dedup: 0, noWindow: 0, notLiquid: 0 };
  const earnDays = new Map();
  const make = (t, b, i, v) => {
    const m = uni.mktRet(b[i].date);
    if (m === null) return null;
    return { t, i0: i, date: b[i].date, ear: b[i].c / b[i - 1].c - 1 - m, rvol: v.rvol, clv: v.clv, addv: v.addv20 };
  };
  for (const [t, filings] of edgar) {
    const b = bars.get(t);
    if (!b) continue;
    const ev = uni.evals.get(t);
    const days = new Set();
    let last = -Infinity;
    for (const f of filings) {
      const ny = nyLocal(f.accepted);
      const i0 = firstBar(b, ny.date, ny.minutes >= 16 * 60); // 마감 후 → 다음 거래일, 그 외 → 그날(휴일이면 다음 거래일)
      if (i0 === null) { drop.noBar += 1; continue; }
      if (i0 - last < DEDUP) { drop.dedup += 1; continue; }
      last = i0;
      days.add(i0);
      if (i0 < SETTINGS.rvolWindow || i0 + H >= b.length || !ev[i0]) { drop.noWindow += 1; continue; }
      const v = ev[i0];
      if (v.addv20 === null || v.addv20 < LIQ) { drop.notLiquid += 1; continue; }
      const e = make(t, b, i0, v);
      if (!e) continue;
      groups.C3.push(e);
      if (e.ear >= EAR_MIN && v.rvol >= RVOL_MIN && v.clv >= CLV_MIN) groups.S.push(e);
      if (e.ear <= -EAR_MIN && v.rvol >= RVOL_MIN) groups.C2.push(e);
    }
    earnDays.set(t, days);
  }
  for (const [t, days] of earnDays) {
    const b = bars.get(t), ev = uni.evals.get(t);
    for (let i = SETTINGS.rvolWindow; i + H < b.length; i += 1) {
      const v = ev[i];
      if (!v || days.has(i) || v.addv20 === null || v.addv20 < LIQ) continue;
      if (v.rvol === null || v.rvol < RVOL_MIN || v.clv === null || v.clv < CLV_MIN) continue;
      const e = make(t, b, i, v);
      if (e && e.ear >= EAR_MIN) groups.C1.push(e);
    }
  }
  return { groups, drop };
}

export const inPeriod = (e, p) => e.date >= p[0] && e.date <= p[1];
