// 일기 탭: 책장을 넘기듯 날짜 하나 = 한 장. 글이 길면 그 장 안에서 쪽이 나뉜다(다단 열로 자르기).
// ← → 키 · 화면 밀기 · 아래 버튼으로 넘긴다. 일기 끝에는 그 무렵 실제 체결(메리츠)을 붙여 생각과 행동을 같이 본다.
// 처음 170개는 구글 문서 '일기s > 투자 일기' 탭에서 옮긴 것(사진 46장 포함). 이후엔 여기서 쓰고 고친다.
import { esc, fmt, api, store } from "./util.js";
import { toast } from "./edit.js";

const J = { data: null, q: "", stock: "", pos: store.get("jrPos", null), page: 0, pages: 1, step: 0, edit: null, list: [] };
const WD = "일월화수목금토";
const BEFORE = 3, AFTER = 7; // 일기 앞뒤 매매를 볼 범위(일)
const GAP = 64; // 쪽 사이 간격(px)

// 일기에서 자주 쓰는 줄임말 → 표시 이름
const ALIAS = {
  삼중: "삼성중공업", 현미포: "HD현대미포", 미포조선: "HD현대미포", 하이닉스: "SK하이닉스", 플루언스: "FLNC", 팔란티어: "PLTR",
  킨더모건: "KMI", "킨더 모건": "KMI", 아크록: "AROC", 에이알엠: "ARM", 램리서치: "Lam", "램 리서치": "Lam", 서던코퍼: "SCCO", "서던 코퍼": "SCCO",
  엑시트론: "Aixtron", 아익스트론: "Aixtron", 에센피: "에스앤에스텍", 지엔씨: "지엔씨에너지", 한카: "한국카본", 가스공사: "한국가스공사", "가스 공사": "한국가스공사",
};

const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const wd = (d) => WD[new Date(d + "T00:00:00Z").getUTCDay()];
const canon = (t) => (/^[A-Z]{2,5}$/.test(t.c) ? t.c : t.n); // 미국은 티커, 국내는 종목명
const imgUrl = (k) => `/api/journal/img/${encodeURIComponent(k)}`;

/** 받은 데이터 → 종목 찾기 · 그 무렵 매매 준비 */
function prepare(d) {
  const tradeName = new Map();
  for (const t of d.trades) tradeName.set(t.n, canon(t));
  const look = new Map();
  for (const n of d.names) look.set(n, tradeName.get(n) || n);
  for (const [a, n] of Object.entries(ALIAS)) look.set(a, n);
  const keys = [...look.keys()].filter((k) => k.length >= 2).sort((a, b) => b.length - a.length);
  const latin = keys.filter((k) => /^[A-Za-z][A-Za-z .&-]*$/.test(k));
  const latinRe = latin.length ? new RegExp(`(?<![A-Za-z])(${latin.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![A-Za-z])`, "g") : null;
  const hangul = keys.filter((k) => !latin.includes(k));
  for (const e of d.entries) {
    const text = e.본문.replace(/\[\[img:[^\]]+\]\]/g, "");
    const found = new Set();
    for (const k of hangul) if (text.includes(k)) found.add(look.get(k));
    if (latinRe) for (const m of text.matchAll(latinRe)) found.add(look.get(m[1]));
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
    v.innerHTML = `<div class="skeleton">일기장 펼치는 중…</div>`;
    try { J.data = prepare(await api("/api/journal")); } catch (e) { v.innerHTML = `<div class="notice err">${esc(e.message)}</div>`; return; }
    if (v.dataset.tok !== tok) return;
  }
  ensureFont();
  shell(v);
}

function ensureFont() {
  if (document.getElementById("jrFont")) return;
  const l = document.createElement("link");
  l.id = "jrFont"; l.rel = "stylesheet";
  l.href = "https://fonts.googleapis.com/css2?family=Gowun+Batang:wght@400;700&display=swap";
  document.head.appendChild(l);
}

/** 지금 필터(검색·종목)에 맞는 장 목록 (오래된 → 최근) */
function filtered() {
  const q = J.q.trim().toLowerCase();
  return J.data.entries.filter((e) => (!J.stock || e.tags.includes(J.stock)) && (!q || e.본문.toLowerCase().includes(q)));
}
function curIndex() {
  const L = J.list;
  if (!L.length) return -1;
  const i = L.findIndex((e) => e.id === J.pos);
  return i >= 0 ? i : L.length - 1; // 처음이면 가장 최근 장
}

function shell(v) {
  const E = J.data.entries;
  J.list = filtered();
  const cnt = new Map();
  for (const e of E) for (const t of e.tags) cnt.set(t, (cnt.get(t) || 0) + 1);
  const stocks = [...cnt.entries()].sort((a, b) => b[1] - a[1]);
  v.innerHTML = `
    <div class="jr-bar">
      <button class="btn sm" id="jrToc">목차</button>
      <input class="jr-search" id="jrQ" type="search" placeholder="일기 내용 검색" value="${esc(J.q)}">
      <select class="jr-select" id="jrStock" aria-label="종목으로 거르기">
        <option value="">모든 종목</option>
        ${stocks.map(([n, c]) => `<option value="${esc(n)}" ${J.stock === n ? "selected" : ""}>${esc(n)} (${c})</option>`).join("")}
      </select>
      <button class="btn primary sm" id="jrNew">새 일기</button>
    </div>
    <div id="jrStage"></div>
    <dialog class="jr-dialog" id="jrTocDlg"></dialog>
    <dialog class="jr-dialog jr-imgdlg" id="jrImgDlg"><img alt=""><form method="dialog"><button class="btn sm">닫기</button></form></dialog>`;
  bindBar(v);
  J.edit ? drawEditor(v) : drawBook(v);
}

// ---------- 책 ----------
function drawBook(v, dir = 0, atEnd = false) {
  const st = v.querySelector("#jrStage");
  const L = J.list, i = curIndex();
  if (i < 0) { st.innerHTML = `<div class="jr-book"><div class="jr-empty">조건에 맞는 일기가 없어요</div></div>`; return; }
  const e = L[i];
  J.pos = e.id; store.set("jrPos", J.pos);
  st.innerHTML = `
    <div class="jr-book">
      <header class="jr-book-h">
        <div class="jr-when"><b>${e.날짜.slice(0, 4)}년 ${+e.날짜.slice(5, 7)}월 ${+e.날짜.slice(8)}일</b> <span>${wd(e.날짜)}요일</span></div>
        <div class="jr-book-act">${e.출처 === "직접" ? `<span class="g-word">직접 씀</span>` : ""}<button class="btn sm ghost" id="jrEdit">고치기</button></div>
      </header>
      ${e.tags.length ? `<div class="jr-tags">${e.tags.map((t) => `<button class="jr-tag" data-s="${esc(t)}" aria-pressed="${J.stock === t}">${esc(t)}</button>`).join("")}</div>` : ""}
      <div class="jr-viewport" id="jrView"><div class="jr-page${dir ? (dir > 0 ? " turn-next" : " turn-prev") : ""}" id="jrPage"><div class="jr-prose" id="jrProse">${proseHtml(e)}</div></div></div>
      <footer class="jr-book-f">
        <button class="jr-turn" id="jrPrev" aria-label="앞 장">‹</button>
        <div class="jr-where"><span id="jrWhere"></span><div class="jr-track"><span style="width:${((i + 1) / L.length) * 100}%"></span></div></div>
        <button class="jr-turn" id="jrNext" aria-label="다음 장">›</button>
      </footer>
    </div>
    <p class="caption">← → 키나 화면을 옆으로 밀어서 넘겨요. 글이 길면 한 장 안에서 쪽이 나뉘어요. 끝에는 일기 날짜 ${BEFORE}일 전 ~ ${AFTER}일 뒤의 실제 체결(메리츠)이 붙어요.</p>`;
  layout(atEnd);
  // 사진이 늦게 뜨면 쪽 수가 바뀌니 다시 잰다
  st.querySelectorAll(".jr-prose img").forEach((img) => { if (!img.complete) img.addEventListener("load", () => layout(false, true), { once: true }); });
  st.querySelector("#jrPrev").onclick = () => turn(v, -1);
  st.querySelector("#jrNext").onclick = () => turn(v, 1);
  st.querySelector("#jrEdit").onclick = () => { J.edit = e.id; drawEditor(v); };
  st.querySelectorAll(".jr-tag").forEach((b) => b.addEventListener("click", () => { J.stock = J.stock === b.dataset.s ? "" : b.dataset.s; const sel = v.querySelector("#jrStock"); if (sel) sel.value = J.stock; refilter(v); }));
  st.querySelectorAll(".jr-prose img").forEach((img) => img.addEventListener("click", () => { const d = v.querySelector("#jrImgDlg"); d.querySelector("img").src = img.src; d.showModal(); }));
  // 손가락으로 밀기
  const view = st.querySelector("#jrView");
  let t0 = null;
  view.addEventListener("touchstart", (ev) => { t0 = ev.touches.length === 1 ? { x: ev.touches[0].clientX, y: ev.touches[0].clientY } : null; }, { passive: true });
  view.addEventListener("touchend", (ev) => {
    if (!t0 || !ev.changedTouches.length) return;
    const dx = ev.changedTouches[0].clientX - t0.x, dy = ev.changedTouches[0].clientY - t0.y; t0 = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && getSelection().isCollapsed) turn(v, dx < 0 ? 1 : -1);
  }, { passive: true });
}

/** 다단 열로 쪽 나누기 (sai-library 와 같은 방식) */
function layout(atEnd, keep) {
  const view = document.getElementById("jrView"), prose = document.getElementById("jrProse");
  if (!view || !prose) return;
  const w = view.clientWidth;
  J.step = w + GAP;
  prose.style.transition = "none"; // 재는 동안엔 움직이지 않게
  prose.style.setProperty("--col", `${w}px`);
  prose.style.transform = "none";
  J.pages = Math.max(1, Math.round((prose.scrollWidth + GAP) / J.step));
  J.page = keep ? Math.min(J.page, J.pages - 1) : atEnd ? J.pages - 1 : 0;
  prose.style.transform = `translateX(${-J.page * J.step}px)`;
  void prose.offsetWidth; prose.style.transition = "";
  where();
}
function where() {
  const el = document.getElementById("jrWhere");
  if (!el) return;
  const i = curIndex(), L = J.list;
  el.textContent = `${i + 1} / ${L.length}장${J.pages > 1 ? ` · ${J.page + 1} / ${J.pages}쪽` : ""}`;
  document.getElementById("jrPrev").disabled = i <= 0 && J.page <= 0;
  document.getElementById("jrNext").disabled = i >= L.length - 1 && J.page >= J.pages - 1;
}

function turn(v, dir) {
  if (J.edit) return;
  const prose = document.getElementById("jrProse");
  if (!prose) return;
  const np = J.page + dir;
  if (np >= 0 && np < J.pages) {
    J.page = np;
    prose.style.transform = `translateX(${-J.page * J.step}px)`;
    flip(dir); where(); return;
  }
  const i = curIndex(), ni = i + dir;
  if (ni < 0 || ni >= J.list.length) return;
  J.pos = J.list[ni].id;
  drawBook(v, dir, dir < 0); // 앞 장으로 가면 그 장의 마지막 쪽부터
}
/** 넘기는 느낌: 종이가 접혔다 펴지는 짧은 움직임 */
function flip(dir) {
  const pg = document.getElementById("jrPage");
  if (!pg) return;
  pg.classList.remove("turn-next", "turn-prev");
  void pg.offsetWidth;
  pg.classList.add(dir > 0 ? "turn-next" : "turn-prev");
}

/** 본문: 줄바꿈 유지, 링크, 사진, 검색어 강조 + 끝에 그 무렵 매매 */
function proseHtml(e) {
  const q = J.q.trim();
  const parts = e.본문.split(/(\[\[img:[A-Za-z0-9-]+\]\]|\[이미지\])/);
  let h = "";
  for (const part of parts) {
    const m = part.match(/^\[\[img:([A-Za-z0-9-]+)\]\]$/);
    if (m) { h += `<figure class="jr-fig"><img src="${imgUrl(m[1])}" alt="일기 사진" loading="lazy"></figure>`; continue; }
    if (part === "[이미지]") { h += `<span class="jr-noimg">사진 (원문에만 있음)</span>`; continue; }
    let t = esc(part);
    t = t.replace(/https?:\/\/[^\s<]+/g, (u) => { let label = u.replace(/^https?:\/\/(www\.)?/, ""); if (label.length > 44) label = label.slice(0, 42) + "…"; return `<a href="${u}" target="_blank" rel="noopener">${label}</a>`; });
    if (q) { const re = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![^<]*>)`, "gi"); t = t.replace(re, "<mark>$1</mark>"); }
    h += t.split(/\n{2,}/).map((para) => (para.trim() ? `<p>${para.replace(/\n/g, "<br>")}</p>` : "")).join("");
  }
  const near = e.near, tagSet = new Set(e.tags), C = J.data.tradeCanon;
  if (near.length) {
    const sorted = [...near].sort((a, b) => (tagSet.has(C.get(b)) - tagSet.has(C.get(a))) || (a.d < b.d ? -1 : 1));
    h += `<section class="jr-trades"><h4>그 무렵 매매 <span>${addDays(e.날짜, -BEFORE).slice(5)} ~ ${addDays(e.날짜, AFTER).slice(5)}</span></h4>
      ${sorted.map((t) => { const c = C.get(t); const dd = Math.round((Date.parse(t.d) - Date.parse(e.날짜)) / 864e5);
        return `<div class="jr-trade${tagSet.has(c) ? " hit" : ""}"><span class="${t.s === "매수" ? "up" : "down"}">${t.s}</span> ${esc(c)} ${fmt.qty(t.q)}주 @ ${fmt.price(t.px, t.ccy)}${t.ccy !== "KRW" ? " " + esc(t.ccy) : ""} <small>${dd === 0 ? "같은 날" : dd > 0 ? `${dd}일 뒤` : `${-dd}일 전`}</small></div>`; }).join("")}</section>`;
  }
  return h || `<p class="muted">(빈 일기)</p>`;
}

// ---------- 목차 ----------
function openToc(v) {
  const d = v.querySelector("#jrTocDlg");
  const L = J.list, cur = J.pos;
  let html = `<div class="jr-dlg-top"><h3>목차 <small>${L.length}장${J.q || J.stock ? " · 거른 결과" : ""}</small></h3><form method="dialog"><button class="btn sm">닫기</button></form></div><div class="jr-toc">`;
  let ym = "";
  for (let i = L.length - 1; i >= 0; i--) { // 최근 것부터
    const e = L[i], m = e.날짜.slice(0, 7);
    if (m !== ym) { html += `<div class="jr-toc-m">${m.slice(0, 4)}년 ${+m.slice(5)}월</div>`; ym = m; }
    const first = e.본문.replace(/\[\[img:[^\]]+\]\]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
    html += `<button class="jr-toc-i${e.id === cur ? " cur" : ""}" data-go="${esc(e.id)}"><b>${+e.날짜.slice(8)}일 (${wd(e.날짜)})</b><span>${esc(first)}</span></button>`;
  }
  d.innerHTML = html + `</div>`;
  d.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => { J.pos = b.dataset.go; d.close(); drawBook(v, 1); }));
  d.showModal();
  d.querySelector(".jr-toc-i.cur")?.scrollIntoView({ block: "center" });
}

// ---------- 위쪽 막대 ----------
function refilter(v) {
  J.list = filtered();
  if (!J.list.some((e) => e.id === J.pos)) J.pos = J.list.length ? J.list[J.list.length - 1].id : null;
  drawBook(v);
}
function bindBar(v) {
  v.querySelector("#jrToc").onclick = () => openToc(v);
  v.querySelector("#jrNew").onclick = () => { J.edit = "new"; drawEditor(v); };
  v.querySelector("#jrStock").onchange = (ev) => { J.stock = ev.target.value; refilter(v); };
  const qi = v.querySelector("#jrQ");
  let tm;
  qi.addEventListener("input", () => { clearTimeout(tm); tm = setTimeout(() => { J.q = qi.value; if (!J.edit) refilter(v); }, 250); });
  // 키보드: 일기 탭이 떠 있고 글을 쓰는 중이 아닐 때만
  if (!window.__jrKey) {
    window.__jrKey = true;
    document.addEventListener("keydown", (ev) => {
      const vv = document.getElementById("view");
      if (!document.getElementById("jrStage") || J.edit) return;
      if (ev.target.closest?.("input, textarea, select, [contenteditable], dialog")) return;
      if (ev.key === "ArrowRight") { ev.preventDefault(); turn(vv, 1); }
      else if (ev.key === "ArrowLeft") { ev.preventDefault(); turn(vv, -1); }
    });
    let rt;
    window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { if (document.getElementById("jrView")) layout(false, true); }, 150); });
  }
}

// ---------- 쓰기 · 고치기 ----------
function drawEditor(v) {
  const st = v.querySelector("#jrStage");
  const isNew = J.edit === "new";
  const e = isNew ? null : J.data.entries.find((x) => x.id === J.edit);
  if (!isNew && !e) { J.edit = null; drawBook(v); return; }
  st.innerHTML = `
    <div class="jr-book jr-editor">
      <div class="jr-edit-row">
        <label class="field">날짜<input type="date" id="jrDate" value="${isNew ? J.data.today : e.날짜}"></label>
        <label class="field grow">종목 <small>쉼표로 구분 · 비워 두면 본문에서 찾아요</small><input id="jrTags" value="${isNew ? "" : esc(e.종목)}" placeholder="예: FLNC, 에스앤에스텍"></label>
      </div>
      <textarea id="jrText" class="jr-ta" placeholder="왜 사고 왜 파는지, 무엇을 보고 있는지, 틀리면 어떻게 할지">${isNew ? "" : esc(e.본문)}</textarea>
      <div class="jr-thumbs" id="jrThumbs"></div>
      <div class="jr-edit-btns">
        <label class="btn sm" for="jrFile">사진 넣기</label><input type="file" id="jrFile" accept="image/*" multiple hidden>
        <span class="muted jr-hint">사진은 붙여넣기(Ctrl+V)나 끌어다 놓기로도 돼요</span>
        <span style="flex:1"></span>
        ${isNew ? "" : `<button class="btn sm danger" id="jrDel">지우기</button>`}
        <button class="btn sm" id="jrCancel">취소</button>
        <button class="btn primary sm" id="jrSave">${isNew ? "저장" : "고친 내용 저장"}</button>
      </div>
      ${!isNew && e.출처 && e.출처 !== "직접" ? `<p class="caption">${esc(e.출처)}에서 옮겨 온 일기예요. 여기서 고쳐도 구글 문서는 그대로예요.</p>` : ""}
    </div>`;
  const ta = st.querySelector("#jrText");
  const thumbs = () => {
    const keys = [...ta.value.matchAll(/\[\[img:([A-Za-z0-9-]+)\]\]/g)].map((m) => m[1]);
    st.querySelector("#jrThumbs").innerHTML = keys.map((k) => `<img src="${imgUrl(k)}" alt="" title="[[img:${esc(k)}]]">`).join("");
  };
  thumbs(); ta.addEventListener("input", thumbs);
  const addFiles = async (files) => {
    for (const f of [...files].filter((x) => x.type.startsWith("image/"))) {
      try {
        toast("사진 올리는 중…");
        const { blob, w, h } = await shrink(f);
        const r = await fetch(`/api/journal/img?w=${w}&h=${h}`, { method: "POST", credentials: "same-origin", headers: { "content-type": blob.type }, body: blob });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `오류 ${r.status}`);
        insertAtCursor(ta, `\n[[img:${j.key}]]\n`); thumbs();
      } catch (err) { toast(err.message, "err"); }
    }
  };
  st.querySelector("#jrFile").onchange = (ev) => { addFiles(ev.target.files); ev.target.value = ""; };
  ta.addEventListener("paste", (ev) => { const fs = [...(ev.clipboardData?.files || [])]; if (fs.length) { ev.preventDefault(); addFiles(fs); } });
  ta.addEventListener("dragover", (ev) => ev.preventDefault());
  ta.addEventListener("drop", (ev) => { const fs = [...(ev.dataTransfer?.files || [])]; if (fs.length) { ev.preventDefault(); addFiles(fs); } });
  st.querySelector("#jrCancel").onclick = () => { J.edit = null; drawBook(v); };
  st.querySelector("#jrSave").onclick = async (ev) => {
    const btn = ev.currentTarget; btn.disabled = true;
    const body = { 날짜: st.querySelector("#jrDate").value, 본문: ta.value, 종목: st.querySelector("#jrTags").value };
    try {
      const r = isNew ? await api("/api/journal", { method: "POST", body: JSON.stringify(body) })
        : await api("/api/journal", { method: "PUT", body: JSON.stringify({ ...body, id: J.edit }) });
      toast("저장했어요");
      J.edit = null; J.pos = r.entry?.id || J.pos;
      J.data = prepare(await api("/api/journal")); shell(v);
    } catch (err) { toast(err.message, "err"); btn.disabled = false; }
  };
  st.querySelector("#jrDel")?.addEventListener("click", async (ev) => {
    if (!confirm("이 일기를 지울까요? 시트에서도 지워져요.")) return;
    const btn = ev.currentTarget; btn.disabled = true;
    try {
      await api(`/api/journal?id=${encodeURIComponent(J.edit)}`, { method: "DELETE" });
      toast("지웠어요");
      J.edit = null; J.data = prepare(await api("/api/journal")); shell(v);
    } catch (err) { toast(err.message, "err"); btn.disabled = false; }
  });
  ta.focus();
}
function insertAtCursor(ta, text) {
  const s = ta.selectionStart ?? ta.value.length, e = ta.selectionEnd ?? s;
  ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
  ta.selectionStart = ta.selectionEnd = s + text.length;
}
/** 긴 변 1600px · JPEG 0.85 로 줄이기 (용량 아끼기) */
async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); g.drawImage(bmp, 0, 0, w, h);
  const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
  return { blob, w, h };
}
