import test from "node:test";
import assert from "node:assert/strict";

import { firstPerCik, parseFormIdxLine, pick1012B, quarterRange, tickersByCik } from "../../scripts/research/spinoff-lib.mjs";

const idx = [
  "Form Type   Company Name                                                  CIK         Date Filed  File Name",
  "---------------------------------------------------------------------------------------------------------------------------------------------",
  "10-12B           ESAB Corp                                                     1877322     2022-02-22  edgar/data/1877322/0001193125-22-047796.txt         ",
  "10-12B/A         ESAB Corp                                                     1877322     2022-03-10  edgar/data/1877322/0001193125-22-070000.txt         ",
  "10-12G           Some Shell Inc                                                1900000     2022-03-01  edgar/data/1900000/0001.txt         ",
  "10-12B           ESAB Corp                                                     1877322     2022-01-05  edgar/data/1877322/0001193125-22-000001.txt         ",
  "10-12B           A & B 10 Holdings Co.                                         99          2022-03-02  edgar/data/99/0002.txt         ",
].join("\n");

test("색인 줄 파싱: 이름에 숫자·공백이 있어도 오른쪽 끝으로 자른다", () => {
  const r = parseFormIdxLine(idx.split("\n")[6]);
  assert.deepEqual(r, { form: "10-12B", company: "A & B 10 Holdings Co.", cik: "0000000099", filed: "2022-03-02" });
  assert.equal(parseFormIdxLine("Form Type   Company Name"), null);
});

test("10-12B 만 고르고(10-12B/A·10-12G 제외), CIK 마다 가장 이른 제출", () => {
  const list = pick1012B(idx);
  assert.equal(list.length, 3);
  const first = firstPerCik(list);
  assert.deepEqual(first.map((r) => [r.cik, r.filed]), [["0001877322", "2022-01-05"], ["0000000099", "2022-03-02"]]);
});

test("티커 매핑과 분기 범위", () => {
  const m = tickersByCik([[1877322, "ESAB Corp", "ESAB", "NYSE"], [1652044, "Alphabet", "GOOGL", "Nasdaq"], [1652044, "Alphabet", "GOOG", "Nasdaq"]]);
  assert.deepEqual(m.get("0001877322"), [{ ticker: "ESAB", exchange: "NYSE" }]);
  assert.equal(m.get("0001652044").length, 2);
  assert.deepEqual(quarterRange("2020q3", new Date("2021-02-01")).map((x) => x.name), ["2020q3", "2020q4", "2021q1"]);
});
