// 매매 기록 (매매 복기 탭): 증권사 원본 → 체결 한 줄씩 정리해서 시트 `trades` 탭에 쌓는다.
//  - 계좌번호·실명 같은 개인정보는 넣지 않는다 (날짜·종목·매수/매도·수량·단가·금액·비용만)
//  - 키로 중복을 막는다: 국내 = mz-tx:<거래내역일련번호>, 해외 = mz-ovs:<주문일>:<주문번호>
//  - 메리츠는 크론이 하루 한 번 최근 2주를 다시 받아 이어 붙인다 (조회 전용)
import { readTabs, writeTab, ensureTab } from "./google.js";
import { hasMeritz, fetchRawPages } from "./meritz.js";

export const TRADE_COLS = ["날짜", "시각", "계좌", "시장", "코드", "종목명", "매매", "수량", "단가", "통화", "금액", "비용", "키"];
const num = (s) => { const x = Number(String(s ?? "").replace(/,/g, "")); return Number.isFinite(x) ? x : NaN; };
const s = (v) => String(v ?? "").trim().replace(/^'/, "");
const ymd = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;

/** 메리츠 국내 입출금·거래내역 한 줄 → 체결 (주식매수·매도만) */
export function normTx(r) {
  if (s(r.cncl_yn) !== "N" || !/^\d{8}$/.test(s(r.tr_date))) return null;
  const nm = s(r.smcd_name);
  if (nm !== "주식매수" && nm !== "주식매도") return null;
  const cost = ["deal_fee", "fee", "intx", "rstx", "srtx", "trtx"].reduce((a, k) => a + (num(r[k]) || 0), 0);
  return {
    날짜: ymd(s(r.tr_date)), 시각: "", 계좌: "메리츠", 시장: "KR", 코드: s(r.iscd).replace(/^A/, ""), 종목명: s(r.kor_isnm),
    매매: nm === "주식매수" ? "매수" : "매도", 수량: num(r.tr_qty), 단가: num(r.byng_unpr), 통화: "KRW",
    금액: num(r.tr_amt), 비용: cost, 키: `mz-tx:${s(r.tran_srno)}`,
  };
}

/** 메리츠 해외 주문·체결내역 한 줄 → 체결 (체결 수량이 있고 취소가 아닌 것만). 날짜는 체결 시각(한국 시간) 기준 */
export function normOvs(r) {
  const q = num(r.cntg_dqty);
  if (!(q > 0) || s(r.rctf_cncl_cls_name) === "취소") return null;
  const dt = s(r.cntg_ymdh) || s(r.oder_exec_ymdh);
  return {
    날짜: dt.slice(0, 10) || ymd(s(r.oder_date)), 시각: dt.slice(11, 19), 계좌: "메리츠", 시장: "US",
    코드: s(r.iscd).replace(/\.[A-Z]+$/, ""), 종목명: s(r.kor_isnm), 매매: s(r.seln_byov_clcd) === "2" ? "매수" : "매도",
    수량: q, 단가: num(r.cntg_crnc_prc), 통화: s(r.crcd) || "USD", 금액: num(r.cntg_camt), 비용: num(r.oder_cfee) || 0,
    키: `mz-ovs:${s(r.oder_date)}:${s(r.oder_no)}`,
  };
}

/** 시트 행 → 체결 객체 */
export function parseTrade(r) {
  const t = {};
  for (const c of TRADE_COLS) t[c] = s(r[c]);
  for (const c of ["수량", "단가", "금액", "비용"]) t[c] = num(t[c]);
  return t.키 && /^\d{4}-\d{2}-\d{2}$/.test(t.날짜) ? t : null;
}

/** 시트에 쓸 모양: 날짜·시각·코드는 작은따옴표 (시트가 날짜·숫자로 바꾸지 않게) */
const toCells = (t) => ({ ...t, 날짜: `'${t.날짜}`, 시각: t.시각 ? `'${t.시각}` : "", 코드: `'${t.코드}` });

export function sortTrades(list) {
  // 같은 날·같은 시각이면 키의 일련번호를 숫자로 비교 (문자로 비교하면 mz-tx:1000 이 mz-tx:999 보다 앞섬)
  return list.sort((a, b) => (a.날짜 < b.날짜 ? -1 : a.날짜 > b.날짜 ? 1 : a.시각 < b.시각 ? -1 : a.시각 > b.시각 ? 1 : a.키.localeCompare(b.키, "en", { numeric: true })));
}

/** 새 체결을 기존 시트에 합쳐 쓴다 (키가 같으면 새 값으로) */
export async function mergeTradesToSheet(env, sheetId, fresh) {
  await ensureTab(env, sheetId, "trades");
  const tabs = await readTabs(env, sheetId, ["trades"]);
  const m = new Map(tabs.trades.map(parseTrade).filter(Boolean).map((t) => [t.키, t]));
  const before = m.size;
  for (const t of fresh) m.set(t.키, t);
  const all = sortTrades([...m.values()]);
  await writeTab(env, sheetId, "trades", TRADE_COLS, all.map(toCells));
  return { total: all.length, added: all.length - before };
}

const kstDate = (offsetDays = 0) => new Date(Date.now() + 9 * 3600e3 - offsetDays * 864e5).toISOString().slice(0, 10).replace(/-/g, "");

/** 메리츠 최근 N일 체결을 받아 시트에 이어 붙인다 */
export async function syncMeritzTrades(env, p, { days = 14 } = {}) {
  if (!hasMeritz(env)) return { skipped: "메리츠 키 없음" };
  const from = kstDate(days);
  const tx = await fetchRawPages(env, "tx", null, 10, { from, sort: "ASC" });
  const ovs = await fetchRawPages(env, "ovs", null, 5, { oder_sta_date: from, oder_fin_date: "20991231", cntg_cls_code: "0" });
  const fresh = [...tx.rows.map(normTx), ...ovs.rows.map(normOvs)].filter(Boolean);
  const r = await mergeTradesToSheet(env, p.sheet, fresh);
  await env.KV.put(`trades:sync:${p.id}`, JSON.stringify({ at: Date.now(), from, got: fresh.length, ...r }));
  return { from, got: fresh.length, ...r, more: !!(tx.next || ovs.next) };
}

/**
 * 처음 한 번: 계좌 처음부터 전체 체결을 크론 여러 번에 나눠 채운다 (요청당 바깥 호출 한도 때문).
 * KV trades:backfill:<pid> = {kind:"tx"|"ovs"|"done", cont}. 다시 하려면 이 키를 지우면 된다.
 */
export async function maybeBackfill(env, p, pages) {
  const key = `trades:backfill:${p.id}`;
  const st = (await env.KV.get(key, "json")) || { kind: "tx", cont: null, got: 0 };
  if (st.kind === "done") return null;
  const q = st.kind === "tx" ? { from: "00000000", sort: "ASC" } : { oder_sta_date: "00000000", oder_fin_date: "20991231", cntg_cls_code: "0" };
  const r = await fetchRawPages(env, st.kind, st.cont, pages, q);
  const fresh = r.rows.map(st.kind === "tx" ? normTx : normOvs).filter(Boolean);
  const m = fresh.length ? await mergeTradesToSheet(env, p.sheet, fresh) : null;
  const next = r.next ? { kind: st.kind, cont: r.next, got: st.got + fresh.length } : st.kind === "tx" ? { kind: "ovs", cont: null, got: st.got + fresh.length } : { kind: "done", at: Date.now(), got: st.got + fresh.length };
  await env.KV.put(key, JSON.stringify(next));
  return `매매기록 처음 채우기 ${st.kind} ${r.rows.length}줄 → 체결 ${fresh.length}건${m ? ` (시트 ${m.total}건)` : ""}${next.kind === "done" ? " · 끝" : ""}`;
}

/** 크론: 처음엔 전체 채우기, 그다음엔 하루 한 번 (한국 시간 7시 이후 첫 크론). 메리츠 키가 묶인 포트폴리오만 */
export async function maybeDailyTradeSync(env, portfolios, budget, maxPages = 15) {
  if (!hasMeritz(env) || budget.left < 12) return null;
  const pp = portfolios.find((x) => x.id === env.MERITZ_PID) || portfolios[0];
  const bf = await env.KV.get(`trades:backfill:${pp.id}`, "json");
  if (!bf || bf.kind !== "done") return maybeBackfill(env, pp, Math.max(3, Math.min(maxPages, budget.left - 10)));
  const now = new Date(Date.now() + 9 * 3600e3);
  if (now.getUTCHours() < 7) return null;
  const p = portfolios.find((x) => x.id === env.MERITZ_PID) || portfolios[0];
  const today = now.toISOString().slice(0, 10);
  if ((await env.KV.get(`trades:day:${p.id}`)) === today) return null;
  await env.KV.put(`trades:day:${p.id}`, today, { expirationTtl: 3 * 86400 });
  const r = await syncMeritzTrades(env, p);
  return `매매기록 ${r.got ?? 0}건 확인 · 새로 ${r.added ?? 0}건`;
}
