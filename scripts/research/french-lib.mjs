// M1(docs/HYPOTHESIS_M1_MOMENTUM_BASELINE.md) — Kenneth French 데이터 라이브러리 CSV 읽기.
// 파일은 구간(월간 가치가중, 월간 동일가중, 연간 …)이 이어 붙어 있어, 머리글 줄을 기준으로 첫 구간만 읽는다.

/**
 * 첫 월간 구간 → {cols: [...], rows: Map("YYYY-MM" → number[] (%단위 그대로))}
 * 구간 시작 = 첫 «,열이름…» 머리글 줄, 끝 = 빈 줄. 결측(−99.99, −999)은 NaN.
 */
export function parseFrenchMonthly(text) {
  const lines = text.split(/\r?\n/);
  let i = lines.findIndex((l) => /^\s*,\s*\S/.test(l));
  if (i < 0) throw new Error("머리글 줄을 찾지 못했습니다");
  const cols = lines[i].split(",").slice(1).map((c) => c.trim());
  const rows = new Map();
  for (i += 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (!l.trim()) break;
    const c = l.split(",");
    const ym = c[0].trim();
    if (!/^\d{6}$/.test(ym)) break;
    rows.set(`${ym.slice(0, 4)}-${ym.slice(4)}`, c.slice(1, 1 + cols.length).map((x) => { const v = Number(x); return v <= -99.99 ? NaN : v; }));
  }
  return { cols, rows };
}
