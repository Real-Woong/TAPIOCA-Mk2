// B2(docs/HYPOTHESIS_B2_INSIDER.md) — SEC «Insider Transactions Data Sets» 분기 표를 읽는 순수 함수.
// fetch-insider.mjs 가 쓰고, test/research/insider.test.js 가 시험한다.

const MON = { JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06", JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12" };

/** "31-JAN-2024" → "2024-01-31" (형식이 다르면 null) */
export function parseSecDate(s) {
  const m = /^(\d{2})-([A-Z]{3})-(\d{4})$/.exec(String(s ?? "").trim().toUpperCase());
  return m && MON[m[2]] ? `${m[3]}-${MON[m[2]]}-${m[1]}` : null;
}

/** TSV 텍스트 → 행 객체 배열(첫 줄이 머리글) */
export function parseTsv(text) {
  const lines = text.split(/\r?\n/);
  const head = lines[0].split("\t");
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    if (!lines[i]) continue;
    const c = lines[i].split("\t");
    const r = {};
    head.forEach((h, k) => { r[h] = c[k] ?? ""; });
    rows.push(r);
  }
  return rows;
}

/** AFF10B5ONE: "1"/"true" → true, "0"/"false" → false, 빈칸 → null(표시 없음) */
export function parse10b5(v) {
  const s = String(v ?? "").trim().toLowerCase();
  if (s === "1" || s === "true") return true;
  if (s === "0" || s === "false") return false;
  return null;
}

/** 관계 문자열("Director,Officer")에 이사·임원이 있나 — 10% 주주·Other 만이면 false */
export const isInsider = (rel) => /(^|,)\s*(Director|Officer)\s*(,|$)/.test(rel ?? "");

/** 분기 표의 «원 Form 4» 공시 목록: acc → {filed, cik, symbol, aff} (4/A·3·5 제외) */
export function submissions(rows) {
  const m = new Map();
  for (const r of rows) {
    if (r.DOCUMENT_TYPE !== "4") continue;
    const filed = parseSecDate(r.FILING_DATE);
    if (!filed) continue;
    m.set(r.ACCESSION_NUMBER, { filed, cik: r.ISSUERCIK.padStart(10, "0"), symbol: r.ISSUERTRADINGSYMBOL, aff: parse10b5(r.AFF10B5ONE) });
  }
  return m;
}

/**
 * 보고자: acc → {owner, rel} — 이사·임원인 보고자만.
 * 한 공시에 보고자가 여럿이면(공동 보고: 본인+신탁·펀드 등) 이사·임원 중 CIK 가 가장 작은 한 명으로 센다
 * (같은 사람이 여러 줄로 세지는 것을 막는 보수적 규칙. 문서 2-2).
 */
export function owners(rows) {
  const m = new Map();
  for (const r of rows) {
    if (!isInsider(r.RPTOWNER_RELATIONSHIP)) continue;
    const owner = r.RPTOWNERCIK.padStart(10, "0");
    const cur = m.get(r.ACCESSION_NUMBER);
    if (!cur || owner < cur.owner) m.set(r.ACCESSION_NUMBER, { owner, rel: r.RPTOWNER_RELATIONSHIP, title: r.RPTOWNER_TITLE || "" });
  }
  return m;
}

/**
 * 거래 행 → 저장할 거래(코드 P=매수(A), S=매도(D)만, 원 Form 4 + 이사·임원 보고자만).
 * 금액·10b5-1·$1만 기준·집단 판정은 분석 단계에서 한다(여기선 원자료를 그대로 남김).
 */
export function pickTx(transRows, subs, own) {
  const out = [];
  for (const r of transRows) {
    const code = r.TRANS_CODE;
    if (code !== "P" && code !== "S") continue;
    if ((code === "P" && r.TRANS_ACQUIRED_DISP_CD !== "A") || (code === "S" && r.TRANS_ACQUIRED_DISP_CD !== "D")) continue;
    const s = subs.get(r.ACCESSION_NUMBER), o = own.get(r.ACCESSION_NUMBER);
    if (!s || !o) continue;
    const shares = Number(r.TRANS_SHARES), price = r.TRANS_PRICEPERSHARE === "" ? NaN : Number(r.TRANS_PRICEPERSHARE);
    out.push({
      acc: r.ACCESSION_NUMBER,
      cik: s.cik,
      symbol: s.symbol,
      filed: s.filed,
      aff: s.aff,
      owner: o.owner,
      rel: o.rel,
      title: o.title,
      sec: r.SECURITY_TITLE,
      date: parseSecDate(r.TRANS_DATE),
      code,
      shares: Number.isFinite(shares) ? shares : null,
      price: Number.isFinite(price) ? price : null,
    });
  }
  return out;
}

/**
 * 목록 페이지 링크 → [{q:"2022q1", path:"/files/…/2022q1_form345.zip"}] (from 이상, 분기순)
 * 분기마다 폴더가 다를 수 있어(2026q2부터 다른 경로) 링크 경로를 그대로 쓴다. 같은 분기가 두 번이면 처음 것.
 */
export function quartersFromListing(html, from = "2022q1") {
  const m = new Map();
  for (const x of html.matchAll(/href="([^"]*?(\d{4}q[1-4])_form345\.zip)"/g)) if (!m.has(x[2])) m.set(x[2], x[1]);
  return [...m].filter(([q]) => q >= from).sort(([a], [b]) => (a < b ? -1 : 1)).map(([q, path]) => ({ q, path }));
}

// ── 집단 매수 판정 (문서 2-2·2-3) ──

/** 보통주가 아닌 비파생 증권(우선주·워런트·채권·권리) — 제목으로 거른다 */
const NON_COMMON = /prefer|warrant|\bnotes?\b|debenture|\brights?\b/i;

/**
 * 2-2의 «셀 수 있는 거래»: 코드 일치, 10b5-1 표시가 참이 아님(빈칸·거짓은 통과), 보통주, 주식 수·가격·거래일이 있음.
 * 반환값에 금액(usd)을 붙인다.
 */
export function qualify(tx, code = "P") {
  if (tx.code !== code || tx.aff === true || NON_COMMON.test(tx.sec ?? "")) return null;
  if (!tx.date || !tx.filed || !(tx.shares > 0) || !(tx.price > 0)) return null;
  return { ...tx, usd: tx.shares * tx.price };
}

const addDays = (iso, d) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86400000).toISOString().slice(0, 10);

/**
 * 한 종목의 셀 수 있는 거래(qualify 결과) → 공시일 F 마다 «그날까지 공시된, 거래일이 [F−window, F]인 거래»의
 * 서로 다른 내부자 수 n(내부자별 금액 합이 minUsd 이상인 사람만).
 * 반환: [{F, n, usd}] — F 오름차순, 그날 공시된 셀 수 있는 거래가 있는 날만(새 정보가 나온 날).
 * 쿨다운(앞 사건 뒤 H거래일)은 봉 인덱스가 필요해 호출하는 쪽에서 건다.
 */
export function clusterDays(txs, { windowDays = 30, minUsd = 10000 } = {}) {
  const list = [...txs].sort((a, b) => (a.filed < b.filed ? -1 : a.filed > b.filed ? 1 : 0));
  const days = [...new Set(list.map((t) => t.filed))];
  return days.map((F) => {
    const lo = addDays(F, -windowDays);
    const per = new Map();
    for (const t of list) {
      if (t.filed > F) break;
      if (t.date < lo || t.date > F) continue;
      per.set(t.owner, (per.get(t.owner) ?? 0) + t.usd);
    }
    const ok = [...per].filter(([, v]) => v >= minUsd);
    return { F, n: ok.length, usd: ok.reduce((a, [, v]) => a + v, 0), owners: ok.map(([o]) => o) };
  });
}
