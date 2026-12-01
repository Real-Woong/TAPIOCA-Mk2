#!/usr/bin/env node
// 연구용(B1, docs/HYPOTHESIS_B1_EARNINGS.md): SEC EDGAR 에서 종목별 8-K 목록(접수 시각·items)을 받아
// data/research/edgar-8k.jsonl 에 저장합니다. 운영 파이프라인과 무관 — 어디에도 전송하지 않습니다.
//
//   node scripts/research/fetch-edgar.mjs [--since 2021-11-01] [--delay 150] [--limit N] [--tickers A,B]
//
// · 대상: data/research/bars-5y.jsonl 에 있는 종목(백테스트와 같은 집합).
// · SEC 규정: 연락처가 들어간 User-Agent 필수 → .env.local 의 SEC_USER_AGENT (커밋 안 함). 초당 10회 이하.
// · 이어받기: 이미 받은 종목과 실패로 기록된 종목은 건너뜁니다. 실패한 종목을 다시 받으려면 edgar-failures.jsonl 을 지우세요.
// · 차단(403/429)이면 즉시 멈춥니다. 5xx·연결 오류는 3번까지 다시 시도합니다.
// · 저장 형식(종목당 한 줄): {ticker, cik, fetchedAt, since, filings:[{acc, filed, accepted, items[]}]}
//   accepted 는 EDGAR 원문 그대로입니다. 시간대(ET/UTC)는 분석 전에 확인합니다.

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

import { cikPad, mergeFilings, normTicker, olderFilesNeeded, pick8K, tickerMap } from "./edgar-lib.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (i % 2 === 0 ? [...a, [x.replace(/^--/, ""), arr[i + 1]]] : a), []));
const since = args.since ?? "2021-11-01";
const delayMs = Math.max(110, Number(args.delay ?? 150)); // 110ms 미만이면 초당 10회를 넘을 수 있음

try { process.loadEnvFile(".env.local"); } catch { /* 없으면 아래에서 안내 */ }
const UA = process.env.SEC_USER_AGENT?.trim();
if (!UA) {
  console.error("✖ SEC_USER_AGENT 가 없습니다. .env.local 에 예: SEC_USER_AGENT=\"이름 연락처이메일\" 을 넣으세요(SEC 규정).");
  process.exit(2);
}

const outDir = path.resolve("data", "research");
const barsFile = path.join(outDir, "bars-5y.jsonl");
const outFile = path.join(outDir, "edgar-8k.jsonl");
const failFile = path.join(outDir, "edgar-failures.jsonl");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Blocked extends Error {}

async function getJson(url) {
  for (let attempt = 0; ; attempt += 1) {
    let res;
    try {
      res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
    } catch (error) {
      if (attempt >= 2) throw new Error(`연결 실패(${error.cause?.code ?? error.name})`);
      await sleep(3000 * (attempt + 1));
      continue;
    }
    if (res.status === 403 || res.status === 429) throw new Blocked(`HTTP ${res.status}`);
    if (res.status === 404) return null;
    if (res.status >= 500 && attempt < 2) { await sleep(3000 * (attempt + 1)); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
}

// 대상 종목: bars-5y.jsonl 각 줄 앞부분의 ticker 만 읽는다(파일이 커서 전체 JSON 파싱을 피함)
async function barTickers() {
  const out = [];
  const rl = readline.createInterface({ input: fs.createReadStream(barsFile) });
  for await (const line of rl) {
    const m = /^\{"ticker":"([^"]+)"/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

let symbols = args.tickers ? args.tickers.split(",").map((s) => s.trim().toUpperCase()) : await barTickers();
if (args.limit) symbols = symbols.slice(0, Number(args.limit));

const done = new Set();
for (const f of [outFile, failFile]) {
  if (!fs.existsSync(f)) continue;
  for (const line of fs.readFileSync(f, "utf8").split("\n")) if (line.trim()) done.add(JSON.parse(line).ticker);
}
const todo = symbols.filter((s) => !done.has(s));
console.log(`■ EDGAR 8-K 수집 — 대상 ${symbols.length} · 이미 처리 ${done.size} · 남음 ${todo.length} · since ${since} · 간격 ${delayMs}ms`);

try {
  const map = tickerMap(await getJson("https://www.sec.gov/files/company_tickers.json"));
  await sleep(delayMs);
  let ok = 0, noCik = 0, fail = 0, n202 = 0;
  for (const [n, ticker] of todo.entries()) {
    const cik = map.get(normTicker(ticker));
    if (!cik) {
      fs.appendFileSync(failFile, JSON.stringify({ ticker, reason: "CIK 없음(현재 SEC 티커 목록에 없음)" }) + "\n");
      noCik += 1;
      continue;
    }
    try {
      const sub = await getJson(`https://data.sec.gov/submissions/CIK${cikPad(cik)}.json`);
      await sleep(delayMs);
      if (!sub) throw new Error("submissions 404");
      const lists = [pick8K(sub.filings?.recent, since)];
      for (const name of olderFilesNeeded(sub.filings?.files, since)) {
        const older = await getJson(`https://data.sec.gov/submissions/${name}`);
        await sleep(delayMs);
        if (older) lists.push(pick8K(older, since));
      }
      const filings = mergeFilings(lists);
      n202 += filings.filter((f) => f.items.includes("2.02")).length;
      fs.appendFileSync(outFile, JSON.stringify({ ticker, cik, fetchedAt: new Date().toISOString(), since, filings }) + "\n");
      ok += 1;
    } catch (error) {
      if (error instanceof Blocked) throw error;
      fs.appendFileSync(failFile, JSON.stringify({ ticker, cik, reason: error.message }) + "\n");
      fail += 1;
    }
    if ((n + 1) % 100 === 0) console.log(`  ${n + 1}/${todo.length} · 성공 ${ok} · CIK 없음 ${noCik} · 실패 ${fail} · 2.02 누계 ${n202}`);
  }
  console.log(`■ 끝 — 성공 ${ok} · CIK 없음 ${noCik} · 실패 ${fail} · 2.02 공시 ${n202}건 · ${outFile}`);
} catch (error) {
  if (error instanceof Blocked) {
    console.log(`✖ 차단 감지(${error.message}) — 중단. User-Agent 를 확인하고, 잠시 뒤 같은 명령으로 이어받으세요.`);
    process.exit(3);
  }
  throw error;
}
