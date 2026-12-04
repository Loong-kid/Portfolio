// 설정 탭 · 메리츠증권: 연결 확인 + 거래 원본 받기 (내려받기 · 시트 저장). 조회 전용.
import { esc, api } from "./util.js";
import { toast } from "./edit.js";

const KINDS = [
  ["tx", "국내 입출금·거래내역", "tr_date", "smcd_name"],
  ["ovs", "해외 주문·체결내역", "oder_date", "rctf_cncl_cls_name"],
];
const M = { data: {} }; // kind → rows (이 화면에 있는 동안만)

const fmtD = (d) => (/^\d{8}$/.test(String(d)) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : String(d || "-"));

export function renderMeritz(box) {
  box.innerHTML = `
    <div class="card">
      <div class="toolbar" style="margin:0;gap:12px;flex-wrap:wrap;align-items:center">
        <button class="btn ghost sm" id="mzCheck">연결 확인</button>
        <span class="muted" id="mzState" style="font-size:13px">조회 전용 · 주문 기능은 없어요</span>
      </div>
      <div class="mz-kinds">
        ${KINDS.map(([k, label]) => `<div class="mz-kind" data-k="${k}">
          <div class="mz-title"><b>${label}</b> <span class="muted" data-st>계좌 처음부터 전부</span></div>
          <div class="toolbar" style="margin:8px 0 0;gap:8px;flex-wrap:wrap">
            <button class="btn primary sm" data-get>가져오기</button>
            <button class="btn ghost sm" data-csv disabled>CSV 내려받기</button>
            <button class="btn ghost sm" data-json disabled>JSON 내려받기</button>
            <button class="btn ghost sm" data-save disabled>시트에 저장</button>
          </div>
          <div data-sum></div>
        </div>`).join("")}
      </div>
      <p class="caption">원본 그대로예요 (메리츠 응답 필드 이름 그대로). 시트에 저장하면 <code>meritz_tx</code> · <code>meritz_ovs</code> 탭을 통째로 새로 써요. 삼성증권 거래는 API 가 없어서 여기 없어요.</p>
    </div>`;

  box.querySelector("#mzCheck").addEventListener("click", async (e) => {
    const b = e.currentTarget, st = box.querySelector("#mzState");
    b.disabled = true; st.textContent = "확인 중…";
    try {
      const r = await api("/api/meritz/check?summary=1");
      st.innerHTML = r.error ? `<span class="down">${esc(r.error)}</span>`
        : `연결됨 · 국내 ${r.account?.domesticCount ?? "-"}종목 · 해외 ${r.account?.overseasCount ?? "-"}종목 · 토큰 ${r.token?.cached ? "재사용" : "새로 받음"}`;
    } catch (err) { st.innerHTML = `<span class="down">${esc(err.message)}</span>`; }
    b.disabled = false;
  });

  for (const [k, label, dateKey, typeKey] of KINDS) {
    const el = box.querySelector(`.mz-kind[data-k="${k}"]`);
    const st = el.querySelector("[data-st]"), sum = el.querySelector("[data-sum]");
    const btn = (n) => el.querySelector(`[data-${n}]`);
    const showSummary = () => {
      const rows = M.data[k] || [];
      const dates = rows.map((r) => String(r[dateKey] || "")).filter((d) => /^\d{8}$/.test(d)).sort();
      const types = {};
      for (const r of rows) { const t = String(r[typeKey] || r.smcd_name || "기타").trim() || "기타"; types[t] = (types[t] || 0) + 1; }
      const top = Object.entries(types).sort((a, b) => b[1] - a[1]).slice(0, 12);
      st.textContent = `${rows.length.toLocaleString("ko-KR")}건 · ${dates.length ? `${fmtD(dates[0])} ~ ${fmtD(dates[dates.length - 1])}` : "날짜 없음"}`;
      sum.innerHTML = rows.length ? `<div class="mz-types">${top.map(([t, n]) => `<span class="chip" style="cursor:default">${esc(t)} <small>${n}</small></span>`).join("")}</div>` : `<p class="caption">자료가 없어요</p>`;
      for (const n of ["csv", "json", "save"]) btn(n).disabled = !rows.length;
    };
    btn("get").addEventListener("click", async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      const rows = [];
      let cont = null, calls = 0;
      try {
        do {
          const r = await api(`/api/meritz/raw?kind=${k}${cont ? `&cont=${encodeURIComponent(cont)}` : ""}`);
          rows.push(...r.rows);
          cont = r.next;
          st.textContent = `받는 중… ${rows.length.toLocaleString("ko-KR")}건`;
          if (++calls > 200) { toast("너무 많아서 중간에 멈췄어요 (200번 이어 받기)", "err"); break; }
        } while (cont);
        M.data[k] = rows;
        showSummary();
        toast(`${label} ${rows.length.toLocaleString("ko-KR")}건 받았어요`);
      } catch (err) { st.innerHTML = `<span class="down">${esc(err.message)}</span>`; if (rows.length) { M.data[k] = rows; showSummary(); } }
      b.disabled = false;
    });
    btn("csv").addEventListener("click", () => download(`meritz_${k}.csv`, toCsv(M.data[k] || []), "text/csv;charset=utf-8"));
    btn("json").addEventListener("click", () => download(`meritz_${k}.json`, JSON.stringify(M.data[k] || [], null, 1), "application/json"));
    btn("save").addEventListener("click", async (e) => {
      const b = e.currentTarget;
      if (!confirm(`시트의 meritz_${k} 탭을 지금 받은 ${(M.data[k] || []).length}건으로 통째로 새로 쓸까요?`)) return;
      b.disabled = true; b.textContent = "저장 중…";
      try {
        const r = await api("/api/meritz/raw/save", { method: "POST", body: JSON.stringify({ kind: k, rows: M.data[k] || [] }) });
        toast(`시트 ${r.tab} 탭에 ${r.rows}행 · ${r.cols}열 저장`);
      } catch (err) { toast(err.message, "err"); }
      b.disabled = false; b.textContent = "시트에 저장";
    });
  }
}

function toCsv(rows) {
  const headers = [];
  for (const r of rows) for (const k of Object.keys(r || {})) if (!headers.includes(k)) headers.push(k);
  const cell = (v) => { const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return "﻿" + [headers.join(","), ...rows.map((r) => headers.map((h) => cell(r[h])).join(","))].join("\r\n"); // BOM: 엑셀 한글
}
function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
