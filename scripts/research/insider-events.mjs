// B2(docs/HYPOTHESIS_B2_INSIDER.md) 사건 만들기 — count-insider.mjs 와 backtest-insider.mjs 가 같이 쓴다.
// 정의를 한곳에 둬서 «센 사건»과 «분석한 사건»이 어긋나지 않게 한다.

import fs from "node:fs";

import { H, LIQ, buildUniverse, firstBar, loadBars } from "./earnings-lib.mjs";
import { clusterDays, qualify } from "./insider-lib.mjs";
import { SETTINGS } from "../../src/compute/settings.js";

export const HOLD = ["2025-05-01", "2026-09-30"]; // 문서 5장 (★4 (가))
export const WINDOW = 30, MIN_USD = 10000, C3_BARS = 10;
export const N_MAIN = 2; // 7장 3단계 결과(12/1): N=3 최소효과 3.84% > 3% → 규칙대로 N=2

const norm = (s) => String(s ?? "").trim().toUpperCase().replace(/[./]/g, "-");
const ROLE_CX = /\bCEO\b|\bCFO\b|chief\s+(executive|financial)/i;

/**
 * 반환: {allBars, skipped, bars(Form 4 종목군), uni, txStat, drop, groups:{S, S3, C1, C2, C3}}
 * 사건: {t, i0, date, F, n, usd, cx(CEO·CFO 포함)}
 */
export function loadInsiderEvents({ horizons = [H] } = {}) {
  const { bars: allBars, skipped } = loadBars();
  const filers = JSON.parse(fs.readFileSync("data/research/insider-filers.json", "utf8"));
  const cikOf = new Map(), tickersOf = new Map(), earn = new Map();
  for (const line of fs.readFileSync("data/research/edgar-8k.jsonl", "utf8").split("\n")) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    cikOf.set(r.ticker, r.cik);
    tickersOf.set(r.cik, [...(tickersOf.get(r.cik) ?? []), r.ticker]);
    earn.set(r.ticker, r.filings.filter((f) => f.items.includes("2.02")).map((f) => f.filed));
  }
  const bars = new Map([...allBars].filter(([t]) => filers[cikOf.get(t)]));
  const uni = buildUniverse(bars, horizons);

  const byTicker = { P: new Map(), S: new Map() };
  const txStat = { rows: 0, P: 0, S: 0, noTicker: 0, ambiguous: 0 };
  for (const line of fs.readFileSync("data/research/insider-tx.jsonl", "utf8").split("\n")) {
    if (!line) continue;
    txStat.rows += 1;
    const raw = JSON.parse(line);
    const q = qualify(raw, raw.code);
    if (!q) continue;
    const ts = (tickersOf.get(q.cik) ?? []).filter((t) => bars.has(t));
    const t = ts.length === 1 ? ts[0] : ts.find((x) => x === norm(q.symbol));
    if (!ts.length) { txStat.noTicker += 1; continue; }
    if (!t) { txStat.ambiguous += 1; continue; } // 여러 주식 종류 중 어느 것인지 모름
    const m = byTicker[q.code];
    if (!m.has(t)) m.set(t, []);
    m.get(t).push(q);
    txStat[q.code] += 1;
  }

  // 공시일 F → day 0 = (F 다음 거래일) − 1. 같은 종목은 앞 사건 day 0 부터 H거래일 안엔 새 사건 없음.
  const drop = { noBar: 0, noWindow: 0, notLiquid: 0 };
  function events(map, accept) {
    const list = [];
    for (const [t, txs] of map) {
      const b = bars.get(t), ev = uni.evals.get(t);
      const titleOf = new Map(txs.map((x) => [x.owner, x.title ?? ""]));
      let last = -Infinity;
      for (const d of clusterDays(txs, { windowDays: WINDOW, minUsd: MIN_USD })) {
        if (!accept(d.n)) continue;
        const i1 = firstBar(b, d.F, true);
        if (i1 === null) { drop.noBar += 1; continue; }
        const i0 = i1 - 1;
        if (i0 - last <= H) continue;
        // 판정 기간 H 기준으로 거른다(더 긴 보유는 보고용이라 끝이 없으면 그 보고에서만 빠짐)
        if (i0 < SETTINGS.rvolWindow || i0 + H >= b.length || !ev[i0]) { drop.noWindow += 1; continue; }
        if (ev[i0].addv20 === null || ev[i0].addv20 < LIQ) { drop.notLiquid += 1; continue; }
        last = i0;
        list.push({ t, i0, date: b[i0].date, F: d.F, n: d.n, usd: d.usd, cx: d.owners.some((o) => ROLE_CX.test(titleOf.get(o))), addv: ev[i0].addv20 });
      }
    }
    return list;
  }
  const groups = {
    S: events(byTicker.P, (n) => n >= N_MAIN),
    S3: events(byTicker.P, (n) => n >= 3),
    C1: events(byTicker.P, (n) => n === 1),
    C2: events(byTicker.S, (n) => n >= 3),
  };
  // C3: S3 중 day 0 앞 10거래일 안(포함)에 2.02 공시가 있는 사건 (문서 4장). S 기준으로도 같이 만든다.
  const afterEarn = (e) => {
    const b = bars.get(e.t), lo = b[Math.max(0, e.i0 - C3_BARS)].date;
    return (earn.get(e.t) ?? []).some((f) => f >= lo && f <= e.date);
  };
  groups.C3 = groups.S3.filter(afterEarn);
  groups.SE = groups.S.filter(afterEarn);
  return { allBars, skipped, bars, uni, txStat, drop, groups };
}
