// EDGAR 응답을 다루는 순수 함수 (네트워크 없음 — test/research/edgar.test.js 에서 시험)
// 형식 출처: https://www.sec.gov/search-filings/edgar-application-programming-interfaces
//  · company_tickers.json : {"0":{"cik_str":320193,"ticker":"AAPL","title":"Apple Inc."}, ...}
//  · submissions/CIK##########.json : { filings: { recent: <열 단위 표>, files: [{name, filingFrom, filingTo}] } }
//    과거 파일(CIK...-submissions-001.json)은 <열 단위 표>가 최상위에 있다.

// SEC 는 BRK.B 를 BRK-B 로 쓴다
export const normTicker = (t) => String(t).trim().toUpperCase().replace(/\./g, "-");

export const cikPad = (cik) => String(cik).padStart(10, "0");

/** company_tickers.json → Map(정규화 티커 → 10자리 CIK) */
export function tickerMap(json) {
  const map = new Map();
  for (const row of Object.values(json)) map.set(normTicker(row.ticker), cikPad(row.cik_str));
  return map;
}

/** 열 단위 표 → since 이후 8-K 원본 목록 (정정 8-K/A 는 뺀다 — 가설 문서 2-1) */
export function pick8K(table, since) {
  const out = [];
  const n = table?.form?.length ?? 0;
  for (let i = 0; i < n; i += 1) {
    if (table.form[i] !== "8-K") continue;
    if (table.filingDate[i] < since) continue;
    out.push({
      acc: table.accessionNumber[i],
      filed: table.filingDate[i],
      accepted: table.acceptanceDateTime[i], // 원문 그대로 저장. 시간대는 분석 전에 따로 확인한다(가설 문서 7-2)
      items: table.items[i] ? table.items[i].split(",").map((s) => s.trim()).filter(Boolean) : [],
    });
  }
  return out;
}

/** 더 받아야 할 과거 파일: 기간 끝이 since 이후인 것만 */
export const olderFilesNeeded = (files, since) => (files ?? []).filter((f) => f.filingTo >= since).map((f) => f.name);

/** 같은 공시가 recent 와 과거 파일에 겹칠 수 있어 접수번호로 합치고 날짜순 정렬 */
export function mergeFilings(lists) {
  const byAcc = new Map();
  for (const list of lists) for (const f of list) byAcc.set(f.acc, f);
  return [...byAcc.values()].sort((a, b) => (a.accepted < b.accepted ? -1 : a.accepted > b.accepted ? 1 : 0));
}
