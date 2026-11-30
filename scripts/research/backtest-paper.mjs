#!/usr/bin/env node
// 연구용: paper-v4 모의매매 규칙을 «그대로» 5년 일봉에 재생합니다. 운영 파이프라인과 무관(읽기 전용).
//
//   node scripts/research/backtest-paper.mjs [--range 5y] [--out data/research/backtest-paper-5y.txt]
//
// 무엇을 재사용하나 (복사하지 않고 import — 운영과 같은 코드가 돈다):
//   · 후보·돌파: src/candidates/replay.js (ver2-v1 상태 기계)
//   · 진입·손절·청산: src/paper/rules.js (initialStopOf, positionSize, isGapSkipped, fillPrice, onOpen, onSession)
//   · 설정: src/paper/settings.js (PAPER_SETTINGS, paper-v4)
//
// 운영 엔진(engine.js)과 다른 점 — 전부 기록해 둔다:
//   1) 달러 장부. 5년치 원/달러 환율이 없어 환율 효과는 빠진다. 환전비용(10bp)은 수수료처럼 한쪽마다 붙인다.
//   2) 수수료는 가정값 10bp 고정(토스 요율표 이력 없음). 한쪽 비용 = 환전 10 + 수수료 10 = 20bp, 슬리피지 10bp 별도 → 왕복 약 60bp.
//   3) «금액주문 불가(NOT_ELIGIBLE)» 기록이 없으므로 전 종목 소수점 주문 가능으로 가정(낙관).
//   4) 소급 규칙(IGNORED_RETRO)은 없음 — 과거 재생이라 모든 신호가 «제때» 나왔다고 본다.
//   5) 생존편향: 현재 상장 종목만(낙관 방향). 점프(미조정 분할 의심) 종목 제외는 backtest.mjs 와 같은 기준.
//
// 두 가지를 본다:
//   A. 거래 단위(포지션 한도 없음): 모든 돌파를 독립적으로 매매 — 규칙 자체의 기대값(R, 비용 후 수익, 시장 초과)
//   B. 계좌 단위(최대 5종목, 위험 0.5%, 비중 10%, RVOL 우선): 실제로 돌렸다면의 자산 곡선 vs 유동 종목 동일가중

import fs from "node:fs";

import { replayTicker } from "../../src/candidates/replay.js";
import { atrSeries } from "../../src/compute/indicators.js";
import { PAPER_SETTINGS as S, PAPER_VERSION } from "../../src/paper/settings.js";
import { fillPrice, initialStopOf, isGapSkipped, onOpen, onSession, positionSize } from "../../src/paper/rules.js";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (i % 2 === 0 ? [...a, [x.replace(/^--/, ""), arr[i + 1]]] : a), []));
const range = args.range ?? "5y";
const outFile = args.out ?? `data/research/backtest-paper-${range}.txt`;
const SIDE_FEE = (S.fxCostBps + S.commissionBps) / 10_000; // 한쪽 비용(슬리피지 제외)
const LIQ = 1e7;

const lines = [];
const log = (s = "") => { lines.push(s); console.log(s); };

// ── 데이터 읽기 (backtest.mjs 와 같은 제외 기준) ──
const bars = new Map();
let skippedSuspect = 0, skippedShort = 0, skippedJump = 0;
const avgV = (a, from, to) => { let s = 0; for (let k = from; k < to; k += 1) s += a[k].v; return s / (to - from); };
for (const line of fs.readFileSync(`data/research/bars-${range}.jsonl`, "utf8").split("\n")) {
  if (!line.trim()) continue;
  const r = JSON.parse(line);
  if (r.suspect) { skippedSuspect += 1; continue; }
  if (r.bars.length < 250) { skippedShort += 1; continue; }
  let jump = false;
  for (let i = 5; i < r.bars.length - 5; i += 1) {
    const x = r.bars[i].c / r.bars[i - 1].c;
    if (x >= 0.4 && x <= 2.5) continue;
    const vr = avgV(r.bars, i, i + 5) / Math.max(1, avgV(r.bars, i - 5, i));
    if (x * vr > 0.5 && x * vr < 2) { jump = true; break; }
  }
  if (jump) { skippedJump += 1; continue; }
  bars.set(r.ticker, r.bars);
}
log(`# paper 규칙 5년 백테스트 (${PAPER_VERSION}, 전략 ver2-v1) — 실행 ${new Date().toISOString().slice(0, 10)}`);
log(`종목 ${bars.size} (제외: 의심 ${skippedSuspect} · 봉부족 ${skippedShort} · 점프 ${skippedJump}) — 생존편향 있음`);
log(`비용: 슬리피지 ${S.slippageBps}bp + 환전 ${S.fxCostBps}bp + 수수료 ${S.commissionBps}bp (한쪽) → 왕복 약 ${2 * (S.slippageBps + S.fxCostBps + S.commissionBps)}bp · 환율 효과 제외(달러 장부)`);

// ── 종목별 준비: 날짜 색인, ATR, 신호 ──
const T = new Map(); // ticker → { bars, index, atr }
const signals = []; // 돌파 신호
for (const [t, b] of bars) {
  const ser = { bars: b, index: new Map(b.map((x, i) => [x.date, i])), atr: atrSeries(b) };
  T.set(t, ser);
  for (const r of replayTicker(t, b)) {
    const bo = r.events.find((e) => e.type === "BREAKOUT");
    if (!bo) continue;
    signals.push({
      t, signalDate: bo.date, signalClose: bo.close, atrRef: bo.atrPrev ?? null,
      surgeIndex: r.surgeIndex, boxTop: r.candidate.boxTop, rvol: r.events[0].rvol ?? null, surgeDate: r.events[0].date,
    });
  }
}
const allDates = [...new Set([...bars.values()].flatMap((b) => b.map((x) => x.date)))].sort();
const firstEvalDate = allDates[60] ?? allDates[0];
log(`기간 ${firstEvalDate} ~ ${allDates.at(-1)} · 돌파 신호 ${signals.length}건`);

// ── 기준선: 그날 유동 종목(ADDV20 ≥ $10M) 동일가중 일간 수익률 ──
const benchSum = new Map();
for (const { bars: b } of T.values()) {
  let dv = 0;
  for (let i = 0; i < b.length; i += 1) {
    dv += b[i].c * b[i].v;
    if (i >= 20) dv -= b[i - 20].c * b[i - 20].v;
    if (i < 21) continue;
    const addvPrev = (dv - b[i].c * b[i].v + b[i - 20].c * b[i - 20].v) / 20; // 어제까지 20일
    if (addvPrev < LIQ) continue;
    const ret = b[i].c / b[i - 1].c - 1;
    if (!Number.isFinite(ret) || Math.abs(ret) > 0.8) continue;
    const r = benchSum.get(b[i].date) ?? [0, 0];
    r[0] += ret; r[1] += 1;
    benchSum.set(b[i].date, r);
  }
}
const bench = new Map([...benchSum].map(([d, [s, n]]) => [d, s / n]));
const benchGrowth = (fromDate, toDate) => { // fromDate 종가 → toDate 종가
  let g = 1;
  for (const d of allDates) if (d > fromDate && d <= toDate) g *= 1 + (bench.get(d) ?? 0);
  return g - 1;
};

// ═══ A. 거래 단위 (포지션 한도 없음) ═══
// 운영 엔진과 같은 순서: 신호 다음 봉 시가에 체결(갭 0.5ATR 초과면 건너뜀) → 매일 마감 onSession → 다음 날 시가 onOpen 청산
function simulateTrade(sig) {
  const ser = T.get(sig.t);
  const si = ser.index.get(sig.signalDate);
  const ei = si + 1;
  if (ei >= ser.bars.length) return { skip: "NO_BAR_NEXT_DAY" };
  const entryBar = ser.bars[ei];
  if (isGapSkipped({ open: entryBar.o, signalClose: sig.signalClose, atrRef: sig.atrRef, s: S })) return { skip: "GAP" };
  const stop = initialStopOf(ser.bars, sig.surgeIndex, sig.atrRef, S);
  const entry = fillPrice(entryBar.o, "BUY", S);
  if (stop === null || stop >= entry) return { skip: "BAD_STOP" };

  let pos = { entryPrice: entry, initialStop: stop, stop, r: entry - stop, boxTop: sig.boxTop, highestClose: null, barsHeld: 0, reached1R: false, pendingExit: null };
  for (let j = ei; j < ser.bars.length; j += 1) {
    const bar = ser.bars[j];
    if (j > ei) {
      const ex = onOpen(pos, bar);
      if (ex) {
        const price = fillPrice(ex.price, "SELL", S);
        const gross = price / entry - 1; // 슬리피지 포함, 환전·수수료 제외
        const net = (price * (1 - SIDE_FEE)) / (entry * (1 + SIDE_FEE)) - 1;
        return {
          ...sig, entryDate: entryBar.date, exitDate: bar.date, reason: ex.reason, entry, exit: price, stop, held: j - ei,
          gross, net, R: (price - entry) / (entry - stop), riskPct: (entry - stop) / entry,
          bench: benchGrowth(ser.bars[ei - 1].date, ser.bars[j - 1].date), // 진입 전날 종가→청산 전날 종가 (근사)
        };
      }
    }
    pos = onSession(pos, bar, ser.atr[j] ?? null, S).position;
  }
  return { skip: "OPEN_AT_END" };
}

const trades = [];
const skips = {};
for (const sig of signals) {
  const r = simulateTrade(sig);
  if (r.skip) skips[r.skip] = (skips[r.skip] ?? 0) + 1;
  else trades.push(r);
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const pct = (x, d = 2) => `${(x * 100).toFixed(d)}%`;
const tstat = (a) => mean(a) / (sd(a) / Math.sqrt(a.length));

function tradeBlock(name, list) {
  if (list.length < 3) { log(`  ${name}: n=${list.length} 표본부족`); return; }
  const net = list.map((x) => x.net), R = list.map((x) => x.R), ex = list.map((x) => x.net - x.bench);
  const wins = net.filter((x) => x > 0);
  const losses = net.filter((x) => x <= 0);
  const pf = wins.reduce((a, b) => a + b, 0) / Math.abs(losses.reduce((a, b) => a + b, 0) || 1e-9);
  log(`  ${name}: n=${list.length} · 비용후 평균 ${pct(mean(net))} (t=${tstat(net).toFixed(2)}) · 중앙 ${pct(median(net))} · 승률 ${pct(wins.length / net.length, 0)} · PF ${pf.toFixed(2)}`);
  log(`  ${" ".repeat(name.length)}  평균 R ${mean(R).toFixed(2)} (t=${tstat(R).toFixed(2)}) · 시장초과 ${pct(mean(ex))} (t=${tstat(ex).toFixed(2)}) · 평균 보유 ${mean(list.map((x) => x.held)).toFixed(1)}일 · 비용전 평균 ${pct(mean(list.map((x) => x.gross)))}`);
}

log("\n══ A. 거래 단위 — 모든 돌파를 paper-v4 규칙으로 독립 매매 (포지션 한도 없음) ══");
log(`건너뜀: ${JSON.stringify(skips)}`);
tradeBlock("전체", trades);
const mid = allDates[(allDates.indexOf(firstEvalDate) + allDates.length) >> 1];
tradeBlock(`전반(~${mid})`, trades.filter((x) => x.signalDate <= mid));
tradeBlock(`후반(${mid}~)`, trades.filter((x) => x.signalDate > mid));
for (const y of [...new Set(trades.map((x) => x.signalDate.slice(0, 4)))].sort()) tradeBlock(y, trades.filter((x) => x.signalDate.startsWith(y)));

log("\n청산 이유별:");
const byReason = new Map();
for (const x of trades) byReason.set(x.reason, [...(byReason.get(x.reason) ?? []), x]);
for (const [reason, list] of [...byReason].sort((a, b) => b[1].length - a[1].length)) {
  log(`  ${reason.padEnd(11)} ${String(list.length).padStart(3)}건 (${pct(list.length / trades.length, 0)}) · 평균 ${pct(mean(list.map((x) => x.net)))} · 평균 R ${mean(list.map((x) => x.R)).toFixed(2)} · 평균 보유 ${mean(list.map((x) => x.held)).toFixed(1)}일`);
}
log(`\n손절 폭(진입가 대비 1R): 중앙 ${pct(median(trades.map((x) => x.riskPct)))} · 왕복 비용(약 ${2 * (S.slippageBps + S.fxCostBps + S.commissionBps)}bp)은 1R 의 중앙 ${(median(trades.map((x) => (2 * (S.slippageBps + S.fxCostBps + S.commissionBps)) / 10_000 / x.riskPct)) * 100).toFixed(0)}%`);

const rSorted = [...trades].sort((a, b) => b.net - a.net);
log("\n최고 5건: " + rSorted.slice(0, 5).map((x) => `${x.t} ${x.entryDate} ${pct(x.net, 1)} (${x.reason})`).join(" · "));
log("최악 5건: " + rSorted.slice(-5).map((x) => `${x.t} ${x.entryDate} ${pct(x.net, 1)} (${x.reason})`).join(" · "));
const dropTop = rSorted.slice(5);
if (dropTop.length >= 3) log(`최고 5건을 빼면: 평균 ${pct(mean(dropTop.map((x) => x.net)))} (n=${dropTop.length}) — 결과가 소수 대박에 기대는지 확인`);

// ═══ B. 계좌 단위 (최대 5종목, 위험 0.5%, 비중 10%) ═══
// 날짜마다: 시가에 예약 청산 → 어제까지 신호의 대기 주문 체결(신호일, RVOL 내림차순, 종목 순) → 마감 갱신 → 평가
const startUsd = S.startEquityKrw / 1350; // 환율 근사. 소수점 주문이라 규모는 결과에 영향이 거의 없다
let cash = startUsd;
const open = []; // { t, qty, pos, last }
const closed = [];
const pending = [...signals].sort((a, b) => a.signalDate.localeCompare(b.signalDate) || (b.rvol ?? 0) - (a.rvol ?? 0) || a.t.localeCompare(b.t));
let pi = 0;
const queue = [];
const curve = [];
const portSkips = {};
for (const date of allDates) {
  if (date < firstEvalDate) continue;
  // ① 예약 청산
  for (let k = open.length - 1; k >= 0; k -= 1) {
    const p = open[k];
    const ser = T.get(p.t);
    const i = ser.index.get(date);
    if (i === undefined) continue;
    const ex = onOpen(p.pos, ser.bars[i]);
    if (!ex) continue;
    const price = fillPrice(ex.price, "SELL", S);
    cash += p.qty * price * (1 - SIDE_FEE);
    closed.push({ t: p.t, reason: ex.reason, pnl: p.qty * price * (1 - SIDE_FEE) - p.cost, R: (price - p.pos.entryPrice) / p.pos.r, exitDate: date });
    open.splice(k, 1);
  }
  // ② 어제까지의 신호 → 오늘 시가 체결
  while (pi < pending.length && pending[pi].signalDate < date) queue.push(pending[pi++]);
  for (const sig of queue.splice(0)) {
    const ser = T.get(sig.t);
    const i = ser.index.get(date);
    const skip = (why) => { portSkips[why] = (portSkips[why] ?? 0) + 1; };
    if (i === undefined || i !== ser.index.get(sig.signalDate) + 1) { skip("NO_BAR_NEXT_DAY"); continue; }
    const bar = ser.bars[i];
    if (isGapSkipped({ open: bar.o, signalClose: sig.signalClose, atrRef: sig.atrRef, s: S })) { skip("GAP"); continue; }
    if (open.length >= S.maxPositions) { skip("MAX_POSITIONS"); continue; }
    const stop = initialStopOf(ser.bars, sig.surgeIndex, sig.atrRef, S);
    const entry = fillPrice(bar.o, "BUY", S);
    if (stop === null || stop >= entry) { skip("BAD_STOP"); continue; }
    const equity = cash + open.reduce((s, p) => s + p.qty * p.last, 0);
    let qty = positionSize({ equity, entry, stop, s: S });
    qty = Math.min(qty, Math.floor((cash / (entry * (1 + SIDE_FEE))) * 1e4) / 1e4);
    if (qty * entry < S.minOrderUsd) { skip("SIZE_ZERO"); continue; }
    const cost = qty * entry * (1 + SIDE_FEE);
    cash -= cost;
    open.push({ t: sig.t, qty, cost, last: entry, pos: { entryPrice: entry, initialStop: stop, stop, r: entry - stop, boxTop: sig.boxTop, highestClose: null, barsHeld: 0, reached1R: false, pendingExit: null } });
  }
  // ③ 마감 갱신
  for (const p of open) {
    const ser = T.get(p.t);
    const i = ser.index.get(date);
    if (i === undefined) continue;
    p.pos = onSession(p.pos, ser.bars[i], ser.atr[i] ?? null, S).position;
    p.last = ser.bars[i].c;
  }
  const equity = cash + open.reduce((s, p) => s + p.qty * p.last, 0);
  curve.push({ date, equity, n: open.length });
}

const years = (Date.parse(curve.at(-1).date) - Date.parse(curve[0].date)) / (365.25 * 86_400_000);
const final = curve.at(-1).equity / startUsd;
let peak = 0, mdd = 0;
for (const c of curve) { peak = Math.max(peak, c.equity); mdd = Math.min(mdd, c.equity / peak - 1); }
let bg = 1, bpeak = 1, bmdd = 0;
for (const c of curve) { bg *= 1 + (bench.get(c.date) ?? 0); bpeak = Math.max(bpeak, bg); bmdd = Math.min(bmdd, bg / bpeak - 1); }
const exposure = mean(curve.map((c) => c.n > 0 ? 1 : 0));
const avgPos = mean(curve.map((c) => c.n));

log("\n══ B. 계좌 단위 — 최대 5종목 · 위험 0.5% · 비중 상한 10% · RVOL 우선 ══");
log(`기간 ${curve[0].date} ~ ${curve.at(-1).date} (${years.toFixed(2)}년) · 체결 ${closed.length}건 (보유 중 ${open.length}) · 건너뜀 ${JSON.stringify(portSkips)}`);
log(`최종 ${pct(final - 1)} · 연환산 ${pct(final ** (1 / years) - 1)} · 최대 낙폭 ${pct(mdd)}`);
log(`시장에 들어가 있던 날 ${pct(exposure, 0)} · 평균 보유 종목 ${avgPos.toFixed(2)}개`);
log(`비교: 유동 종목 동일가중(ADDV≥$10M, 생존편향 동일) ${pct(bg - 1)} · 연환산 ${pct(bg ** (1 / years) - 1)} · 최대 낙폭 ${pct(bmdd)}`);
if (closed.length) log(`계좌 거래 평균 R ${mean(closed.map((x) => x.R)).toFixed(2)} · 승률 ${pct(closed.filter((x) => x.pnl > 0).length / closed.length, 0)}`);
log("연도별 계좌 수익:");
for (const y of [...new Set(curve.map((c) => c.date.slice(0, 4)))]) {
  const ys = curve.filter((c) => c.date.startsWith(y));
  const prev = curve[curve.indexOf(ys[0]) - 1]?.equity ?? startUsd;
  log(`  ${y}  ${pct(ys.at(-1).equity / prev - 1).padStart(7)} · 거래 ${closed.filter((x) => x.exitDate.startsWith(y)).length}건`);
}

fs.writeFileSync(outFile, lines.join("\n") + "\n");
console.log(`\n→ ${outFile}`);
