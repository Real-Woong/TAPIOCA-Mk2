#!/usr/bin/env node
// 연구용: Yahoo 에서 종목별 «장기 일봉»(기본 5년)을 한 번에 받아 data/research/ 에 저장합니다.
// 운영 파이프라인(data/outbox, 서버 적재)과는 완전히 분리 — 어디에도 전송하지 않습니다.
//
//   node scripts/research/fetch-long.mjs [--range 5y] [--delay 1200] [--limit N] [--tickers A,B]
//
// · 이어받기: 이미 받은 종목은 건너뜁니다(bars-<range>.jsonl 에 한 줄씩 추가).
// · 차단(429/403/HTML)이면 즉시 멈춥니다(재시도하면 IP만 불리해짐).
// · 한 번에 받은 시계열이라 분할 조정 기준이 일관됩니다(운영 daily 의 «5봉만 소급 조정» 문제 없음).
// · 한계: 대상이 «현재 상장 종목»이라 생존편향이 있습니다(상폐 종목 없음).

import fs from "node:fs";
import path from "node:path";

import { COLLECTOR_USER_AGENT, BlockedError, NotFoundError, RetryableError, classifyResponse, cleanBars, httpGet, parseYahoo } from "../../src/collect/sources.js";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (i % 2 === 0 ? [...a, [x.replace(/^--/, ""), arr[i + 1]]] : a), []));
const range = args.range ?? "5y";
const delayMs = Number(args.delay ?? 1200);
const root = path.resolve("data");
const outDir = path.join(root, "research");
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `bars-${range}.jsonl`);
const failFile = path.join(outDir, `failures-${range}.jsonl`);

// 유니버스: 가장 최근 daily 배치의 universe.json (이미 받아 둔 목록 — 새로 조회하지 않음)
const batches = fs.readdirSync(path.join(root, "outbox")).filter((d) => /^\d{4}-\d{2}-\d{2}-daily$/.test(d)).sort();
const universe = JSON.parse(fs.readFileSync(path.join(root, "outbox", batches.at(-1), "universe.json"), "utf8"));
let symbols = args.tickers ? args.tickers.split(",").map((s) => s.trim().toUpperCase()) : universe.symbols.map((s) => s.symbol);
if (args.limit) symbols = symbols.slice(0, Number(args.limit));

const done = new Set();
if (fs.existsSync(outFile)) for (const line of fs.readFileSync(outFile, "utf8").split("\n")) if (line.trim()) done.add(JSON.parse(line).ticker);
for (const f of [failFile]) if (fs.existsSync(f)) for (const line of fs.readFileSync(f, "utf8").split("\n")) if (line.trim()) done.add(JSON.parse(line).ticker);

const todo = symbols.filter((s) => !done.has(s));
console.log(`■ 장기 수집 ${range} — 대상 ${symbols.length} · 이미 처리 ${done.size} · 남음 ${todo.length} · 간격 ${delayMs}ms`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const url = (t) => `https://query1.finance.yahoo.com/v8/finance/chart/${t.replace(/\./g, "-")}?range=${range}&interval=1d`;
let ok = 0, fail = 0;

for (const [n, ticker] of todo.entries()) {
  let result = null;
  for (let attempt = 0; attempt < 3 && !result; attempt += 1) {
    try {
      const res = await httpGet(url(ticker));
      classifyResponse(res);
      const { bars } = parseYahoo(res.body);
      const { bars: clean, dropped } = cleanBars(bars);
      // 버린 봉이 있는데 남은 봉이 너무 적으면 Yahoo 일시 오류 의심(예: ROKU 가 7봉 중 5봉이 null 로 옴) — 표시만 해 둔다
      result = { ticker, fetchedAt: new Date().toISOString(), range, dropped, suspect: dropped > 0 && clean.length < 100, bars: clean };
    } catch (error) {
      if (error instanceof BlockedError) {
        console.log(`✖ 차단 감지(${error.message}) — ${ticker} 에서 중단. 나중에 같은 명령으로 이어받으세요.`);
        process.exit(3);
      }
      if (error instanceof NotFoundError) { result = { ticker, notFound: error.message }; break; }
      if (!(error instanceof RetryableError)) throw error;
      await sleep(3000 * (attempt + 1));
    }
  }
  if (result?.bars) { fs.appendFileSync(outFile, JSON.stringify(result) + "\n"); ok += 1; }
  else { fs.appendFileSync(failFile, JSON.stringify({ ticker, reason: result?.notFound ?? "retry exhausted" }) + "\n"); fail += 1; }
  if ((n + 1) % 100 === 0) console.log(`  ${n + 1}/${todo.length} · 성공 ${ok} · 실패 ${fail}`);
  await sleep(delayMs);
}
console.log(`■ 끝 — 성공 ${ok} · 실패 ${fail} · ${outFile}`);
void COLLECTOR_USER_AGENT;
