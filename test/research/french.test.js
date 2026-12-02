import test from "node:test";
import assert from "node:assert/strict";

import { parseFrenchMonthly } from "../../scripts/research/french-lib.mjs";

const text = [
  "This file was created using the 202609 CRSP database.",
  "",
  "  Value Weight Returns -- Monthly",
  ",Lo PRIOR,PRIOR 2,Hi PRIOR",
  "192701,  -1.50,  2.00, 3.25",
  "192702,-99.99,  1.00, -2.00",
  "",
  "  Average Equal Weighted Returns -- Monthly",
  ",Lo PRIOR,PRIOR 2,Hi PRIOR",
  "192701,  9.00,  9.00, 9.00",
].join("\n");

test("French CSV: 첫 월간 구간만, % 단위 그대로, 결측은 NaN", () => {
  const { cols, rows } = parseFrenchMonthly(text);
  assert.deepEqual(cols, ["Lo PRIOR", "PRIOR 2", "Hi PRIOR"]);
  assert.equal(rows.size, 2);
  assert.deepEqual(rows.get("1927-01"), [-1.5, 2, 3.25]);
  assert.ok(Number.isNaN(rows.get("1927-02")[0]));
});
