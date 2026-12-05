// 일기 탭 (관리자): 시트 journal 탭 = 날짜별 투자 생각. 구글 문서 '일기s > 투자 일기'에서 한 번 옮겨 왔고,
// 이후엔 사이트에서 쓰고 고친다. 화면이 일기 날짜 앞뒤 매매를 붙여 보여 주도록 체결 요약도 같이 준다.
import { readTabs, writeTab, ensureTab } from "./google.js";
import * as C from "./calc.js";
import { parseTrade, sortTrades } from "./trades.js";
import { marketDate } from "./api_review.js";

export const JOURNAL_COLS = ["id", "날짜", "본문", "종목", "출처", "수정일"];
const IMG_MAX = 5 * 1048576;

const bad = (msg) => { const e = new Error(msg); e.status = 400; return e; };
const clean = (r) => ({
  id: String(r.id || "").trim(), 날짜: C.toDate(r.날짜) || "", 본문: String(r.본문 ?? ""),
  종목: String(r.종목 ?? "").trim(), 출처: String(r.출처 ?? "").trim(), 수정일: String(r.수정일 ?? "").trim(),
});
const byDate = (a, b) => (a.날짜 < b.날짜 ? -1 : a.날짜 > b.날짜 ? 1 : a.id < b.id ? -1 : 1);

async function readJournal(env, p) {
  const tabs = await readTabs(env, p.sheet, ["journal"]);
  return tabs.journal.map(clean).filter((r) => r.id && r.날짜).sort(byDate);
}
async function saveJournal(env, p, rows) {
  await ensureTab(env, p.sheet, "journal");
  // RAW: 날짜가 날짜값으로, '='로 시작하는 글이 수식으로 바뀌지 않게
  await writeTab(env, p.sheet, "journal", JOURNAL_COLS, rows.sort(byDate), { raw: true });
}

export async function handleJournal(req, env, ctx, url, p) {
  const path = url.pathname, m = req.method;

  // 일기 사진: KV jimg:<pid>:<key> (화면에서 1600px JPEG 로 줄여 올림). 본문엔 [[img:<key>]] 로 적는다
  if (path === "/api/journal/img" && m === "POST") {
    const ct = (req.headers.get("content-type") || "").split(";")[0].trim();
    if (!/^image\/(jpeg|png|webp|gif)$/.test(ct)) throw bad("사진 파일만 올릴 수 있어요");
    const buf = await req.arrayBuffer();
    if (!buf.byteLength) throw bad("빈 파일이에요");
    if (buf.byteLength > IMG_MAX) throw bad(`사진이 너무 커요 (${(buf.byteLength / 1048576).toFixed(1)}MB, 최대 ${IMG_MAX / 1048576}MB)`);
    const key = `u-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const w = +url.searchParams.get("w") || undefined, h = +url.searchParams.get("h") || undefined;
    await env.KV.put(`jimg:${p.id}:${key}`, buf, { metadata: { ct, w, h, at: Date.now() } });
    return { ok: true, key };
  }
  const im = path.match(/^\/api\/journal\/img\/([A-Za-z0-9-]{1,40})$/);
  if (im && m === "GET") {
    const { value, metadata } = await env.KV.getWithMetadata(`jimg:${p.id}:${im[1]}`, "arrayBuffer");
    if (!value) return new Response("없는 사진", { status: 404 });
    // 같은 키는 내용이 안 바뀌니 브라우저가 오래 보관 (KV 읽기 횟수 아끼기)
    return new Response(value, { headers: { "content-type": metadata?.ct || "image/jpeg", "cache-control": "private, max-age=31536000, immutable" } });
  }

  if (path !== "/api/journal") return null;
  const today = C.todayKst();

  if (m === "GET") {
    const tabs = await readTabs(env, p.sheet, ["journal", "trades", "ticker_map"]);
    const entries = tabs.journal.map(clean).filter((r) => r.id && r.날짜).sort(byDate);
    const trades = sortTrades(tabs.trades.map(parseTrade).filter(Boolean)).map((t) => ({
      d: marketDate(t), n: t.종목명, c: t.코드, s: t.매매, q: t.수량, px: t.단가, ccy: t.통화,
    }));
    // 일기 속 종목 찾기용 이름: ticker_map 의 종목 + 체결 기록의 종목명·코드
    const names = [...new Set([
      ...tabs.ticker_map.map((r) => String(r["종목"] ?? "").trim()),
      ...trades.map((t) => t.n), ...trades.filter((t) => /^[A-Z]{2,5}$/.test(t.c)).map((t) => t.c),
    ].filter((x) => x && !C.isCashLike(x) && !/연금/.test(x)))];
    return { entries, trades, names, today };
  }

  const body = m === "DELETE" ? {} : await req.json().catch(() => { throw bad("내용을 못 읽었어요"); });
  const rows = await readJournal(env, p);

  if (m === "POST") {
    const e = clean({ ...body, id: `j-${Date.now().toString(36)}`, 출처: "직접", 수정일: today });
    if (!e.날짜) throw bad("날짜가 이상해요");
    if (!e.본문.trim()) throw bad("내용이 비어 있어요");
    rows.push(e);
    await saveJournal(env, p, rows);
    return { ok: true, entry: e };
  }
  if (m === "PUT") {
    const i = rows.findIndex((r) => r.id === String(body.id || ""));
    if (i < 0) throw bad("그 일기를 못 찾았어요");
    const e = clean({ ...rows[i], 날짜: body.날짜 ?? rows[i].날짜, 본문: body.본문 ?? rows[i].본문, 종목: body.종목 ?? rows[i].종목, 수정일: today });
    if (!e.날짜) throw bad("날짜가 이상해요");
    if (!e.본문.trim()) throw bad("내용이 비어 있어요");
    rows[i] = e;
    await saveJournal(env, p, rows);
    return { ok: true, entry: e };
  }
  if (m === "DELETE") {
    const id = String(url.searchParams.get("id") || "");
    const keep = rows.filter((r) => r.id !== id);
    if (keep.length === rows.length) throw bad("그 일기를 못 찾았어요");
    await saveJournal(env, p, keep);
    return { ok: true };
  }
  return null;
}
