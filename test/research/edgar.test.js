import test from "node:test";
import assert from "node:assert/strict";

import { cikPad, mergeFilings, normTicker, olderFilesNeeded, pick8K, tickerMap } from "../../scripts/research/edgar-lib.mjs";

const table = {
  accessionNumber: ["a1", "a2", "a3", "a4", "a5"],
  filingDate: ["2024-11-01", "2024-10-31", "2024-08-01", "2021-05-01", "2024-07-01"],
  acceptanceDateTime: ["2024-11-01T16:30:00.000Z", "2024-10-31T16:31:00.000Z", "2024-08-01T16:30:00.000Z", "2021-05-01T16:30:00.000Z", "2024-07-01T08:00:00.000Z"],
  form: ["8-K", "10-Q", "8-K/A", "8-K", "8-K"],
  items: ["2.02,9.01", "", "2.02", "2.02", ""],
};

test("티커 정규화와 CIK 10자리", () => {
  assert.equal(normTicker(" brk.b "), "BRK-B");
  assert.equal(cikPad(320193), "0000320193");
  const m = tickerMap({ 0: { cik_str: 320193, ticker: "AAPL" }, 1: { cik_str: 1067983, ticker: "BRK-B" } });
  assert.equal(m.get("AAPL"), "0000320193");
  assert.equal(m.get(normTicker("BRK.B")), "0001067983");
});

test("8-K 원본만, since 이후만, items 는 배열로", () => {
  const got = pick8K(table, "2021-11-01");
  assert.deepEqual(got.map((f) => f.acc), ["a1", "a5"]); // 10-Q·8-K/A·옛 8-K 제외
  assert.deepEqual(got[0].items, ["2.02", "9.01"]);
  assert.deepEqual(got[1].items, []);
  assert.equal(got[0].accepted, "2024-11-01T16:30:00.000Z"); // 원문 그대로
});

test("빈 표도 안전", () => {
  assert.deepEqual(pick8K({}, "2021-11-01"), []);
  assert.deepEqual(olderFilesNeeded(undefined, "2021-11-01"), []);
});

test("과거 파일은 기간 끝이 since 이후인 것만", () => {
  const files = [
    { name: "f1.json", filingFrom: "2018-01-01", filingTo: "2022-03-01" },
    { name: "f2.json", filingFrom: "2010-01-01", filingTo: "2017-12-31" },
  ];
  assert.deepEqual(olderFilesNeeded(files, "2021-11-01"), ["f1.json"]);
});

test("겹친 공시는 하나로, 접수 시각순", () => {
  const a = { acc: "x", accepted: "2024-02-01T00:00:00.000Z" };
  const b = { acc: "y", accepted: "2023-01-01T00:00:00.000Z" };
  assert.deepEqual(mergeFilings([[a, b], [a]]).map((f) => f.acc), ["y", "x"]);
});
