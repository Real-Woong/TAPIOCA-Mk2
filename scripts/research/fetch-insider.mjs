#!/usr/bin/env node
// 연구용(B2, docs/HYPOTHESIS_B2_INSIDER.md): SEC «Insider Transactions Data Sets» 분기 표(ZIP)를 받아
// 이사·임원의 장내 매수(P)·매도(S)만 data/research/insider-tx.jsonl 로 정리합니다. 수익률은 계산하지 않습니다.
//
//   node scripts/research/fetch-insider.mjs [--from 2022q1] [--refresh 2026q1]
//
// · SEC 규정: .env.local 의 SEC_USER_AGENT(커밋 안 함), 요청 사이 0.5초. 샌드박스에선 NODE_USE_ENV_PROXY=1.
// · ZIP 은 data/research/insider-raw/ 에 두고, 이미 있으면 다시 받지 않습니다(--refresh 분기만 다시 받음).
// · 압축 풀기는 시스템 unzip 을 씁니다(macOS·Linux 기본).
// · 결과
//   insider-tx.jsonl     : 거래 한 줄씩 {acc,cik,symbol,filed,aff,owner,rel,title,sec,date,code,shares,price}
//   insider-filers.json  : {cik: 원 Form 4 공시 수} — «Form 4 종목군»(문서 2-5) 판정용
//   insider-fetch.txt    : 분기별 행 수 요약

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { owners, parseTsv, pickTx, quartersFromListing, submissions } from "./insider-lib.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (i % 2 === 0 ? [...a, [x.replace(/^--/, ""), arr[i + 1]]] : a), []));
const from = args.from ?? "2022q1";
const refresh = new Set((args.refresh ?? "").split(",").filter(Boolean));

try { process.loadEnvFile(".env.local"); } catch { /* 아래에서 안내 */ }
const UA = process.env.SEC_USER_AGENT?.trim();
if (!UA) { console.error("✖ SEC_USER_AGENT 가 없습니다(.env.local)."); process.exit(2); }

const SEC = "https://www.sec.gov";
const LIST = "https://www.sec.gov/data-research/sec-markets-data/insider-transactions-data-sets";
const outDir = path.resolve("data", "research");
const rawDir = path.join(outDir, "insider-raw");
fs.mkdirSync(rawDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  for (let attempt = 0; ; attempt += 1) {
    let res;
    try { res = await fetch(url, { headers: { "User-Agent": UA } }); } catch (e) {
      if (attempt >= 2) throw new Error(`연결 실패(${e.cause?.code ?? e.name}) ${url}`);
      await sleep(3000 * (attempt + 1)); continue;
    }
    if (res.status === 403 || res.status === 429) throw new Error(`차단 HTTP ${res.status} — 멈춥니다`);
    if (res.status >= 500 && attempt < 2) { await sleep(3000 * (attempt + 1)); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    return res;
  }
}

const quarters = quartersFromListing(await (await get(LIST)).text(), from);
if (!quarters.length) { console.error("✖ 목록 페이지에서 분기 파일을 찾지 못했습니다(페이지 형식이 바뀌었을 수 있음)."); process.exit(1); }
console.log(`분기 ${quarters.length}개: ${quarters[0].q} ~ ${quarters.at(-1).q}`);

for (const { q, path: href } of quarters) {
  const file = path.join(rawDir, `${q}_form345.zip`);
  if (fs.existsSync(file) && fs.statSync(file).size > 0 && !refresh.has(q)) continue;
  await sleep(500);
  const buf = Buffer.from(await (await get(`${SEC}${href}`)).arrayBuffer());
  fs.writeFileSync(file, buf);
  console.log(`  받음 ${q} (${(buf.length / 1e6).toFixed(1)}MB)`);
}

const unz = (file, name) => execFileSync("unzip", ["-p", file, name], { maxBuffer: 1 << 30 }).toString("utf8");
const txOut = fs.createWriteStream(path.join(outDir, "insider-tx.jsonl"));
const filers = {};
const summary = ["분기     원Form4   거래행(P·S, 이사·임원)   P   S"];
const seen = new Set(); // 같은 공시가 두 분기에 실리는 경우 대비
for (const { q } of quarters) {
  const file = path.join(rawDir, `${q}_form345.zip`);
  const subs = submissions(parseTsv(unz(file, "SUBMISSION.tsv")));
  for (const s of subs.values()) filers[s.cik] = (filers[s.cik] ?? 0) + 1;
  const own = owners(parseTsv(unz(file, "REPORTINGOWNER.tsv")));
  const tx = pickTx(parseTsv(unz(file, "NONDERIV_TRANS.tsv")), subs, own);
  let p = 0, s = 0, n = 0;
  const accs = new Set();
  for (const t of tx) {
    if (seen.has(t.acc)) continue; // 앞 분기에 이미 실린 공시
    accs.add(t.acc);
    txOut.write(`${JSON.stringify(t)}\n`);
    n += 1; if (t.code === "P") p += 1; else s += 1;
  }
  for (const a of accs) seen.add(a);
  summary.push(`${q}  ${String(subs.size).padStart(8)}   ${String(n).padStart(10)}           ${String(p).padStart(6)} ${String(s).padStart(6)}`);
  console.log(summary.at(-1));
}
await new Promise((r) => txOut.end(r));
fs.writeFileSync(path.join(outDir, "insider-filers.json"), JSON.stringify(filers));
summary.push(`Form 4 낸 발행사(CIK) ${Object.keys(filers).length}`);
fs.writeFileSync(path.join(outDir, "insider-fetch.txt"), summary.join("\n") + "\n");
console.log(summary.at(-1));
