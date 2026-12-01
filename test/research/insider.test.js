import test from "node:test";
import assert from "node:assert/strict";

import { clusterDays, isInsider, owners, parse10b5, parseSecDate, parseTsv, pickTx, qualify, quartersFromListing, submissions } from "../../scripts/research/insider-lib.mjs";

const tsv = (head, rows) => [head.join("\t"), ...rows.map((r) => r.join("\t"))].join("\n") + "\n";

const SUB = parseTsv(tsv(
  ["ACCESSION_NUMBER", "FILING_DATE", "DOCUMENT_TYPE", "ISSUERCIK", "ISSUERTRADINGSYMBOL", "AFF10B5ONE"],
  [
    ["a1", "31-JAN-2024", "4", "320193", "AAPL", "0"],
    ["a2", "01-FEB-2024", "4/A", "320193", "AAPL", "0"],
    ["a3", "02-FEB-2024", "4", "320193", "AAPL", "true"],
    ["a4", "03-FEB-2024", "4", "320193", "AAPL", ""],
  ],
));
const OWN = parseTsv(tsv(
  ["ACCESSION_NUMBER", "RPTOWNERCIK", "RPTOWNER_RELATIONSHIP", "RPTOWNER_TITLE"],
  [
    ["a1", "0000000009", "Director", ""],
    ["a1", "0000000005", "Director,Officer", "CEO"],
    ["a1", "0000000001", "TenPercentOwner", ""],
    ["a3", "0000000007", "Officer", "CFO"],
    ["a4", "0000000008", "TenPercentOwner,Other", ""],
  ],
));
const TX = parseTsv(tsv(
  ["ACCESSION_NUMBER", "SECURITY_TITLE", "TRANS_DATE", "TRANS_CODE", "TRANS_SHARES", "TRANS_PRICEPERSHARE", "TRANS_ACQUIRED_DISP_CD"],
  [
    ["a1", "Common Stock", "29-JAN-2024", "P", "1000", "12.5", "A"],
    ["a1", "Common Stock", "29-JAN-2024", "M", "1000", "1", "A"],
    ["a2", "Common Stock", "29-JAN-2024", "P", "1000", "12.5", "A"],
    ["a3", "Common Stock", "01-FEB-2024", "S", "200", "", "D"],
    ["a3", "Common Stock", "01-FEB-2024", "P", "200", "3", "D"],
    ["a4", "Common Stock", "01-FEB-2024", "P", "200", "3", "A"],
  ],
));

test("SEC 날짜·10b5-1 표시·관계 문자열", () => {
  assert.equal(parseSecDate("31-JAN-2024"), "2024-01-31");
  assert.equal(parseSecDate("2024-01-31"), null);
  assert.equal(parse10b5("1"), true);
  assert.equal(parse10b5("false"), false);
  assert.equal(parse10b5(""), null);
  assert.ok(isInsider("Director,Officer,TenPercentOwner"));
  assert.ok(!isInsider("TenPercentOwner,Other"));
});

test("원 Form 4 만, 공동 보고는 이사·임원 중 CIK 가장 작은 한 명", () => {
  const s = submissions(SUB);
  assert.deepEqual([...s.keys()], ["a1", "a3", "a4"]);
  assert.equal(s.get("a1").cik, "0000320193");
  const o = owners(OWN);
  assert.equal(o.get("a1").owner, "0000000005");
  assert.ok(!o.has("a4"));
});

test("pickTx: P(A)·S(D)만, 4/A·10% 주주만인 공시·코드-방향 불일치 제외, 가격 없음은 null", () => {
  const tx = pickTx(TX, submissions(SUB), owners(OWN));
  assert.equal(tx.length, 2);
  assert.deepEqual(tx.map((t) => [t.acc, t.code, t.date, t.price, t.aff]), [["a1", "P", "2024-01-29", 12.5, false], ["a3", "S", "2024-02-01", null, true]]);
});

test("목록 페이지에서 분기 이름", () => {
  const html = '<a href="/y/2026q2_form345.zip"></a><a href="/x/2021q4_form345.zip"></a><a href="/x/2022q1_form345.zip"></a><a href="/x/2026q1_form345.zip"></a><a href="/z/2022q1_form345.zip"></a>';
  assert.deepEqual(quartersFromListing(html), [{ q: "2022q1", path: "/x/2022q1_form345.zip" }, { q: "2026q1", path: "/x/2026q1_form345.zip" }, { q: "2026q2", path: "/y/2026q2_form345.zip" }]);
});

test("qualify: 10b5-1 참·우선주·가격 없음 제외, 빈칸 10b5-1 은 통과", () => {
  const base = { code: "P", aff: null, sec: "Common Stock", date: "2024-01-02", filed: "2024-01-03", shares: 100, price: 50 };
  assert.equal(qualify(base).usd, 5000);
  assert.equal(qualify({ ...base, aff: true }), null);
  assert.equal(qualify({ ...base, sec: "Series A Preferred Stock" }), null);
  assert.equal(qualify({ ...base, price: null }), null);
  assert.equal(qualify(base, "S"), null);
});

test("clusterDays: 30일 창·$1만 기준·공시일 기준으로 서로 다른 내부자 수", () => {
  const tx = (owner, date, filed, usd) => ({ owner, date, filed, usd });
  const days = clusterDays([
    tx("A", "2024-01-02", "2024-01-03", 20000),
    tx("B", "2024-01-10", "2024-01-12", 5000), // B 는 아직 $1만 미만
    tx("B", "2024-01-15", "2024-01-16", 6000), // 합 $1.1만 → 셈
    tx("C", "2024-01-15", "2024-02-20", 50000), // 늦게 공시: 2/20 에야 보임, 그때 A·B 는 창(1/21~) 밖
    tx("A", "2024-01-03", "2024-01-16", 1), // 같은 사람은 한 명
  ]);
  assert.deepEqual(days.map((d) => [d.F, d.n]), [["2024-01-03", 1], ["2024-01-12", 1], ["2024-01-16", 2], ["2024-02-20", 0]]);
});
