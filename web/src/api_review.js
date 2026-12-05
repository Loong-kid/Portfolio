// 매매 복기 탭 (관리자): 시트 trades 탭의 체결 + 종목별 일봉 → 매매 뒤 주가 흐름.
// 선입선출·승률 같은 집계는 화면(public/js/review.js)에서 한다 (연도·종목 필터를 바로 바꾸게).
import { readTabs } from "./google.js";
import * as C from "./calc.js";
import { loadSheet } from "./store.js";
import { parseTrade, sortTrades, syncMeritzTrades } from "./trades.js";
import { fetchBars } from "./technical.js";
import { Budget } from "./prices.js";

const BAR_STALE = 20 * 3600e3;
const BAR_FROM = "2024-10-01";
const symOf = (t) => (t.시장 === "KR" ? `${t.코드}.KS` : t.코드); // 국내는 네이버가 코드만 보므로 .KS 로 통일

/** 미국 체결은 한국 시간이라 하루 밀린다 → 거래소 날짜 (한국 시각 − 13시간 근사) */
export function marketDate(t) {
  if (t.시장 !== "US" || !t.시각) return t.날짜;
  const utc = Date.parse(`${t.날짜}T${t.시각}+09:00`);
  return new Date(utc - 4 * 3600e3).toISOString().slice(0, 10); // 뉴욕 시간(UTC−4~5) 날짜
}

/** snapshots_history 탭 — 거의 안 바뀌니 KV 에 6시간 보관 (없으면 빈 배열) */
async function historyRows(env, p) {
  const key = `rv:snaphist:${p.id}`;
  const c = await env.KV.get(key, "json");
  if (c && Date.now() - c.at < 6 * 3600e3) return c.rows;
  try {
    const rows = (await readTabs(env, p.sheet, ["snapshots_history"])).snapshots_history || [];
    await env.KV.put(key, JSON.stringify({ at: Date.now(), rows }));
    return rows;
  } catch { return c ? c.rows : []; }
}

/** 일봉 [d, h, l, c] (2024-10 부터), KV rv:bars:<sym> 하루 보관. 한 번에 maxFetch 개까지만 새로 받는다 */
async function barsFor(env, syms, maxFetch) {
  const out = {}, pending = [];
  let fetched = 0;
  for (const sym of syms) {
    const c = await env.KV.get(`rv:bars:${sym}`, "json");
    if (c && Date.now() - c.at < BAR_STALE) { out[sym] = c.b; continue; }
    if (fetched >= maxFetch) { if (c) out[sym] = c.b; else pending.push(sym); continue; }
    fetched++;
    try {
      const b = (await fetchBars(sym, new Budget(3))).filter((x) => x[0] >= BAR_FROM).map((x) => [x[0], x[2], x[3], x[4]]);
      await env.KV.put(`rv:bars:${sym}`, JSON.stringify({ at: Date.now(), b }));
      out[sym] = b;
    } catch { if (c) out[sym] = c.b; else out[sym] = []; }
  }
  return { out, pending };
}

/** 체결가 기준 그 뒤 n 거래일 (다음 거래일부터) */
function after(b, d, px, n) {
  if (!b || !b.length || !(px > 0)) return null;
  let i = b.findIndex((x) => x[0] > d);
  if (i < 0) return null;
  const w = b.slice(i, i + n);
  if (!w.length) return null;
  return { r: w[w.length - 1][3] / px - 1, hi: Math.max(...w.map((x) => x[1])) / px - 1, lo: Math.min(...w.map((x) => x[2])) / px - 1, n: w.length };
}

export async function handleReview(req, env, ctx, url, p) {
  const path = url.pathname, m = req.method;
  if (!path.startsWith("/api/review")) return null;

  if (path === "/api/review" && m === "GET") {
    const tabs = await readTabs(env, p.sheet, ["trades"]);
    const trades = sortTrades(tabs.trades.map(parseTrade).filter(Boolean));
    const syms = [...new Set(trades.map(symOf))];
    const { out, pending } = await barsFor(env, syms, 18);
    const fills = trades.map((t) => {
      const md = marketDate(t), b = out[symOf(t)];
      const a20 = after(b, md, t.단가, 20), a60 = after(b, md, t.단가, 60);
      return { ...t, 장날짜: md, 심볼: symOf(t), r20: a20?.r ?? null, hi20: a20?.hi ?? null, lo20: a20?.lo ?? null, n20: a20?.n ?? 0, r60: a60?.r ?? null, n60: a60?.n ?? 0 };
    });
    const [sync, bf] = await Promise.all([env.KV.get(`trades:sync:${p.id}`, "json"), env.KV.get(`trades:backfill:${p.id}`, "json")]);
    return { fills, pending: pending.length, sync, backfill: bf ? { kind: bf.kind, got: bf.got } : null };
  }

  // 스냅샷별 포트폴리오 구성 (마우스 올렸을 때 그 시점 구성 · 크게 바뀐 날 계산용)
  if (path === "/api/review/snapshots" && m === "GET") {
    const sheet = await loadSheet(env, ctx, p);
    const by = new Map();
    const add = (r, extra) => {
      if (!r.종목) return;
      const v = Number.isFinite(r.평가액) ? r.평가액 : r.수량 * (C.isCashLike(r.종목) ? 1 : r.현재가) * (Number.isFinite(r.환율) ? r.환율 : 1);
      if (!by.has(r.날짜)) by.set(r.날짜, []);
      by.get(r.날짜).push({ n: r.종목, q: Number.isFinite(r.수량) ? r.수량 : null, v: Number.isFinite(v) ? Math.round(v) : null, cash: C.isCashLike(r.종목) || /연금/.test(r.종목) ? 1 : 0, ...extra });
    };
    const main = C.loadSnapshots(sheet.tabs.snapshots);
    for (const r of main) add(r, {});
    // 그 전 기록: snapshots_history 탭 (재무제표 Balance sheet(history) 에서 옮긴 것). 첫 스냅샷 이전 날짜만
    const first = main.length ? main[0].날짜 : "9999";
    const hist = await historyRows(env, p);
    const histDates = new Set();
    for (const r of hist) {
      const d = C.toDate(r["날짜"]);
      if (!d || d >= first) continue;
      histDates.add(d);
      const [x] = C.loadSnapshots([r]);
      add(x, { s: String(r["수량근거"] || ""), memo: String(r["메모"] || "") || undefined });
    }
    return { snaps: [...by.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, rows]) => ({ d, rows, ...(histDates.has(d) ? { h: 1 } : {}) })) };
  }

  if (path === "/api/review/bars" && m === "GET") {
    const sym = String(url.searchParams.get("sym") || "");
    if (!/^[0-9A-Z.\-]{1,15}$/.test(sym)) { const e = new Error("심볼 형식이 이상해요"); e.status = 400; throw e; }
    const { out } = await barsFor(env, [sym], 1);
    return { sym, bars: out[sym] || [] };
  }

  if (path === "/api/review/sync" && m === "POST") {
    const r = await syncMeritzTrades(env, p, { days: 30 });
    return { ok: true, ...r };
  }
  return null;
}
