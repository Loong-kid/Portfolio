// 메리츠증권 Open API (조회 전용 — 주문·환전 함수는 일부러 만들지 않는다).
//  - 키: Worker 비밀값 MERITZ_APP_KEY / MERITZ_APP_SECRET (계좌 1개에 묶인 키)
//  - 토큰: POST /oauth2/token → KV meritz:token 에 만료 10분 전까지 재사용 (호출마다 새로 받지 말라는 안내)
//  - 모든 요청: authorization Bearer + mac_address(12자리, 없으면 거절) + User-Agent(없으면 메리츠 웹 방화벽이 막음)
//  - 한도: API 당 초당 10건 (EGW00200). 우리는 하루 몇 번만 부른다.
const BASE = "https://openapi.imeritz.com:9443";
// 성공 코드는 API 마다 다름 (명세: "5766"·"5762"·"5820"·"0000" 등). 5762 = "조회가 계속 됩니다"(다음 쪽 있음)
const OK = new Set(["5766", "5762", "5820", "0000"]);
const UA = "portfolio-web/1.0 (+read-only)";

const mac = (env) => (String(env.MERITZ_MAC || "").replace(/[^0-9A-Fa-f]/g, "").toUpperCase() || "02A1B2C3D4E5").slice(0, 12);
const n = (v) => { const x = Number(String(v ?? "").replace(/,/g, "")); return Number.isFinite(x) ? x : NaN; };

export function hasMeritz(env) {
  return !!(env.MERITZ_APP_KEY && env.MERITZ_APP_SECRET);
}

async function newToken(env) {
  const body = new URLSearchParams({ grant_type: "client_credentials", client_id: env.MERITZ_APP_KEY, client_secret: env.MERITZ_APP_SECRET, scope: "login" });
  const r = await fetch(`${BASE}/oauth2/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": UA, accept: "application/json" }, body });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { throw new Error(`메리츠 토큰 응답이 JSON 이 아님 (HTTP ${r.status}): ${t.slice(0, 120)}`); }
  if (!j.access_token) throw new Error(`메리츠 토큰 발급 실패: ${j.rsp_cd || r.status} ${j.rsp_msg || ""}`);
  const sec = n(j.expires_in) > 0 ? n(j.expires_in) : 12 * 3600;
  const tok = { t: j.access_token, exp: Date.now() + sec * 1000, at: Date.now(), sec };
  await env.KV.put("meritz:token", JSON.stringify(tok), { expirationTtl: Math.max(60, Math.floor(sec)) });
  return tok;
}

async function token(env, force = false) {
  if (!force) {
    const c = await env.KV.get("meritz:token", "json");
    if (c && c.exp - Date.now() > 10 * 60 * 1000) return { ...c, cached: true };
  }
  return { ...(await newToken(env)), cached: false };
}

/** GET 조회. 토큰 만료·무효면 한 번 새로 받아 다시 시도. */
export async function mGet(env, path, query = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const tok = await token(env, attempt > 0);
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== "")).toString();
    const r = await fetch(`${BASE}${path}${qs ? `?${qs}` : ""}`, {
      headers: { authorization: `Bearer ${tok.t}`, mac_address: mac(env), "user-agent": UA, accept: "application/json", "content-type": "application/json; charset=utf-8" },
    });
    const t = await r.text();
    let j; try { j = JSON.parse(t); } catch { throw new Error(`메리츠 ${path} 응답이 JSON 이 아님 (HTTP ${r.status}): ${t.slice(0, 120)}`); }
    if (j.rsp_cd === "EGW00121" || j.rsp_cd === "EGW00123") continue; // 토큰 무효·만료 → 새로
    // 오류는 늘 HTTP 500 으로 온다 → HTTP 2xx 에 data 가 있으면 처음 보는 코드여도 성공으로 본다
    if (!OK.has(String(j.rsp_cd)) && !(r.ok && "data" in j)) throw new Error(`메리츠 ${path}: ${j.rsp_cd} ${j.rsp_msg || ""} ${j.rsp_sub_msg || ""}`.trim());
    return j;
  }
  throw new Error(`메리츠 ${path}: 토큰을 새로 받아도 거절됨`);
}

/** 연속조회(30행씩) 전부 모으기 */
async function mGetAll(env, path, query = {}, maxPages = 10) {
  const rows = [];
  let cont = null;
  for (let i = 0; i < maxPages; i++) {
    const j = await mGet(env, path, cont ? { ...query, tr_cont: "1", tr_cont_key: cont } : query);
    rows.push(...(Array.isArray(j.data) ? j.data : []));
    if (String(j.tr_cont) !== "1" || !j.tr_cont_key) break;
    cont = j.tr_cont_key;
  }
  return rows;
}

/**
 * 계좌 전체: 국내·해외 보유종목, 예수금, 외화잔고, 자산평가.
 * 반환 금액: 국내 단가는 원, 해외 단가는 거래 통화. 평가금액은 원화 환산.
 */
export async function fetchMeritzAccount(env) {
  const [hold, ovs, dep, cur, val] = await Promise.all([
    mGetAll(env, "/accounts/v1/me/holdings", { nthn_rmnd_incu_yn: "N" }),
    mGetAll(env, "/accounts/v1/me/overseas/holdings").catch((e) => ({ err: String(e.message || e) })),
    mGet(env, "/accounts/v1/me/deposit"),
    mGet(env, "/accounts/v1/me/overseas/currencies").catch((e) => ({ err: String(e.message || e) })),
    mGet(env, "/accounts/v1/me/valuation"),
  ]);
  const ovsRows = Array.isArray(ovs) ? ovs : [];
  const domestic = hold.filter((r) => String(r.pros_trgt_cls_code) === "1").map((r) => ({
    code: String(r.iscd || "").replace(/^A/, ""), name: r.isnm, kind: r.mksc_cls_name, qty: n(r.rmnd_qty),
    avg: n(r.byng_unpr), price: n(r.psnt_prc), ccy: "KRW", valueKrw: n(r.vltn_amt), costKrw: n(r.byng_amt),
  }));
  const overseas = ovsRows.map((r) => ({
    code: r.ovrs_stck_symb_iscd || String(r.iscd || "").replace(/\.[A-Z]+$/, ""), exch: r.iscd, name: r.isnm, kind: r.prod_cls_name,
    qty: n(r.rmnd_dqty), avg: n(r.avrg_unpr), price: n(r.psnt_prc), ccy: r.crcd,
  }));
  return {
    at: Date.now(),
    domestic, overseas,
    overseasErr: Array.isArray(ovs) ? null : ovs.err,
    cash: { krw: n(dep.data?.tfam), d2: n(dep.data?.d2_aft_tfam), withdrawable: n(dep.data?.drng_able_amt) },
    fx: Array.isArray(cur.data) ? cur.data.map((c) => ({ ccy: c.crcd, amt: n(c.frcr_amt), rate: n(c.vltn_exrt), krw: n(c.excl_wncr_vltn_amt) })) : [],
    total: { asset: n(val.data?.aset_vltn_amt), securities: n(val.data?.mksc_vltn_amt), cost: n(val.data?.byng_amt), fxCashKrw: n(val.data?.frcr_tfam) },
  };
}

/** 연결 확인: 토큰 + 계좌 요약 (debug=true 면 금액·종목명 없이 개수와 형식만) */
export async function meritzCheck(env, { debug = false } = {}) {
  const out = { configured: hasMeritz(env) };
  if (!out.configured) return { ...out, error: "MERITZ_APP_KEY / MERITZ_APP_SECRET 비밀값이 없어요." };
  try {
    const tok = await token(env);
    out.token = { ok: true, cached: tok.cached, validSec: tok.sec, expiresAt: new Date(tok.exp).toISOString() };
  } catch (e) { return { ...out, token: { ok: false }, error: String(e.message || e) }; }
  try {
    const a = await fetchMeritzAccount(env);
    out.account = debug
      ? {
          domesticCount: a.domestic.length, overseasCount: a.overseas.length, overseasErr: a.overseasErr,
          domesticSample: a.domestic[0] ? Object.fromEntries(Object.entries(a.domestic[0]).map(([k, v]) => [k, typeof v])) : null,
          overseasSample: a.overseas[0] ? Object.fromEntries(Object.entries(a.overseas[0]).map(([k, v]) => [k, typeof v])) : null,
          hasCash: Number.isFinite(a.cash.krw), fxCurrencies: a.fx.map((f) => f.ccy), hasTotal: Number.isFinite(a.total.asset),
        }
      : a;
  } catch (e) { out.error = String(e.message || e); }
  return out;
}

// ---------- 거래 원본 (복기용) ----------
// tx: 국내 계좌 입출금·거래내역 (주식 매수·매도·입출금·배당 등, 계좌 처음부터)
// ovs: 해외주식 주문·체결내역 (전체 기간)
export const RAW_KINDS = {
  tx: { path: "/accounts/v1/me/transactions", query: { from: "00000000", sort: "ASC" }, tab: "meritz_tx", label: "국내 입출금·거래내역", date: "tr_date" },
  ovs: { path: "/trading/v1/overseas/orders/history", query: { oder_sta_date: "00000000", oder_fin_date: "20991231", cntg_cls_code: "0" }, tab: "meritz_ovs", label: "해외 주문·체결내역", date: "oder_date" },
};

/** 한 번에 maxPages 쪽까지 받고, 더 있으면 next(연속조회 키)를 돌려준다 — 무료 플랜 요청당 바깥 호출 50개 한도 때문 */
export async function fetchRawPages(env, kind, cont = null, maxPages = 25, query = null) {
  const K = RAW_KINDS[kind];
  if (!K) throw new Error(`모르는 종류: ${kind}`);
  const Q = query || K.query;
  const rows = [];
  let next = cont;
  for (let i = 0; i < maxPages; i++) {
    const j = await mGet(env, K.path, next ? { ...Q, tr_cont: "1", tr_cont_key: next } : Q);
    rows.push(...(Array.isArray(j.data) ? j.data : []));
    next = String(j.tr_cont) === "1" && j.tr_cont_key ? j.tr_cont_key : null;
    if (!next) break;
  }
  return { rows, next };
}
