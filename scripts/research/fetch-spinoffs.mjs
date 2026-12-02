#!/usr/bin/env node
// 연구용(S1, docs/HYPOTHESIS_S1_SPINOFF.md §3-1·§8 2단계): EDGAR 분기 색인에서 분사 후보(Form 10-12B 최초 제출)를 모아
// data/research/spinoff-candidates.jsonl 로 저장하고 티커·거래소를 붙입니다. 수익률은 계산하지 않습니다.
//
//   node scripts/research/fetch-spinoffs.mjs [--from 2020q3]
//
// · SEC 규정: .env.local 의 SEC_USER_AGENT(커밋 안 함), 요청 사이 0.5초. 샌드박스에선 NODE_USE_ENV_PROXY=1.
// · 색인 파일은 data/research/spinoff-raw/ 에 두고, 이미 있으면 다시 받지 않습니다(현재 분기만 매번 새로 받음).
// · 후보 범위: 10-12B 는 상장 3~12개월 전에 제출되므로, 2021-12 이후 상장(문서 §5 범위 (가))을 잡으려면 2020q3 부터 본다.
// · 결과 줄: {cik, name, filed, tickers:[{ticker, exchange}]}  (티커 없음 = 현재 상장 목록에 없음 = 폐지·미상장 추정)
// · 요약: data/research/spinoff-list.txt

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { firstPerCik, pick1012B, quarterRange, tickersByCik } from "./spinoff-lib.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (i % 2 === 0 ? [...a, [x.replace(/^--/, ""), arr[i + 1]]] : a), []));
const from = args.from ?? "2020q3";

try { process.loadEnvFile(".env.local"); } catch { /* 아래에서 안내 */ }
const UA = process.env.SEC_USER_AGENT?.trim();
if (!UA) { console.error("✖ SEC_USER_AGENT 가 없습니다(.env.local)."); process.exit(2); }

const outDir = path.resolve("data", "research");
const rawDir = path.join(outDir, "spinoff-raw");
fs.mkdirSync(rawDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, binary = false) {
  for (let attempt = 0; ; attempt += 1) {
    let res;
    try { res = await fetch(url, { headers: { "User-Agent": UA } }); } catch (e) {
      if (attempt >= 2) throw new Error(`연결 실패(${e.cause?.code ?? e.name}) ${url}`);
      await sleep(3000 * (attempt + 1)); continue;
    }
    if (res.status === 403 || res.status === 429) throw new Error(`차단 HTTP ${res.status} — 멈춥니다`);
    if (res.status === 404) return null;
    if (res.status >= 500 && attempt < 2) { await sleep(3000 * (attempt + 1)); continue; }
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    return binary ? Buffer.from(await res.arrayBuffer()) : res.json();
  }
}

const quarters = quarterRange(from);
const current = quarters.at(-1).name;
const filings = [];
const perQuarter = [];
for (const { year, q, name } of quarters) {
  const file = path.join(rawDir, `form-${name}.gz`);
  if (!fs.existsSync(file) || fs.statSync(file).size === 0 || name === current) {
    await sleep(500);
    const buf = await get(`https://www.sec.gov/Archives/edgar/full-index/${year}/QTR${q}/form.gz`, true);
    if (!buf) { console.log(`  ${name}: 색인 없음(404) — 건너뜀`); continue; }
    fs.writeFileSync(file, buf);
  }
  const found = pick1012B(zlib.gunzipSync(fs.readFileSync(file)).toString("utf8"));
  filings.push(...found);
  perQuarter.push(`${name}  10-12B ${found.length}`);
  console.log(perQuarter.at(-1));
}

const firsts = firstPerCik(filings);
await sleep(500);
const tk = await get("https://www.sec.gov/files/company_tickers_exchange.json");
const map = tickersByCik(tk.data);
const rows = firsts.map((r) => ({ cik: r.cik, name: r.company, filed: r.filed, tickers: map.get(r.cik) ?? [] }));
fs.writeFileSync(path.join(outDir, "spinoff-candidates.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");

// ── 요약 (수익률 없음) ──
const out = [`분기 ${quarters[0].name} ~ ${quarters.at(-1).name} · 10-12B 최초 제출 CIK ${rows.length}`, ...perQuarter, ""];
const withT = rows.filter((r) => r.tickers.length);
out.push(`현재 티커 있음 ${withT.length} (${((withT.length / rows.length) * 100).toFixed(0)}%) · 없음(폐지·미상장 추정) ${rows.length - withT.length}`);
const ex = {};
for (const r of withT) { const e = r.tickers[0].exchange ?? "없음"; ex[e] = (ex[e] ?? 0) + 1; }
out.push(`거래소(티커 있는 후보): ${Object.entries(ex).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
const byYear = {};
for (const r of rows) { const y = r.filed.slice(0, 4); byYear[y] ??= [0, 0]; byYear[y][0] += 1; if (r.tickers.length) byYear[y][1] += 1; }
out.push(`제출 연도별(전체 / 티커 있음): ${Object.entries(byYear).map(([y, [a, b]]) => `${y} ${a}/${b}`).join(" · ")}`);
fs.writeFileSync(path.join(outDir, "spinoff-list.txt"), out.join("\n") + "\n");
console.log("\n" + out.slice(out.indexOf("") + 1).join("\n"));
