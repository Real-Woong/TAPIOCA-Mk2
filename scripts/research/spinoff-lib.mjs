// S1(docs/HYPOTHESIS_S1_SPINOFF.md) — EDGAR 분기 색인에서 분사 후보(Form 10-12B)를 고르는 순수 함수.

/** form.idx 한 줄 → {form, company, cik, filed} (머리글·빈 줄은 null). 열 너비가 아니라 오른쪽 끝의 CIK·날짜·파일 경로로 자른다 */
export function parseFormIdxLine(line) {
  const m = /^(\S+)\s+(.*?)\s+(\d+)\s+(\d{4}-\d{2}-\d{2})\s+(edgar\/\S+)\s*$/.exec(line);
  return m ? { form: m[1], company: m[2], cik: m[3].padStart(10, "0"), filed: m[4] } : null;
}

/** 색인 텍스트 → 양식이 정확히 10-12B 인 제출만(10-12B/A·10-12G 제외) */
export function pick1012B(text) {
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("10-12B")) continue;
    const r = parseFormIdxLine(line);
    if (r && r.form === "10-12B") out.push(r);
  }
  return out;
}

/** CIK 마다 가장 이른 제출 하나 */
export function firstPerCik(list) {
  const m = new Map();
  for (const r of list) {
    const cur = m.get(r.cik);
    if (!cur || r.filed < cur.filed) m.set(r.cik, r);
  }
  return [...m.values()].sort((a, b) => (a.filed < b.filed ? -1 : 1));
}

/** company_tickers_exchange.json 의 data 행 [cik, name, ticker, exchange] → Map(cik10 → [{ticker, exchange}]) */
export function tickersByCik(rows) {
  const m = new Map();
  for (const [cik, , ticker, exchange] of rows) {
    const k = String(cik).padStart(10, "0");
    if (!m.has(k)) m.set(k, []);
    m.get(k).push({ ticker: String(ticker).toUpperCase(), exchange: exchange ?? null });
  }
  return m;
}

/** "2020q3" 부터 now 가 속한 분기까지 [{year, q, name}] */
export function quarterRange(from, now = new Date()) {
  const out = [];
  let year = Number(from.slice(0, 4)), q = Number(from.slice(5));
  const endY = now.getUTCFullYear(), endQ = Math.floor(now.getUTCMonth() / 3) + 1;
  while (year < endY || (year === endY && q <= endQ)) {
    out.push({ year, q, name: `${year}q${q}` });
    q += 1; if (q > 4) { q = 1; year += 1; }
  }
  return out;
}
