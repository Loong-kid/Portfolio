// 일기 탭: 날짜별 투자 생각(시트 journal) + 그 무렵 실제 매매(시트 trades)를 나란히 놓고 돌아본다.
// 처음 170개는 구글 문서 '일기s > 투자 일기' 탭에서 옮긴 것. 이후엔 여기서 쓰고 고친다.
import { esc, fmt, api, store } from "./util.js";
import { toast } from "./edit.js";

const DOC_URL = "https://docs.google.com/document/d/1vcZ1VGdnGecAy2BFnEUysLJomlp1K1i21FBBB1VkGfI/edit?tab=t.0";
const J = { data: null, q: "", year: store.get("jrYear", "all"), stock: "", order: store.get("jrOrder", "new"), open: new Set(), edit: null };
const WD = "일월화수목금토";
const BEFORE = 3, AFTER = 7; // 일기 앞뒤 매매를 볼 범위(일)

// 일기에서 자주 쓰는 줄임말 → 표시 이름
const ALIAS = {
  삼중: "삼성중공업", 현미포: "HD현대미포", 미포조선: "HD현대미포", 하이닉스: "SK하이닉스", 플루언스: "FLNC", 팔란티어: "PLTR",
  킨더모건: "KMI", "킨더 모건": "KMI", 아크록: "AROC", 에이알엠: "ARM", 램리서치: "Lam", "램 리서치": "Lam", 서던코퍼: "SCCO", "서던 코퍼": "SCCO",
  엑시트론: "Aixtron", 아익스트론: "Aixtron", 에센피: "에스앤에스텍", 지엔씨: "지엔씨에너지", 한카: "한국카본", 가스공사: "한국가스공사", "가스 공사": "한국가스공사",
};

const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const wd = (d) => WD[new Date(d + "T00:00:00Z").getUTCDay()];
const canon = (t) => (/^[A-Z]{2,5}$/.test(t.c) ? t.c : t.n); // 미국은 티커, 국내는 종목명

/** 받은 데이터 → 종목 찾기 준비 */
function prepare(d) {
  const tradeName = new Map(); // 체결 기록의 긴 이름(에이알엠 홀딩스(ADR)) → 표시 이름(ARM)
  for (const t of d.trades) tradeName.set(t.n, canon(t));
  const look = new Map(); // 찾을 낱말 → 표시 이름
  for (const n of d.names) look.set(n, tradeName.get(n) || n);
  for (const [a, n] of Object.entries(ALIAS)) look.set(a, n);
  const keys = [...look.keys()].filter((k) => k.length >= 2).sort((a, b) => b.length - a.length);
  const latin = keys.filter((k) => /^[A-Za-z][A-Za-z .&-]*$/.test(k));
  const latinRe = latin.length ? new RegExp(`(?<![A-Za-z])(${latin.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![A-Za-z])`, "g") : null;
  const hangul = keys.filter((k) => !latin.includes(k));
  for (const e of d.entries) {
    const found = new Set();
    for (const k of hangul) if (e.본문.includes(k)) found.add(look.get(k));
    if (latinRe) for (const m of e.본문.matchAll(latinRe)) found.add(look.get(m[1]));
    for (const t of e.종목.split(",").map((x) => x.trim()).filter(Boolean)) found.add(look.get(t) || t);
    e.tags = [...found];
    e.near = d.trades.filter((t) => t.d >= addDays(e.날짜, -BEFORE) && t.d <= addDays(e.날짜, AFTER));
  }
  d.tradeCanon = new Map(d.trades.map((t) => [t, canon(t)]));
  return d;
}

export async function renderJournal(v) {
  const tok = v.dataset.tok;
  if (!J.data) {
    v.innerHTML = `<div class="skeleton">일기 불러오는 중…</div>`;
    try { J.data = prepare(await api("/api/journal")); } catch (e) { v.innerHTML = `<div class="notice err">${esc(e.message)}</div>`; return; }
    if (v.dataset.tok !== tok) return;
  }
  draw(v);
}

function draw(v) {
  const d = J.data, E = d.entries;
  const years = [...new Set(E.map((e) => e.날짜.slice(0, 4)))].sort().reverse();
  const inYear = (e) => J.year === "all" || e.날짜.startsWith(J.year);
  const q = J.q.trim().toLowerCase();
  const shown = E.filter((e) => inYear(e) && (!J.stock || e.tags.includes(J.stock)) && (!q || e.본문.toLowerCase().includes(q)));
  if (J.order === "new") shown.reverse();
  // 많이 나온 종목 칩
  const cnt = new Map();
  for (const e of E) if (inYear(e)) for (const t of e.tags) cnt.set(t, (cnt.get(t) || 0) + 1);
  const top = [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24);
  if (J.stock && !cnt.has(J.stock)) top.push([J.stock, 0]);

  let lastMonth = "", list = "";
  for (const e of shown) {
    const mo = e.날짜.slice(0, 7);
    if (mo !== lastMonth) { list += `<h3 class="jr-month">${mo.slice(0, 4)}년 ${+mo.slice(5)}월</h3>`; lastMonth = mo; }
    list += J.edit === e.id ? editor(e) : card(e, q);
  }

  v.innerHTML = `
    <div class="section">
      <div class="jr-top">
        <div class="seg" id="jrYear">${["all", ...years].map((y) => `<button data-y="${y}" aria-pressed="${J.year === y}">${y === "all" ? "전체" : y + "년"}</button>`).join("")}</div>
        <input class="jr-search" id="jrQ" type="search" placeholder="일기 내용 검색" value="${esc(J.q)}">
        <div class="seg" id="jrOrder"><button data-o="new" aria-pressed="${J.order === "new"}">최근 순</button><button data-o="old" aria-pressed="${J.order === "old"}">오래된 순</button></div>
        <button class="btn primary sm" id="jrNew">새 일기</button>
      </div>
      ${top.length ? `<div class="pick-row" style="margin-top:12px"><span class="pick-label">종목</span><div class="chips">
        <button class="chip" data-s="" aria-pressed="${!J.stock}">전체</button>
        ${top.map(([n, c]) => `<button class="chip" data-s="${esc(n)}" aria-pressed="${J.stock === n}">${esc(n)} <small>${c}</small></button>`).join("")}</div></div>` : ""}
      <p class="caption">${shown.length}개 보는 중 · 전체 ${E.length}개 (${E[0]?.날짜 || "-"} ~ ${E.at(-1)?.날짜 || "-"}) · 카드 아래는 일기 날짜 ${BEFORE}일 전 ~ ${AFTER}일 뒤의 실제 체결(메리츠)이에요.</p>
    </div>
    ${J.edit === "new" ? editor(null) : ""}
    <div class="jr-list">${list || `<div class="empty">조건에 맞는 일기가 없어요</div>`}</div>`;
  bind(v);
}

/** 본문: 줄바꿈 유지, 링크, [이미지] 자리, 검색어 강조 */
function bodyHtml(text, q) {
  let h = esc(text);
  h = h.replace(/https?:\/\/[^\s<]+/g, (u) => { let label = u.replace(/^https?:\/\/(www\.)?/, ""); if (label.length > 48) label = label.slice(0, 46) + "…"; return `<a href="${u}" target="_blank" rel="noopener">${label}</a>`; });
  h = h.replace(/\[이미지\]/g, `<a class="jr-img" href="${DOC_URL}" target="_blank" rel="noopener">이미지 · 원문에서 보기</a>`);
  if (q) { const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![^<]*>)`, "gi"); h = h.replace(re, "<mark>$1</mark>"); }
  return h;
}

function card(e, q) {
  const long = e.본문.length > 520 || e.본문.split("\n").length > 9;
  const open = J.open.has(e.id) || !!q;
  const text = long && !open ? cut(e.본문) : e.본문;
  const near = e.near;
  const tagSet = new Set(e.tags);
  // 일기에 나온 종목의 매매를 먼저
  const sorted = [...near].sort((a, b) => (tagSet.has(J.data.tradeCanon.get(b)) - tagSet.has(J.data.tradeCanon.get(a))) || (a.d < b.d ? -1 : 1));
  const show = sorted.slice(0, 8);
  return `<article class="card jr-card" data-id="${esc(e.id)}">
    <header class="jr-head">
      <div><b class="jr-date">${e.날짜}</b> <span class="muted">(${wd(e.날짜)})</span>${e.출처 === "직접" ? ` <span class="g-word">직접 씀</span>` : ""}</div>
      <div class="jr-act"><button class="btn sm ghost" data-edit="${esc(e.id)}">고치기</button></div>
    </header>
    ${e.tags.length ? `<div class="jr-tags">${e.tags.map((t) => `<button class="jr-tag" data-s="${esc(t)}">${esc(t)}</button>`).join("")}</div>` : ""}
    <div class="jr-body">${bodyHtml(text, q)}</div>
    ${long ? `<button class="jr-more" data-more="${esc(e.id)}">${open ? "접기" : "더 보기"}</button>` : ""}
    ${show.length ? `<div class="jr-trades"><div class="jr-trades-h">그 무렵 매매 <span class="muted">${addDays(e.날짜, -BEFORE).slice(5)} ~ ${addDays(e.날짜, AFTER).slice(5)}</span></div>
      ${show.map((t) => { const c = J.data.tradeCanon.get(t); const dd = Math.round((Date.parse(t.d) - Date.parse(e.날짜)) / 864e5);
        return `<div class="jr-trade${tagSet.has(c) ? " hit" : ""}"><span class="${t.s === "매수" ? "up" : "down"}">${t.s}</span> ${esc(c)} ${fmt.qty(t.q)}주 @ ${fmt.price(t.px, t.ccy)}${t.ccy !== "KRW" ? " " + esc(t.ccy) : ""} <span class="muted">${dd === 0 ? "같은 날" : dd > 0 ? `${dd}일 뒤` : `${-dd}일 전`}</span></div>`; }).join("")}
      ${near.length > show.length ? `<div class="muted">외 ${near.length - show.length}건</div>` : ""}</div>` : ""}
  </article>`;
}
const cut = (s) => { const lines = s.split("\n").slice(0, 9).join("\n"); return (lines.length > 520 ? lines.slice(0, 520) : lines).replace(/\s+$/, "") + " …"; };

function editor(e) {
  const isNew = !e;
  return `<article class="card jr-card jr-edit" data-id="${isNew ? "" : esc(e.id)}">
    <div class="jr-edit-row">
      <label class="field">날짜<input type="date" id="jrDate" value="${isNew ? J.data.today : e.날짜}"></label>
      <label class="field grow">종목 <small>쉼표로 구분 · 비워 두면 본문에서 자동으로 찾아요</small><input id="jrTags" value="${isNew ? "" : esc(e.종목)}" placeholder="예: FLNC, 에스앤에스텍"></label>
    </div>
    <textarea id="jrText" rows="${isNew ? 10 : Math.min(30, Math.max(8, e.본문.split("\n").length + 2))}" placeholder="왜 사고 왜 파는지, 무엇을 보고 있는지, 틀리면 어떻게 할지">${isNew ? "" : esc(e.본문)}</textarea>
    <div class="jr-edit-btns">
      <button class="btn primary sm" id="jrSave">${isNew ? "저장" : "고친 내용 저장"}</button>
      <button class="btn sm" id="jrCancel">취소</button>
      ${isNew ? "" : `<button class="btn sm danger" id="jrDel" style="margin-left:auto">지우기</button>`}
    </div>
    ${!isNew && e.출처 && e.출처 !== "직접" ? `<p class="caption">${esc(e.출처)}에서 옮겨 온 일기예요. 여기서 고쳐도 구글 문서는 그대로예요.</p>` : ""}
  </article>`;
}

function bind(v) {
  const redraw = () => draw(v);
  v.querySelectorAll("#jrYear [data-y]").forEach((b) => b.addEventListener("click", () => { J.year = b.dataset.y; store.set("jrYear", J.year); redraw(); }));
  v.querySelectorAll("#jrOrder [data-o]").forEach((b) => b.addEventListener("click", () => { J.order = b.dataset.o; store.set("jrOrder", J.order); redraw(); }));
  v.querySelectorAll("[data-s]").forEach((b) => b.addEventListener("click", () => { J.stock = J.stock === b.dataset.s ? "" : b.dataset.s; redraw(); window.scrollTo({ top: 0, behavior: "smooth" }); }));
  v.querySelectorAll("[data-more]").forEach((b) => b.addEventListener("click", () => { const id = b.dataset.more; J.open.has(id) ? J.open.delete(id) : J.open.add(id); redraw(); }));
  v.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => { J.edit = b.dataset.edit; redraw(); }));
  const qi = v.querySelector("#jrQ");
  let tm;
  qi?.addEventListener("input", () => { clearTimeout(tm); tm = setTimeout(() => { J.q = qi.value; const pos = qi.selectionStart; redraw(); const n = v.querySelector("#jrQ"); n.focus(); n.setSelectionRange(pos, pos); }, 250); });
  v.querySelector("#jrNew")?.addEventListener("click", () => { J.edit = "new"; redraw(); v.querySelector("#jrText")?.focus(); });
  v.querySelector("#jrCancel")?.addEventListener("click", () => { J.edit = null; redraw(); });
  v.querySelector("#jrSave")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget; btn.disabled = true;
    const body = { 날짜: v.querySelector("#jrDate").value, 본문: v.querySelector("#jrText").value, 종목: v.querySelector("#jrTags").value };
    try {
      if (J.edit === "new") await api("/api/journal", { method: "POST", body: JSON.stringify(body) });
      else await api("/api/journal", { method: "PUT", body: JSON.stringify({ ...body, id: J.edit }) });
      toast("저장했어요");
      J.edit = null; J.data = prepare(await api("/api/journal")); redraw();
    } catch (e) { toast(e.message, "err"); btn.disabled = false; }
  });
  v.querySelector("#jrDel")?.addEventListener("click", async (ev) => {
    if (!confirm("이 일기를 지울까요? 시트에서도 지워져요.")) return;
    const btn = ev.currentTarget; btn.disabled = true;
    try {
      await api(`/api/journal?id=${encodeURIComponent(J.edit)}`, { method: "DELETE" });
      toast("지웠어요");
      J.edit = null; J.data = prepare(await api("/api/journal")); redraw();
    } catch (e) { toast(e.message, "err"); btn.disabled = false; }
  });
}
