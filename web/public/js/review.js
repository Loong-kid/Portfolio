// 매매 복기 탭: 체결 기록(시트 trades) → 타점 그래프 · 연도별 성과 · 종목별 · 보유 기간별 · 타이밍 · 매매 목록.
// 선입선출로 매도 한 건을 "매매 하나"로 본다. 같은 날 팔고 바로 다시 산 건(세금용 교체)은 성과 집계에서 뺀다.
import { esc, isNum, fmt, api, store } from "./util.js";
import { lineChart } from "./charts.js";
import { toast } from "./edit.js";

const R = { year: store.get("rvYear", "2026"), shiftSort: store.get("rvShiftSort", "amt"), code: store.get("rvCode", ""), swaps: store.get("rvSwaps", false), data: null, nav: null, bars: {} };
const UP = "var(--up)", DOWN = "var(--down)";
const pct = (x, d = 1) => (isNum(x) ? `${x >= 0 ? "+" : ""}${(x * 100).toFixed(d)}%` : "-");
const cls = (x) => (isNum(x) ? (x > 0 ? "up" : x < 0 ? "down" : "") : "");
const money = (x, ccy) => (!isNum(x) ? "-" : ccy === "KRW" ? fmt.krw(x) : `${x < 0 ? "-" : ""}$${Math.abs(Math.round(x)).toLocaleString("ko-KR")}`);
const avg = (a) => { a = a.filter(isNum); return a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN; };
const median = (a) => { a = a.filter(isNum).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : NaN; };
const dayDiff = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;

// ---------- 선입선출 ----------
function buildTrips(fills) {
  const book = new Map(), trips = [];
  for (const f of fills) {
    const k = `${f.시장}:${f.코드}`;
    const lots = book.get(k) || [];
    book.set(k, lots);
    if (f.매매 === "매수") { lots.push({ d: f.장날짜, qty: f.수량, px: f.단가 }); continue; }
    let left = f.수량, basis = 0, matched = 0, wdays = 0;
    while (left > 1e-9 && lots.length) {
      const l = lots[0], take = Math.min(l.qty, left);
      basis += take * l.px; matched += take; wdays += take * dayDiff(l.d, f.장날짜);
      l.qty -= take; left -= take;
      if (l.qty <= 1e-9) lots.shift();
    }
    const avgIn = matched ? basis / matched : NaN;
    trips.push({ f, matched, avgIn, pnl: matched ? matched * (f.단가 - avgIn) - (f.비용 || 0) : NaN, ret: matched ? f.단가 / avgIn - 1 : NaN, days: matched ? wdays / matched : NaN });
  }
  // 세금용 교체: 같은 종목을 팔고 3일 안에 판 수량의 90% 이상을 다시 산 경우
  for (const t of trips) {
    const rebuy = fills
      .filter((g) => g.매매 === "매수" && g.시장 === t.f.시장 && g.코드 === t.f.코드 && g.장날짜 >= t.f.장날짜 && dayDiff(t.f.장날짜, g.장날짜) <= 3)
      .reduce((s, g) => s + g.수량, 0);
    t.swap = rebuy >= 0.9 * t.f.수량;
  }
  const open = [];
  for (const [k, lots] of book) { const q = lots.reduce((s, l) => s + l.qty, 0); if (q > 1e-9) open.push({ k, qty: q, avg: lots.reduce((s, l) => s + l.qty * l.px, 0) / q }); }
  return { trips, open };
}

const inYear = (d) => R.year === "all" || d.slice(0, 4) === R.year;

export async function renderReview(v) {
  const tok = v.dataset.tok;
  v.innerHTML = `<div class="skeleton">매매 기록 불러오는 중…</div>`;
  try {
    for (let i = 0; i < 4; i++) {
      R.data = await api("/api/review");
      if (!R.data.pending) break;
      if (v.dataset.tok !== tok) return;
      v.innerHTML = `<div class="skeleton">종목 주가 이력 받는 중… (남은 종목 ${R.data.pending}개)</div>`;
    }
    if (!R.nav) R.nav = await api("/api/nav").catch(() => null);
    if (!R.snaps) R.snaps = snapDiffs((await api("/api/review/snapshots").catch(() => ({ snaps: [] }))).snaps || []);
  } catch (e) { if (v.dataset.tok === tok) v.innerHTML = `<div class="notice err">${esc(e.message)}</div>`; return; }
  if (v.dataset.tok !== tok) return;
  draw(v);
}

function draw(v) {
  const D = R.data, fills = D.fills || [];
  if (!fills.length) {
    const bf = D.backfill;
    v.innerHTML = `<div class="empty">아직 매매 기록이 없어요.${bf && bf.kind !== "done" ? ` 메리츠 거래 기록을 처음부터 채우는 중이에요 (지금까지 ${bf.got || 0}건, 10분마다 이어서 받아요).` : " 설정 탭에 메리츠 키가 있으면 10분 안에 채워지기 시작해요."}</div>`;
    return;
  }
  const { trips, open } = buildTrips(fills);
  const years = [...new Set(fills.map((f) => f.날짜.slice(0, 4)))].sort();
  if (R.year !== "all" && !years.includes(R.year)) R.year = years[years.length - 1];

  // 종목 목록: 매매 횟수 순
  const names = new Map();
  for (const f of fills) { const k = `${f.시장}:${f.코드}`; const e = names.get(k) || { k, name: f.종목명, n: 0, yn: 0, sym: f.심볼, ccy: f.통화 }; e.n++; if (inYear(f.날짜)) e.yn++; names.set(k, e); }
  const list = [...names.values()].filter((e) => e.yn > 0).sort((a, b) => b.yn - a.yn);
  if (R.code && !names.has(R.code)) R.code = "";

  const sync = D.sync, bf = D.backfill;
  v.innerHTML = `
    <div class="section rv-top">
      <div class="seg" id="rvYear">${[...years, "all"].map((y) => `<button data-y="${y}" aria-pressed="${R.year === y}">${y === "all" ? "전체" : y + "년"}</button>`).join("")}</div>
      <label class="toggle"><input type="checkbox" id="rvSwaps" ${R.swaps ? "checked" : ""}> 세금용 교체 매매도 집계</label>
      <span class="muted rv-sync">${bf && bf.kind !== "done" ? `처음 채우는 중 (${bf.got || 0}건) · ` : ""}${sync?.at ? `마지막 동기화 ${new Date(sync.at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : "자동 동기화 꺼짐 (CSV 로 한 번 넣음)"}</span>
      <button class="btn ghost sm" id="rvSync">지금 동기화</button>
    </div>
    <div class="val-pick" style="margin-bottom:6px">
      <div class="pick-row"><span class="pick-label">종목</span><div class="chips">
        <button class="chip" data-code="" aria-pressed="${!R.code}">전체 <small>${fills.filter((f) => inYear(f.날짜)).length}</small></button>
        ${list.map((e) => `<button class="chip" data-code="${esc(e.k)}" aria-pressed="${R.code === e.k}">${esc(e.name)} <small>${e.yn}</small></button>`).join("")}
      </div></div>
    </div>
    <div class="section"><h2 id="rvChartTitle">타점</h2><div id="rvStock"></div><div class="card"><div id="rvChart"></div></div>
      <p class="caption" id="rvCap">▲ 매수 · ▼ 매도. 화살표에 마우스를 올리면 그날 체결이 나와요. 미국 체결은 한국 시간 기록을 뉴욕 날짜로 옮겨 찍었어요.</p></div>
    <div id="rvShift"></div>
    <div id="rvBody"></div>`;

  v.querySelectorAll("#rvYear [data-y]").forEach((b) => b.addEventListener("click", () => { R.year = b.dataset.y; store.set("rvYear", R.year); draw(v); }));
  v.querySelectorAll("[data-code]").forEach((b) => b.addEventListener("click", () => { R.code = b.dataset.code; store.set("rvCode", R.code); draw(v); }));
  v.querySelector("#rvSwaps").addEventListener("change", (e) => { R.swaps = e.target.checked; store.set("rvSwaps", R.swaps); draw(v); });
  v.querySelector("#rvSync").addEventListener("click", async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = "받는 중…";
    try { const r = await api("/api/review/sync", { method: "POST" }); toast(`최근 30일 체결 ${r.got ?? 0}건 확인 · 새로 ${r.added ?? 0}건`); R.data = await api("/api/review"); draw(v); }
    catch (err) { toast(err.message, "err"); b.disabled = false; b.textContent = "지금 동기화"; }
  });

  drawChart(fills, names, open);
  drawBody(fills, trips, names);
}

// ---------- 타점 그래프 ----------
async function drawChart(fills, names, open) {
  const box = document.getElementById("rvChart"), title = document.getElementById("rvChartTitle"), stockBox = document.getElementById("rvStock");
  const yf = fills.filter((f) => inYear(f.날짜) && (!R.code || `${f.시장}:${f.코드}` === R.code));
  const tipOf = (f) => `<b class="${f.매매 === "매수" ? "up" : "down"}">${f.매매}</b> ${esc(f.종목명)} ${f.수량.toLocaleString("ko-KR", { maximumFractionDigits: 4 })}주 @ ${fmt.price(f.단가, f.통화)}${f.통화 === "KRW" ? "" : ` ${f.통화}`}`;
  const legend = [{ dir: "up", color: UP, name: "매수" }, { dir: "down", color: DOWN, name: "매도" }];
  const range = (pts) => (R.year === "all" ? pts : pts.filter(([d]) => d.slice(0, 4) === R.year));

  const shiftBox = document.getElementById("rvShift");
  if (!R.code) {
    title.innerHTML = `타점 <span class="sub">총자산 위에 그날의 매수·매도 · ${R.year === "all" ? "전체 기간" : R.year + "년"} · 마우스를 올리면 그 시점 포트폴리오</span>`;
    stockBox.innerHTML = "";
    const nav = (R.nav?.nav || []).map((r) => [r.날짜, isNum(r.총자산) ? r.총자산 : r.순자산]);
    const pts = range(nav);
    if (!pts.length) { box.innerHTML = `<div class="empty">자산 추이가 없어요</div>`; return; }
    const navAt = (d) => { let y = NaN; for (const [x, v] of pts) { if (x > d) break; y = v; } return isNum(y) ? y : pts[0][1]; };
    // 같은 날 같은 방향은 하나로 묶어 툴팁에 여러 줄
    const byDay = new Map();
    for (const f of yf) { const k = `${f.장날짜}|${f.매매}`; if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(f); }
    const arrows = [...byDay.entries()].map(([k, list]) => {
      const [d, side] = k.split("|");
      return { d, y: navAt(d), dir: side === "매수" ? "up" : "down", color: side === "매수" ? UP : DOWN, tip: list.map(tipOf).join("<br>") };
    });
    // 포트폴리오 구성이 크게 바뀐 날 (스냅샷끼리 수량 변화 규모가 총자산의 10% 이상)
    const S = (R.snaps || []).filter((s) => inYear(s.d));
    const big = S.filter((s) => s.turnover >= 0.1);
    lineChart(box, {
      series: [{ name: "총자산", color: "var(--series-1)", points: pts }],
      markers: big.length ? { name: "구성이 크게 바뀐 날 (스냅샷)", color: "var(--cat-4)", tip: false, points: big.map((s) => [s.d, navAt(s.d)]) } : undefined,
      arrows, arrowLegend: legend, height: 360, yFormat: (x) => fmt.axisKrw(x), tipFormat: (x) => fmt.krw(x),
      tipExtra: (date) => snapTip(date) + unitTip(date), pinnable: true,
    });
    document.getElementById("rvCap").textContent = "▲ 매수 · ▼ 매도 · 마름모 = 스냅샷 기준 포트폴리오 구성이 크게 바뀐 날. 마우스를 올리면 그 시점 스냅샷의 종목 구성과 직전 스냅샷 대비 바뀐 수량이 나와요. 클릭하면 고정되고, 고정된 상태에서 ← → 로 하루씩 옮겨요(길게 누르면 계속, Shift 는 5칸씩).";
    renderShift(shiftBox, S);
    return;
  }
  shiftBox.innerHTML = "";

  const e = names.get(R.code);
  title.innerHTML = `${esc(e.name)} 타점 <span class="sub">${esc(e.sym)} · 체결가 위치에 화살표</span>`;
  const op = open.find((o) => o.k === R.code);
  const allF = fills.filter((f) => `${f.시장}:${f.코드}` === R.code);
  stockBox.innerHTML = `<div class="metrics" style="margin-bottom:12px">
    <div class="metric"><div class="label">매수 / 매도 (${R.year === "all" ? "전체" : R.year})</div><div class="value">${yf.filter((f) => f.매매 === "매수").length} / ${yf.filter((f) => f.매매 === "매도").length}</div><div class="delta muted">전체 기간 ${allF.length}건</div></div>
    <div class="metric"><div class="label">첫 매수 · 마지막 체결</div><div class="value" style="font-size:16px">${allF[0]?.날짜 || "-"} · ${allF[allF.length - 1]?.날짜 || "-"}</div></div>
    <div class="metric"><div class="label">지금 남은 수량 (메리츠 기록 기준)</div><div class="value">${op ? op.qty.toLocaleString("ko-KR", { maximumFractionDigits: 4 }) : "0"}</div><div class="delta muted">${op ? `선입선출 평균 ${fmt.price(op.avg, e.ccy)}` : "다 팔았어요"}</div></div>
  </div>`;
  box.innerHTML = `<div class="skeleton">주가 불러오는 중…</div>`;
  if (!R.bars[e.sym]) {
    try { R.bars[e.sym] = (await api(`/api/review/bars?sym=${encodeURIComponent(e.sym)}`)).bars; } catch (err) { box.innerHTML = `<div class="notice err">${esc(err.message)}</div>`; return; }
  }
  if (R.code !== e.k) return; // 그새 다른 종목을 고름
  const b = R.bars[e.sym] || [];
  let pts = b.map((x) => [x[0], x[3]]);
  if (R.year !== "all") {
    // 연도 앞뒤로 한 달씩 여유
    const y0 = `${R.year}-01-01`, y1 = `${R.year}-12-31`;
    pts = pts.filter(([d]) => dayDiff(d, y0) < 35 && dayDiff(y1, d) < 35);
  }
  if (!pts.length) { box.innerHTML = `<div class="empty">주가 이력이 없어요</div>`; return; }
  const arrows = yf.map((f) => ({ d: f.장날짜, y: f.단가, dir: f.매매 === "매수" ? "up" : "down", color: f.매매 === "매수" ? UP : DOWN, tip: tipOf(f) }));
  lineChart(box, { series: [{ name: "종가", color: "var(--series-1)", points: pts }], arrows, arrowLegend: legend, height: 340, yFormat: (x) => fmt.price(x, e.ccy), tipFormat: (x) => fmt.price(x, e.ccy) });
}

// ---------- 분석 ----------
function drawBody(fills, trips, names) {
  const body = document.getElementById("rvBody");
  const T = trips.filter((t) => inYear(t.f.날짜) && t.matched > 0 && (R.swaps || !t.swap) && (!R.code || `${t.f.시장}:${t.f.코드}` === R.code));
  const swapsHidden = trips.filter((t) => inYear(t.f.날짜) && t.swap && !R.swaps && (!R.code || `${t.f.시장}:${t.f.코드}` === R.code));
  const F = fills.filter((f) => inYear(f.날짜) && (!R.code || `${f.시장}:${f.코드}` === R.code));
  const label = `${R.year === "all" ? "전체 기간" : R.year + "년"}${R.code ? ` · ${names.get(R.code)?.name}` : ""}`;

  const sumBy = (list) => {
    const by = { KRW: 0, USD: 0 };
    for (const t of list) by[t.f.통화 === "KRW" ? "KRW" : "USD"] += isNum(t.pnl) ? t.pnl : 0;
    return by;
  };
  const pnlTxt = (by) => [by.KRW ? `<span class="${cls(by.KRW)}">${money(by.KRW, "KRW")}</span>` : "", by.USD ? `<span class="${cls(by.USD)}">${money(by.USD, "USD")}</span>` : ""].filter(Boolean).join(" · ") || "-";
  const wins = T.filter((t) => t.pnl > 0), loss = T.filter((t) => !(t.pnl > 0));
  const aw = avg(wins.map((t) => t.ret)), al = avg(loss.map((t) => t.ret));
  const sells = F.filter((f) => f.매매 === "매도" && f.n20 >= 15), buys = F.filter((f) => f.매매 === "매수" && f.n20 >= 15);
  const share = (a, fn) => (a.length ? `${Math.round((a.filter(fn).length / a.length) * 100)}%` : "-");

  // 월별
  const months = new Map();
  for (const f of F) { const m = f.날짜.slice(0, 7); const e = months.get(m) || { m, B: 0, S: 0, trips: [] }; e[f.매매 === "매수" ? "B" : "S"]++; months.set(m, e); }
  for (const t of T) { const m = t.f.날짜.slice(0, 7); (months.get(m) || months.set(m, { m, B: 0, S: 0, trips: [] }).get(m)).trips.push(t); }
  const mRows = [...months.values()].sort((a, b) => (a.m < b.m ? -1 : 1));

  // 종목별
  const byStock = new Map();
  for (const t of T) { const k = `${t.f.시장}:${t.f.코드}`; const e = byStock.get(k) || { k, name: t.f.종목명, ccy: t.f.통화, list: [] }; e.list.push(t); byStock.set(k, e); }
  const sRows = [...byStock.values()].map((e) => ({ ...e, pnl: e.list.reduce((s, t) => s + (isNum(t.pnl) ? t.pnl : 0), 0), win: e.list.filter((t) => t.pnl > 0).length })).sort((a, b) => (b.ccy === "KRW" ? b.pnl : b.pnl * 1400) - (a.ccy === "KRW" ? a.pnl : a.pnl * 1400));

  // 보유 기간별
  const buckets = [["1주 이하", 0, 7], ["1주~1달", 7, 31], ["1~3달", 31, 92], ["3~6달", 92, 183], ["6달 넘게", 183, 1e9]];
  const bRows = buckets.map(([lb, a, b]) => { const l = T.filter((t) => t.days > a - 1e-9 && t.days <= b && !(a === 0 && t.days < 0)); return { lb, n: l.length, win: l.filter((t) => t.pnl > 0).length, ret: avg(l.map((t) => t.ret)), pnl: sumBy(l) }; });

  const best = [...T].sort((a, b) => toKrw(b) - toKrw(a)).slice(0, 5), worst = [...T].sort((a, b) => toKrw(a) - toKrw(b)).slice(0, 5);
  const tripRow = (t) => `<tr><td class="l">${t.f.날짜}</td><td class="l">${esc(t.f.종목명)}</td><td class="${cls(t.ret)}">${pct(t.ret)}</td><td class="${cls(t.pnl)}">${money(t.pnl, t.f.통화)}</td><td>${isNum(t.days) ? Math.round(t.days) + "일" : "-"}</td><td class="${cls(t.f.r20)}">${pct(t.f.r20)}</td></tr>`;

  body.innerHTML = `
    <div class="section"><h2>성과 요약 <span class="sub">${esc(label)} · 매도 한 건 = 매매 하나 (선입선출)${swapsHidden.length ? ` · 세금용 교체 ${swapsHidden.length}건 뺌` : ""}</span></h2>
      <div class="metrics">
        <div class="metric hero"><div class="label">실현손익</div><div class="value" style="font-size:26px">${pnlTxt(sumBy(T))}</div><div class="delta">매도 ${T.length}건 · 매수 ${F.filter((f) => f.매매 === "매수").length}건</div></div>
        <div class="metric"><div class="label">승률</div><div class="value">${T.length ? Math.round((wins.length / T.length) * 100) + "%" : "-"}</div><div class="delta muted">이익 ${wins.length} · 손실 ${loss.length}</div></div>
        <div class="metric"><div class="label">평균 이익 / 평균 손실</div><div class="value" style="font-size:20px"><span class="up">${pct(aw)}</span> / <span class="down">${pct(al)}</span></div><div class="delta muted">손익비 ${isNum(aw) && isNum(al) && al < 0 ? (aw / -al).toFixed(1) + "배" : "-"}</div></div>
        <div class="metric"><div class="label">보유 기간</div><div class="value">${isNum(median(T.map((t) => t.days))) ? Math.round(median(T.map((t) => t.days))) + "일" : "-"}</div><div class="delta muted">중앙값 · 평균 ${isNum(avg(T.map((t) => t.days))) ? Math.round(avg(T.map((t) => t.days))) + "일" : "-"}</div></div>
      </div>
    </div>

    <div class="section"><h2>타이밍 <span class="sub">체결가 대비 그 뒤 20거래일 (일봉 기준)</span></h2>
      <div class="metrics">
        <div class="metric"><div class="label">판 뒤 20일 주가</div><div class="value ${cls(avg(sells.map((f) => f.r20)))}">${pct(avg(sells.map((f) => f.r20)))}</div><div class="delta muted">판 값보다 높아진 비율 ${share(sells, (f) => f.r20 > 0)} · ${sells.length}건</div></div>
        <div class="metric"><div class="label">판 뒤 +15% 넘게 더 간 적</div><div class="value">${share(sells, (f) => f.hi20 > 0.15)}</div><div class="delta muted">장중 고가 기준 · 너무 일찍 판 신호</div></div>
        <div class="metric"><div class="label">산 뒤 20일 주가</div><div class="value ${cls(avg(buys.map((f) => f.r20)))}">${pct(avg(buys.map((f) => f.r20)))}</div><div class="delta muted">60일 뒤 ${pct(avg(buys.map((f) => f.r60)))} · ${buys.length}건</div></div>
        <div class="metric"><div class="label">산 뒤 −10% 넘게 빠진 적</div><div class="value">${share(buys, (f) => f.lo20 < -0.1)}</div><div class="delta muted">장중 저가 기준 · 너무 일찍 산 신호</div></div>
      </div>
    </div>

    <div class="grid-2 section">
      <div><h2>월별</h2><div class="table-wrap"><table class="data">
        <thead><tr><th class="l">월</th><th>매수</th><th>매도</th><th>승률</th><th>실현손익</th></tr></thead>
        <tbody>${mRows.map((r) => `<tr><td class="l">${r.m}</td><td>${r.B}</td><td>${r.S}</td><td>${r.trips.length ? Math.round((r.trips.filter((t) => t.pnl > 0).length / r.trips.length) * 100) + "%" : "-"}</td><td>${pnlTxt(sumBy(r.trips))}</td></tr>`).join("")}</tbody>
      </table></div></div>
      <div><h2>보유 기간별</h2><div class="table-wrap"><table class="data">
        <thead><tr><th class="l">보유</th><th>매매</th><th>승률</th><th>평균 수익률</th><th>실현손익</th></tr></thead>
        <tbody>${bRows.map((r) => `<tr><td class="l">${r.lb}</td><td>${r.n}</td><td>${r.n ? Math.round((r.win / r.n) * 100) + "%" : "-"}</td><td class="${cls(r.ret)}">${pct(r.ret)}</td><td>${pnlTxt(r.pnl)}</td></tr>`).join("")}</tbody>
      </table></div></div>
    </div>

    ${R.code ? "" : `<div class="section"><h2>종목별 <span class="sub">행을 누르면 그 종목 타점으로</span></h2><div class="table-wrap"><table class="data rv-stocks">
      <thead><tr><th class="l">종목</th><th>매도</th><th>승률</th><th>평균 수익률</th><th>평균 보유</th><th>실현손익</th></tr></thead>
      <tbody>${sRows.map((r) => `<tr data-go="${esc(r.k)}"><td class="l">${esc(r.name)}</td><td>${r.list.length}</td><td>${Math.round((r.win / r.list.length) * 100)}%</td><td class="${cls(avg(r.list.map((t) => t.ret)))}">${pct(avg(r.list.map((t) => t.ret)))}</td><td>${Math.round(avg(r.list.map((t) => t.days)))}일</td><td class="${cls(r.pnl)}">${money(r.pnl, r.ccy)}</td></tr>`).join("")}</tbody>
    </table></div></div>`}

    <div class="grid-2 section">
      <div><h2>가장 잘한 매매</h2><div class="table-wrap"><table class="data"><thead><tr><th class="l">매도일</th><th class="l">종목</th><th>수익률</th><th>손익</th><th>보유</th><th>판 뒤 20일</th></tr></thead><tbody>${best.map(tripRow).join("")}</tbody></table></div></div>
      <div><h2>가장 아픈 매매</h2><div class="table-wrap"><table class="data"><thead><tr><th class="l">매도일</th><th class="l">종목</th><th>수익률</th><th>손익</th><th>보유</th><th>판 뒤 20일</th></tr></thead><tbody>${worst.map(tripRow).join("")}</tbody></table></div></div>
    </div>

    <div class="section"><h2>매매 목록 <span class="sub">${esc(label)} · ${F.length}건</span></h2><div class="table-wrap"><table class="data">
      <thead><tr><th class="l">날짜</th><th class="l">종목</th><th class="l">매매</th><th>수량</th><th>단가</th><th>금액</th><th>실현손익</th><th>보유</th><th>뒤 20일</th><th>뒤 20일 고·저</th></tr></thead>
      <tbody>${[...F].reverse().map((f) => { const t = trips.find((x) => x.f === f); return `<tr>
        <td class="l">${f.날짜}${f.시각 ? ` <span class="muted">${f.시각.slice(0, 5)}</span>` : ""}</td><td class="l">${esc(f.종목명)}</td>
        <td class="l"><b class="${f.매매 === "매수" ? "up" : "down"}">${f.매매}</b>${t?.swap ? ` <span class="g-word">교체</span>` : ""}</td>
        <td>${f.수량.toLocaleString("ko-KR", { maximumFractionDigits: 4 })}</td><td>${fmt.price(f.단가, f.통화)}</td><td>${money(f.금액, f.통화)}</td>
        <td class="${cls(t?.pnl)}">${t ? `${money(t.pnl, f.통화)} <small>${pct(t.ret)}</small>` : ""}</td><td>${t && isNum(t.days) ? Math.round(t.days) + "일" : ""}</td>
        <td class="${cls(f.r20)}">${f.n20 >= 15 ? pct(f.r20) : `<span class="muted">${f.n20 ? "진행 중" : "-"}</span>`}</td>
        <td class="muted">${f.n20 ? `${pct(f.hi20, 0)} / ${pct(f.lo20, 0)}` : ""}</td></tr>`; }).join("")}</tbody>
    </table></div>
    <p class="caption">메리츠 계좌만이에요 (삼성증권은 API 가 없어서 빠져 있어요). 국내 실현손익은 매도 쪽 수수료·세금만 뺀 근사치예요. '교체'는 같은 종목을 팔고 3일 안에 거의 같은 수량을 다시 산 매매(세금용)라 기본으로 성과 집계에서 빼요.</p></div>`;

  body.querySelectorAll("[data-go]").forEach((tr) => tr.addEventListener("click", () => { R.code = tr.dataset.go; store.set("rvCode", R.code); window.scrollTo({ top: 0, behavior: "smooth" }); draw(document.getElementById("view")); }));
}
const toKrw = (t) => (isNum(t.pnl) ? (t.f.통화 === "KRW" ? t.pnl : t.pnl * 1400) : 0); // 순위용 대략 환산

// ---------- 스냅샷 구성 ----------
/** 스냅샷마다: 총액, 직전 스냅샷 대비 수량이 바뀐 종목(현금·연금 제외), 변동 규모(바뀐 수량 × 그날 단가 합 ÷ 총액) */
function snapDiffs(snaps) {
  let prev = null;
  return snaps.map((s) => {
    const rows = s.rows.filter((r) => isNum(r.v));
    const total = rows.reduce((a, r) => a + r.v, 0);
    const cur = new Map(rows.map((r) => [r.n, r]));
    const changes = [];
    let moved = 0;
    if (prev) {
      for (const r of rows) {
        if (r.cash) continue;
        const p = prev.get(r.n);
        // 수량 기록이 없는 칸(공매도·코인 등): 새로 생겼을 때만 신규로
        if (!isNum(r.q) || (p && !isNum(p.q))) {
          if (!p) { moved += Math.abs(r.v); changes.push({ n: r.n, dq: null, kind: "신규", val: Math.abs(r.v) }); }
          continue;
        }
        const dq = r.q - (p?.q || 0);
        if (Math.abs(dq) < 1e-9) continue;
        // 평가액으로 역산한 수량끼리는 5% 안쪽 차이를 가격 오차로 본다
        if (p && (r.s === "추정" || p.s === "추정") && Math.abs(dq) / Math.max(r.q, p.q) < 0.05) continue;
        const unit = r.q ? r.v / r.q : 0, val = Math.abs(dq * unit);
        moved += val;
        changes.push({ n: r.n, dq, est: r.s === "추정" || p?.s === "추정", kind: p ? (dq > 0 ? "늘림" : "줄임") : "신규", val });
      }
      for (const [n, p] of prev) {
        if (p.cash || cur.has(n)) continue;
        const val = Math.abs(p.v || 0);
        moved += val;
        changes.push({ n, dq: isNum(p.q) ? -p.q : null, kind: "전량 매도", val });
      }
    }
    prev = cur;
    return { d: s.d, h: !!s.h, rows: rows.sort((a, b) => b.v - a.v), total, changes: changes.sort((a, b) => b.val - a.val), moved, turnover: total ? moved / total : 0 };
  });
}
const qtyTxt = (q, est) => (isNum(q) ? `${est ? "약 " : ""}${q > 0 ? "+" : "−"}${Math.abs(q).toLocaleString("ko-KR", { maximumFractionDigits: 2 })}주` : "");
const chgTxt = (c) => (c.kind === "신규" ? `<span class="up">신규${isNum(c.dq) ? " " + qtyTxt(c.dq, c.est) : ""}</span>` : c.kind === "전량 매도" ? `<span class="down">전량 매도</span>` : `<span class="${c.dq > 0 ? "up" : "down"}">${qtyTxt(c.dq, c.est)}</span>`);

/** 툴팁: 그날 또는 그 전 가장 가까운 스냅샷의 구성 (다음 스냅샷이 나올 때까지 그대로 유지) */
function snapTip(date) {
  const S = R.snaps || [];
  let s = null;
  for (const x of S) { if (x.d > date) break; s = x; }
  if (!s || !s.total) return S.length ? `<div class="t-snap"><div class="t-snap-h">이 날짜엔 스냅샷이 없어요 · 첫 스냅샷 ${S[0].d}</div></div>` : "";
  const ch = new Map(s.changes.map((c) => [c.n, c]));
  const top = s.rows.slice(0, 9);
  const gone = s.changes.filter((c) => c.kind === "전량 매도");
  return `<div class="t-snap"><div class="t-snap-h">포트폴리오 · ${s.d} ${s.h ? "재무제표 기록" : "스냅샷"}</div>
    <table>${top.map((r) => `<tr><td>${esc(r.n)}</td><td class="r">${((r.v / s.total) * 100).toFixed(1)}%</td><td class="r">${ch.has(r.n) ? chgTxt(ch.get(r.n)) : ""}</td></tr>`).join("")}</table>
    ${s.rows.length > top.length ? `<div class="muted">외 ${s.rows.length - top.length}개</div>` : ""}
    ${gone.length ? `<div class="t-gone">전량 매도: ${gone.map((c) => esc(c.n)).join(", ")}</div>` : ""}</div>`;
}

/** 툴팁: 그날 좌수(총자산 기준)가 직전 영업일보다 바뀌었으면 얼마나, 왜 (자금 흐름 메모 · 기준점 재설정) */
function unitTip(date) {
  const N = R.nav?.nav || [];
  const i = N.findIndex((r) => r.날짜 === date);
  if (i <= 0) return "";
  const prev = N[i - 1], cur = N[i];
  const du = cur.좌수_총 - prev.좌수_총;
  if (!isNum(du) || Math.abs(du) < 1e-6 * Math.max(1, Math.abs(prev.좌수_총))) return "";
  const u = (x) => x.toLocaleString("ko-KR", { maximumFractionDigits: Math.abs(x) < 100 ? 2 : 0 });
  // 사유: 직전 영업일 다음 날 ~ 이날 사이 자금 흐름 (주말에 적은 것도 월요일로 들어옴)
  const fl = (R.nav.flows || []).filter((f) => f.날짜 > prev.날짜 && f.날짜 <= date && f.krw);
  const anchor = (R.nav.anchors || []).some((a) => a.날짜 === date && isNum(a.좌수_총));
  const why = fl.map((f) => {
    const amt = f.통화 && f.통화 !== "KRW" ? `${f.통화} ${Math.abs(f.금액).toLocaleString("en-US", { maximumFractionDigits: 2 })} (${fmt.krw(Math.abs(f.krw))})` : fmt.krw(Math.abs(f.krw));
    return `<div class="t-unit-why"><span class="${f.krw > 0 ? "up" : "down"}">${f.krw > 0 ? "입금" : "출금"}</span> ${amt}${f.메모 ? ` · ${esc(f.메모)}` : ""}</div>`;
  });
  if (anchor) why.push(`<div class="t-unit-why muted">기준점(nav_anchors)에 적힌 좌수로 맞춤</div>`);
  if (!why.length) why.push(`<div class="t-unit-why muted">사유 기록 없음</div>`);
  return `<div class="t-units"><div class="t-row"><span class="k">좌수 변화</span><b class="${du > 0 ? "up" : "down"}">${du > 0 ? "+" : "−"}${u(Math.abs(du))}좌</b></div>
    <div class="t-unit-sub muted">${u(prev.좌수_총)} → ${u(cur.좌수_총)}좌 · 기준가 ${Math.round(cur.기준가_총자산).toLocaleString("ko-KR")}</div>${why.join("")}</div>`;
}

/** 포트폴리오가 크게 바뀐 날 표 — 총자산 대비 변동이 큰 20개를 고르고, 금액·비율·날짜순으로 바꿔 볼 수 있다 */
const SHIFT_SORTS = [["amt", "금액 큰 순"], ["pct", "비율 큰 순"], ["asc", "날짜 오래된 순"], ["desc", "날짜 최근 순"]];
function renderShift(box, S) {
  const pick = [...S].filter((s) => s.changes.length).sort((a, b) => b.turnover - a.turnover).slice(0, 20);
  if (!pick.length) { box.innerHTML = ""; return; }
  const mode = SHIFT_SORTS.some(([k]) => k === R.shiftSort) ? R.shiftSort : "amt";
  const cmp = { amt: (a, b) => b.moved - a.moved, pct: (a, b) => b.turnover - a.turnover, asc: (a, b) => (a.d < b.d ? -1 : 1), desc: (a, b) => (a.d < b.d ? 1 : -1) }[mode];
  const top = pick.sort(cmp);
  box.innerHTML = `<div class="section"><div class="rv-sort-h"><h2>포트폴리오가 크게 바뀐 날 <span class="sub">스냅샷끼리 비교 · 바뀐 수량 × 그날 가격의 합이 총자산에서 차지한 비율 · 상위 ${top.length}개</span></h2>
      <div class="seg" id="rvShiftSort">${SHIFT_SORTS.map(([k, label]) => `<button data-k="${k}" aria-pressed="${k === mode}">${label}</button>`).join("")}</div></div>
    <div class="table-wrap"><table class="data">
      <thead><tr><th class="l">스냅샷</th><th>변동 규모</th><th>총자산 대비</th><th class="l">무엇이 바뀌었나</th></tr></thead>
      <tbody>${top.map((s) => `<tr><td class="l">${s.d}</td><td>${fmt.krw(s.moved)}</td><td><b>${(s.turnover * 100).toFixed(0)}%</b></td>
        <td class="l rv-chg">${s.changes.slice(0, 6).map((c) => `${esc(c.n)} ${chgTxt(c)}`).join(" · ")}${s.changes.length > 6 ? ` <span class="muted">외 ${s.changes.length - 6}</span>` : ""}</td></tr>`).join("")}</tbody>
    </table></div>
    <p class="caption">스냅샷 사이 수량 변화로 계산해서 메리츠·삼성 두 계좌가 다 들어가요. 스냅샷을 손으로 고친 날(수량 정정 등)도 변동으로 잡혀요. 현금·연금은 빼고 계산해요. 2026-06 이전은 재무제표 기록(snapshots_history 탭)이고, 수량이 안 적힌 종목은 평가액 ÷ 그날 종가로 역산해서 '약'으로 표시해요.</p></div>`;
  box.querySelectorAll("#rvShiftSort button").forEach((b) => b.addEventListener("click", () => { R.shiftSort = b.dataset.k; store.set("rvShiftSort", R.shiftSort); renderShift(box, S); }));
}
