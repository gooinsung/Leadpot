import { OutboundFilter, OutboundLabel } from "../components/OutboundLeadInfo";
import { deliveryBlockReason, HELD_FILTER, outboundEnabledForMode, routingTargets } from "../lib/outboundRouting";
import { koreaInput, scheduleIso, scheduleLabel } from "../lib/outboundTime";
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Loading } from "../components/Loading";
import { useNavigate, useParams } from "react-router-dom";
import {
  ApiError,
  scheduleRandomOutbound,
  bulkPermanentDeleteLeads,
  bulkRestoreLeads,
  bulkTrashLeads,
  markLeadsSeen,
  bulkUpdateLeadStatus,
  createManualLead,
  deleteLead,
  downloadLeads,
  downloadLeadTemplate,
  getForm,
  getLeadColumns,
  getLeadStatusOptions,
  importLeads,
  listLeads,
  permanentDeleteLead,
  restoreLead,
  updateLeadStatus,
  type FormDetail,
  type Lead,
  type LeadStatusOption,
} from "../api/client";
import { TopBar } from "../components/TopBar";
import { AdUrlBuilder } from "../components/AdUrlBuilder";
import { LeadSidePanel } from "../components/LeadSidePanel";
import { LeadAnswerFields } from "../components/LeadAnswerFields";
import { buildAnswerColumns } from "../lib/answerColumns";
import { Pagination, usePaging } from "../components/Pagination";
import { leadStatusClass, leadStatusLabel, maskPhone, pickName, pickPhone, summarizeAnswers } from "../lib/leadDisplay";
import { buildUtmFacets, leadSource, matchesUtm, trackingKeyLabel } from "../lib/tracking";
import { useSelection } from "../lib/useSelection";
import { toast } from "../lib/toast";

// ISO 타임스탬프 → KST 기준 YYYY-MM-DD (날짜 범위 필터 비교용)
function kstDate(iso: string): string {
  return new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
}

export function LeadsListPage() {
  const { id } = useParams();
  const formId = Number(id);
  const navigate = useNavigate();
  const [form, setForm] = useState<FormDetail | null>(null);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [trashed, setTrashed] = useState(false); // 휴지통 보기 여부
  const [statusFilter, setStatusFilter] = useState(""); // "" = 전체 (키: 고정 코드 | C{id})
  // 통합 상태 축(V29): 고정 4 + 이 폼 광고주의 커스텀 상태.
  const [statusOptions, setStatusOptions] = useState<LeadStatusOption[]>([]);
  const [q, setQ] = useState("");
  const [dateFrom, setDateFrom] = useState(""); // 접수일시 시작(YYYY-MM-DD, KST). "" = 제한 없음
  const [dateTo, setDateTo] = useState(""); // 접수일시 끝(포함)
  const [showEmbed, setShowEmbed] = useState(false);
  const [embedCopied, setEmbedCopied] = useState(false);
  const [dupOnly, setDupOnly] = useState(false); // 중복만 보기
  const [advUnseenOnly, setAdvUnseenOnly] = useState(false); // 광고주 미확인만 보기
  const [targetFilter, setTargetFilter] = useState("");
  const [tagFilter, setTagFilter] = useState(""); // "" = 전체 태그
  // 유입 파라미터(출처) 필터 — "이름 선택 → 값 드롭다운" (faceted). '태그'와 별개 축.
  const [utmKeyFilter, setUtmKeyFilter] = useState("");
  const [utmValueFilter, setUtmValueFilter] = useState("");
  // 광고 URL 빌더(랜딩 목록과 같은 모달) — 리드폼 단독 주소(/f/{id})에 파라미터를 붙인다.
  const [adUrlOpen, setAdUrlOpen] = useState(false);
  const [detailId, setDetailId] = useState<number | null>(null); // 상세 사이드 패널 대상(U2: 모달 → 패널)
  const fileRef = useRef<HTMLInputElement>(null);
  // 수기 등록(K7) — 마케터가 화면에서 직접 값을 입력해 리드 1건 추가. 알림 없음.
  const [manualOpen, setManualOpen] = useState(false);
  const [manualValues, setManualValues] = useState<Record<string, string>>({});
  const [manualBusy, setManualBusy] = useState(false);
  // 내보내기 모달(형식·컬럼 선택)
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<"xlsx" | "csv">("xlsx");
  const [exportCols, setExportCols] = useState<string[]>([]); // 선택 가능한 전체 컬럼
  const [exportSel, setExportSel] = useState<string[]>([]); // 선택된 컬럼
  const [exporting, setExporting] = useState(false);

  function openExport() {
    setExportOpen(true);
    getLeadColumns(formId)
      .then((cols) => {
        setExportCols(cols);
        setExportSel(cols); // 기본: 전체 선택
      })
      .catch(() => {});
  }

  function toggleExportCol(col: string) {
    setExportSel((sel) => (sel.includes(col) ? sel.filter((c) => c !== col) : [...sel, col]));
  }

  async function runExport() {
    if (exportSel.length === 0) return;
    setExporting(true);
    try {
      // 선택 순서가 아니라 원래 컬럼 순서를 유지해 보냄
      const ordered = exportCols.filter((c) => exportSel.includes(c));
      // 현재 화면 필터(날짜·검색·상태·태그·중복)가 적용된 리드만 내보낸다.
      const ids = filtered.map((l) => l.id);
      await downloadLeads(formId, { format: exportFormat, columns: ordered, ids, formName: form?.name || "leads" });
      setExportOpen(false);
      toast.success(`${ids.length}건을 내려받았습니다.`);
    } catch {
      toast.error("내보내기에 실패했습니다. 다시 시도해주세요.");
    } finally {
      setExporting(false);
    }
  }

  const publicUrl = `${window.location.origin}/f/${formId}`;
  // 외부 사이트 임베드 스니펫(M6): 대상 페이지에 붙여넣으면 embed.js 가 해당 위치에 리드폼을 렌더.
  const embedSnippet = `<div data-leadpot-form="${formId}"></div>\n<script src="${window.location.origin}/embed.js" async></script>`;

  function copyEmbed() {
    navigator.clipboard?.writeText(embedSnippet).then(() => {
      setEmbedCopied(true);
      setTimeout(() => setEmbedCopied(false), 1500);
    });
  }

  function load() {
    setLoading(true);
    listLeads(formId, { trashed })
      .then(setLeads)
      .catch(() => {})
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    setTargetFilter("");
    getForm(formId).then(setForm).catch(() => {});
    // 상태 선택지(고정 4 + 이 폼 광고주의 커스텀). 실패해도 화면은 고정 라벨로 동작한다.
    getLeadStatusOptions(formId).then(setStatusOptions).catch(() => setStatusOptions([]));
  }, [formId]);

  /** statusKey → 라벨 맵(목록 pill·필터 표기용). */
  const statusNames = useMemo(
    () => Object.fromEntries(statusOptions.map((o) => [o.key, o.label])),
    [statusOptions],
  );

  // 휴지통/일반 전환 시 목록 재조회
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formId, trashed]);

  // 수기 등록 입력칸 목록 — 리드폼의 FIELD·CHOICE 항목(라벨/질문)을 순서대로, 중복 제거.
  // 백엔드 가져오기(importRows)와 같은 규칙(answerColumnLabels)을 프론트에서 그대로 따른다.
  const manualColumns = useMemo(() => (form ? buildAnswerColumns(form.blocks) : []), [form]);

  function openManual() {
    setManualValues({});
    setManualOpen(true);
  }

  async function submitManual(data: FormData) {
    if (manualBusy) return;
    setManualBusy(true);
    try {
      await createManualLead(formId, manualValues, {
        ip: String(data.get("ip") ?? ""),
        submittedAt: String(data.get("submittedAt") ?? ""),
        userAgent: String(data.get("userAgent") ?? ""),
        referer: String(data.get("referer") ?? ""),
      });
      setManualOpen(false);
      setManualValues({});
      toast.success("리드를 등록했습니다.");
      load();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "등록에 실패했습니다. 입력값을 확인해주세요.");
    } finally {
      setManualBusy(false);
    }
  }

  // 중복 판정 기준 항목: 리드폼에서 '중복 방지'(allowDuplicate=false)로 설정된 FIELD 라벨
  const uniqueFieldLabels = useMemo(() => {
    if (!form) return [] as string[];
    return form.blocks
      .filter((b) => b.blockType === "FIELD" && b.options && b.options.allowDuplicate === false && b.label)
      .map((b) => b.label as string);
  }, [form]);

  // 중복 리드 id 집합: 위 기준 항목의 값이 (현재 목록 내에서) 겹치는 리드들
  const dupIds = useMemo(() => {
    const ids = new Set<number>();
    for (const label of uniqueFieldLabels) {
      const byVal = new Map<string, number[]>();
      for (const l of leads) {
        const v = (l.answers.find((a) => a.label === label)?.value || "").trim().toLowerCase();
        if (!v) continue;
        const arr = byVal.get(v) ?? [];
        arr.push(l.id);
        byVal.set(v, arr);
      }
      for (const arr of byVal.values()) {
        if (arr.length > 1) arr.forEach((id) => ids.add(id));
      }
    }
    return ids;
  }, [leads, uniqueFieldLabels]);

  const routing = form?.settingsConfig?.outboundMode === "ROUND_ROBIN";
  const outboundEnabled = outboundEnabledForMode(form?.settingsConfig);
  const outboundTargets = useMemo(() => {
    const names = new Map<string, string>();
    for (const l of leads) {
      if (l.outboundTargetId && l.outboundTargetName) names.set(l.outboundTargetId, l.outboundTargetName);
    }
    for (const t of routingTargets(form?.settingsConfig)) names.set(t.id, t.name);
    return Array.from(names, ([id, name]) => ({ id, name }));
  }, [form, leads]);

  // 현재 목록에 존재하는 태그 모음(필터 드롭다운용)
  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const l of leads) (l.tags ?? []).forEach((t) => set.add(t));
    return Array.from(set).sort();
  }, [leads]);

  // 유입 파라미터 facet(드롭다운 옵션) — 필터 전 전체 목록으로 만든다(값을 골라도 다른 값이 남게)
  const utmFacets = useMemo(() => buildUtmFacets(leads), [leads]);

  // 상태·검색·중복·태그·유입·날짜는 클라이언트 필터(즉시 반응)
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return leads.filter(
      (l) =>
        (!statusFilter || l.statusKey === statusFilter) &&
        (!targetFilter || (targetFilter === HELD_FILTER ? l.outboundWebhookStatus === "HELD" : l.outboundTargetId === targetFilter)) &&
        (!dupOnly || dupIds.has(l.id)) &&
        (!advUnseenOnly || !l.advertiserSeenAt) &&
        (!tagFilter || (l.tags ?? []).includes(tagFilter)) &&
        (!utmKeyFilter || !utmValueFilter || matchesUtm(l.utm, utmKeyFilter, utmValueFilter)) &&
        (!dateFrom || kstDate(l.createdAt) >= dateFrom) &&
        (!dateTo || kstDate(l.createdAt) <= dateTo) &&
        (!needle ||
          l.answers.some(
            (a) =>
              (a.value || "").toLowerCase().includes(needle) ||
              (a.label || "").toLowerCase().includes(needle),
          ) ||
          // 검색이 유입 파라미터 값도 본다 — "danggun" 검색이 당근 유입을 찾게(백엔드 matchesQuery 와 동일)
          Object.values(l.utm ?? {}).some((v) => String(v ?? "").toLowerCase().includes(needle))),
    );
  }, [leads, q, statusFilter, targetFilter, dupOnly, advUnseenOnly, dupIds, tagFilter, utmKeyFilter, utmValueFilter, dateFrom, dateTo]);

  const paging = usePaging(filtered, 25); // 컴팩트 행이라 한 화면에 더 많이(U3)

  // 전체선택(현재 페이지 기준, 2026-08-08) + 일괄 작업
  const sel = useSelection(paging.pageItems.map((l) => l.id));
  const [bulkBusy, setBulkBusy] = useState(false);

  const [windowStart, setWindowStart] = useState("");
  const [windowEnd, setWindowEnd] = useState("");
  const [randomOpen, setRandomOpen] = useState(false);

  function reserveSelected() {
    const start = scheduleIso(windowStart);
    const end = scheduleIso(windowEnd);
    if (!start || !end || windowStart < koreaInput(Date.now()) ||
        Date.parse(end) <= Math.max(Date.now(), Date.parse(start)) + 3000) {
      toast.error("현재 분 이후의 시작 시간과 그보다 늦은 종료 시간을 입력해주세요.");
      return;
    }
    const ids = [...sel.selected];
    const selected = leads.filter(l => sel.selected.has(l.id));
    const blocked = selected.find(l => deliveryBlockReason(l, routing));
    if (blocked) {
      toast.error(`#${blocked.id} · ${deliveryBlockReason(blocked, routing)} 해당 건을 선택 해제해주세요.`);
      return;
    }
    const successCount = selected.filter(l => l.outboundWebhookStatus === "SUCCESS").length;
    const existing = selected.filter(l => l.outboundScheduledAt).length;
    void runBulkAction("랜덤 전송 예약", async () => {
      await scheduleRandomOutbound(formId, ids, start, end);
      setRandomOpen(false);
    }, [
      `${ids.length}건을 한국 시간 ${windowStart.replace("T", " ")} ~ ${windowEnd.replace("T", " ")} 사이에 각각 한 번 전송할까요?`,
      successCount ? `이미 성공한 ${successCount}건은 중복 접수될 수 있습니다.` : "",
      existing ? `기존 예약 ${existing}건은 새 시간으로 대체됩니다.` : "",
      "성공한 건의 접수 시각이 예약 시각으로 바뀌며 원래 시각은 이력에 남습니다.",
    ].filter(Boolean).join("\n"));
  }

  async function runBulkAction(label: string, work: () => Promise<unknown>, confirmText?: string) {
    if (sel.count === 0 || bulkBusy) return;
    if (confirmText && !window.confirm(confirmText)) return;
    setBulkBusy(true);
    try {
      await work();
      toast.success(`${sel.count}건 ${label} 완료`);
      sel.clear();
      load();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : `${label}에 실패했습니다.`);
    } finally {
      setBulkBusy(false);
    }
  }

  function onBulkStatusChange(statusKey: string) {
    const opt = statusOptions.find((o) => o.key === statusKey);
    if (!opt) return;
    void runBulkAction("상태 변경", () =>
      bulkUpdateLeadStatus([...sel.selected], opt.status, opt.customStatusId));
  }

  function copyLink() {
    navigator.clipboard?.writeText(publicUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  async function onStatus(leadId: number, statusKey: string) {
    const opt = statusOptions.find((o) => o.key === statusKey);
    if (!opt) return;
    // 낙관적 반영(키·코드 함께) — 실패하면 서버 상태로 되돌린다(AS 대기 등 규칙 거부 포함).
    setLeads((prev) =>
      prev.map((l) =>
        l.id === leadId
          ? { ...l, status: opt.status, statusKey: opt.key, customStatusId: opt.customStatusId }
          : l,
      ),
    );
    try {
      await updateLeadStatus(leadId, opt.status, opt.customStatusId);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "상태를 변경하지 못했습니다.");
      load();
    }
  }

  async function onDelete(leadId: number) {
    if (!window.confirm("이 리드를 휴지통으로 옮길까요?")) return;
    setLeads((prev) => prev.filter((l) => l.id !== leadId)); // 낙관적 제거
    try {
      await deleteLead(leadId);
    } catch {
      load();
    }
  }

  async function onRestore(leadId: number) {
    setLeads((prev) => prev.filter((l) => l.id !== leadId));
    try {
      await restoreLead(leadId);
    } catch {
      load();
    }
  }

  async function onPermanent(leadId: number) {
    if (!window.confirm("영구 삭제하면 되돌릴 수 없습니다. 삭제할까요?")) return;
    setLeads((prev) => prev.filter((l) => l.id !== leadId));
    try {
      await permanentDeleteLead(leadId);
    } catch {
      load();
    }
  }

  async function onImportFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // 같은 파일 재선택 허용
    if (!file) return;
    try {
      const r = await importLeads(formId, file);
      let msg = `${r.created}건 등록됨` + (r.failed ? ` · ${r.failed}건 실패` : "");
      if (r.errors.length) {
        // 토스트는 좁으니 앞의 3건만 보여준다(전체 목록이 필요하면 행별로 다시 확인).
        msg += "\n" + r.errors.slice(0, 3).join("\n") + (r.errors.length > 3 ? `\n…외 ${r.errors.length - 3}건` : "");
      }
      if (r.failed) toast.error(msg);
      else toast.success(msg);
      load();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "가져오기에 실패했습니다.");
    }
  }

  return (
    <div className="app-shell">
      <TopBar />
      <main className={`wrap dashboard${detailId != null ? " with-drawer" : ""}`}>
        <div className="dash-head">
          <div>
            <p className="eyebrow">리드(수집 DB)</p>
            <h1 className="dash-title">{form ? form.name : "리드"}</h1>
            <p className="dash-sub">
              {trashed ? "휴지통" : "수집됨"} {filtered.length.toLocaleString()}건
              {!trashed && " · 줄을 클릭하면 상세(전체 답변·연락처·메모)가 열립니다"}
            </p>
          </div>
          <div className="edit-actions">
            <button className="btn btn-ghost" onClick={() => setTrashed((t) => !t)}>
              {trashed ? "← 리드 목록" : "🗑 휴지통"}
            </button>
            {!trashed && (
              <>
                <button className="btn btn-ghost" onClick={() => navigate(`/forms/${formId}/edit`)}>리드폼 편집</button>
                <button className="btn btn-ghost" onClick={() => navigate(`/forms/${formId}/ip-blocks`)}>IP 차단</button>
                <button className="btn btn-ghost" onClick={() => setShowEmbed((v) => !v)}>{showEmbed ? "임베드 닫기" : "임베드 코드"}</button>
                <button className="btn btn-ghost" onClick={copyLink}>{copied ? "복사됨!" : "공개 링크 복사"}</button>
                <button className="btn btn-ghost" onClick={() => setAdUrlOpen(true)} title="매체·캠페인·광고 이름을 붙인 주소를 만듭니다">광고 URL</button>
                <button className="btn btn-ghost" onClick={openExport}>내보내기</button>
                <button className="btn btn-primary" onClick={() => window.open(publicUrl, "_blank")}>공개 리드폼 열기</button>
              </>
            )}
          </div>
        </div>

        {/* 외부 사이트 임베드 코드(M6) */}
        {showEmbed && !trashed && (
          <div className="card card-pad" style={{ marginBottom: 20 }}>
            <div className="card-h">외부 사이트 임베드 코드</div>
            <p className="dash-sub" style={{ marginTop: 0 }}>
              아래 코드를 외부 사이트/블로그의 HTML에 붙여넣으면 그 위치에 이 리드폼이 표시됩니다. (대상 사이트 디자인과 격리되어 렌더)
            </p>
            <textarea
              className="input"
              readOnly
              rows={2}
              style={{ fontFamily: "var(--mono)", fontSize: 13 }}
              value={embedSnippet}
              onFocus={(e) => e.currentTarget.select()}
            />
            <div style={{ marginTop: 10 }}>
              <button className="btn btn-primary btn-sm" onClick={copyEmbed}>{embedCopied ? "복사됨!" : "코드 복사"}</button>
            </div>
          </div>
        )}

        {/* 내보내기 모달(형식 + 컬럼 선택) */}
        {exportOpen && (
          <div
            onClick={() => !exporting && setExportOpen(false)}
            style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}
          >
            <div
              className="card card-pad"
              onClick={(e) => e.stopPropagation()}
              style={{ width: "100%", maxWidth: 540, maxHeight: "85vh", display: "flex", flexDirection: "column" }}
            >
              <div className="card-h">리드 내보내기</div>

              <div style={{ display: "flex", gap: 16, alignItems: "center", margin: "10px 0 14px" }}>
                <span className="dash-sub" style={{ fontSize: 13 }}>형식</span>
                <label style={{ display: "flex", gap: 5, alignItems: "center", cursor: "pointer" }}>
                  <input type="radio" name="exfmt" checked={exportFormat === "xlsx"} onChange={() => setExportFormat("xlsx")} /> 엑셀(.xlsx)
                </label>
                <label style={{ display: "flex", gap: 5, alignItems: "center", cursor: "pointer" }}>
                  <input type="radio" name="exfmt" checked={exportFormat === "csv"} onChange={() => setExportFormat("csv")} /> CSV
                </label>
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <span className="dash-sub" style={{ fontSize: 13 }}>내보낼 컬럼 ({exportSel.length}/{exportCols.length})</span>
                <span style={{ display: "flex", gap: 6 }}>
                  <button className="btn btn-ghost btn-sm" onClick={() => setExportSel(exportCols)}>전체선택</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setExportSel([])}>전체해제</button>
                </span>
              </div>
              <div style={{ overflowY: "auto", border: "1px solid rgba(128,128,128,0.3)", borderRadius: 8, padding: 10, display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px 12px" }}>
                {exportCols.length === 0 ? (
                  <Loading />
                ) : (
                  exportCols.map((c) => (
                    <label key={c} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 14, cursor: "pointer", minWidth: 0 }}>
                      <input type="checkbox" checked={exportSel.includes(c)} onChange={() => toggleExportCol(c)} />
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={c}>{c}</span>
                    </label>
                  ))
                )}
              </div>
              <p className="dash-sub" style={{ fontSize: 12, margin: "8px 0 0" }}>
                현재 필터(날짜·검색·상태 등)가 적용된 <b>{filtered.length.toLocaleString()}건</b>을 내보냅니다.
                모든 셀이 텍스트 서식으로 저장되어 접수일시·연락처·긴 숫자가 깨지지 않습니다.
              </p>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
                <button className="btn btn-ghost" onClick={() => setExportOpen(false)} disabled={exporting}>취소</button>
                <button className="btn btn-primary" onClick={runExport} disabled={exporting || exportSel.length === 0 || filtered.length === 0}>
                  {exporting ? "내보내는 중…" : "다운로드"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 수기 등록 모달(K7) — 항목을 직접 입력해 리드 1건 추가. 마케터·광고주 알림 없음. */}
        {manualOpen && (
          <div
            onClick={() => !manualBusy && setManualOpen(false)}
            style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}
          >
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitManual(new FormData(e.currentTarget));
              }}
              className="card card-pad"
              onClick={(e) => e.stopPropagation()}
              style={{ width: "100%", maxWidth: 480, maxHeight: "85vh", display: "flex", flexDirection: "column" }}
            >
              <div className="card-h">리드 수기 등록</div>
              <p className="dash-sub" style={{ marginTop: 0, marginBottom: 12, fontSize: 12 }}>
                항목을 직접 입력해 리드를 추가합니다. 실제 접수와 달리 마케터·광고주에게 알림이 가지 않습니다.
              </p>
              {manualColumns.length === 0 ? (
                <Loading />
              ) : (
                <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
                  <LeadAnswerFields
                    disabled={manualBusy}
                    columns={manualColumns}
                    values={manualValues}
                    onChange={(label, value) => setManualValues((v) => ({ ...v, [label]: value }))}
                  />
                  <details className="manual-system">
                    <summary>시스템 값 <span>선택 입력</span></summary>
                    <fieldset disabled={manualBusy}>
                      <div className="field">
                        <label htmlFor="manual-ip">접속 IP</label>
                        <input id="manual-ip" name="ip" className="input" maxLength={64} placeholder="IPv4 또는 IPv6 주소" />
                      </div>
                      <div className="field">
                        <label htmlFor="manual-time">접수 시각 (한국 시간)</label>
                        <input id="manual-time" name="submittedAt" className="input" type="datetime-local" step={1} aria-describedby="manual-time-help" />
                        <p id="manual-time-help" className="field-desc">비우면 등록 시각으로 저장됩니다. 지정한 시각은 목록과 통계에 반영됩니다.</p>
                      </div>
                      <div className="field">
                        <label htmlFor="manual-ua">User-Agent (브라우저 정보)</label>
                        <input id="manual-ua" name="userAgent" className="input" maxLength={1024} placeholder="User-Agent 문자열 붙여넣기" />
                      </div>
                      <div className="field">
                        <label htmlFor="manual-referer">유입 경로 (Referer)</label>
                        <input id="manual-referer" name="referer" className="input" type="url" maxLength={1024} placeholder="https://example.com/" />
                      </div>
                    </fieldset>
                  </details>
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
                <button type="button" className="btn btn-ghost" onClick={() => setManualOpen(false)} disabled={manualBusy}>취소</button>
                <button type="submit" className="btn btn-primary" disabled={manualBusy || manualColumns.length === 0}>
                  {manualBusy ? "등록 중…" : "등록"}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* 검색·필터 */}
        {/* 스티키 필터바(U7 Cockpit) — 길게 스크롤해도 조건이 늘 손에 닿게 */}
        <div className="card card-pad filter-bar" style={{ marginBottom: 20, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input
            className="input"
            style={{ maxWidth: 280 }}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="검색 (이름·연락처 등 답변 내용)"
          />
          <select className="input" style={{ width: 140 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">상태 전체</option>
            {statusOptions.map((s) => (
              <option key={s.key} value={s.key}>{s.label}</option>
            ))}
          </select>
          {/* 좁은 화면에서 두 날짜 입력이 줄바꿈되지 않아 문서 폭을 넘겼다 → wrap + 축소 허용 */}
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4 }} title="접수일시(KST) 범위로 검색">
            <input className="input" type="date" style={{ width: 150, maxWidth: "100%" }} value={dateFrom} max={dateTo || undefined} onChange={(e) => setDateFrom(e.target.value)} aria-label="접수 시작일" />
            <span className="dash-sub" style={{ fontSize: 12 }}>~</span>
            <input className="input" type="date" style={{ width: 150, maxWidth: "100%" }} value={dateTo} min={dateFrom || undefined} onChange={(e) => setDateTo(e.target.value)} aria-label="접수 종료일" />
          </div>
          {(targetFilter || outboundTargets.length > 0 || leads.some(l => l.outboundWebhookStatus === "HELD")) && (
            <OutboundFilter targets={outboundTargets} value={targetFilter} onChange={setTargetFilter} />
          )}
          {allTags.length > 0 && (
            <select className="input" style={{ width: 140 }} value={tagFilter} onChange={(e) => setTagFilter(e.target.value)}>
              <option value="">태그 전체</option>
              {allTags.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          )}
          {/* 유입(출처) 필터 — 광고 URL 빌더가 붙인 파라미터로 거른다. 없으면 통째로 숨김 */}
          {utmFacets.length > 0 && (
            <>
              <select
                className="input"
                style={{ width: 140 }}
                value={utmKeyFilter}
                onChange={(e) => { setUtmKeyFilter(e.target.value); setUtmValueFilter(""); }}
                aria-label="유입 파라미터 선택"
              >
                <option value="">모든 유입</option>
                {utmFacets.map((f) => (
                  <option key={f.key} value={f.key}>{trackingKeyLabel(f.key)}</option>
                ))}
              </select>
              {utmKeyFilter && (
                <select
                  className="input"
                  style={{ width: 150 }}
                  value={utmValueFilter}
                  onChange={(e) => setUtmValueFilter(e.target.value)}
                  aria-label="유입 값 선택"
                >
                  <option value="">모든 값</option>
                  {(utmFacets.find((f) => f.key === utmKeyFilter)?.values ?? []).map((v) => (
                    <option key={v.value} value={v.value}>{v.value} ({v.count})</option>
                  ))}
                </select>
              )}
            </>
          )}
          {!trashed && uniqueFieldLabels.length > 0 && (
            <button
              className={`btn btn-sm ${dupOnly ? "btn-primary" : "btn-ghost"}`}
              onClick={() => setDupOnly((v) => !v)}
              title={`중복 판정 항목: ${uniqueFieldLabels.join(", ")}`}
            >
              중복만 보기{dupIds.size ? ` (${dupIds.size})` : ""}
            </button>
          )}
          {!trashed && leads.some((l) => l.advertiserSeenAt) && (
            <button
              className={`btn btn-sm ${advUnseenOnly ? "btn-primary" : "btn-ghost"}`}
              onClick={() => setAdvUnseenOnly((v) => !v)}
              title="광고주가 아직 열어보지 않은 리드만 표시"
            >
              광고주 미확인만
            </button>
          )}
          {(q || statusFilter || targetFilter || dupOnly || advUnseenOnly || tagFilter || utmKeyFilter || dateFrom || dateTo) && (
            <button className="btn btn-ghost btn-sm" onClick={() => { setQ(""); setStatusFilter(""); setTargetFilter(""); setDupOnly(false); setAdvUnseenOnly(false); setTagFilter(""); setUtmKeyFilter(""); setUtmValueFilter(""); setDateFrom(""); setDateTo(""); }}>필터 초기화</button>
          )}
          {!trashed && (
            <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span className="dash-sub" style={{ fontSize: 12 }}>일괄 등록</span>
              <button className="btn btn-ghost btn-sm" onClick={() => downloadLeadTemplate(formId, "xlsx", form?.name || "lead")}>양식(엑셀)</button>
              <button className="btn btn-ghost btn-sm" onClick={() => downloadLeadTemplate(formId, "csv", form?.name || "lead")}>양식(CSV)</button>
              <button className="btn btn-primary btn-sm" onClick={() => fileRef.current?.click()}>파일 가져오기</button>
              <input ref={fileRef} type="file" accept=".xlsx,.csv" hidden onChange={onImportFile} />
              <button className="btn btn-primary btn-sm" onClick={openManual} title="항목을 직접 입력해 리드 1건을 추가합니다 (알림 없음)">수기 등록</button>
            </div>
          )}
        </div>

        {loading ? (
          <Loading />
        ) : filtered.length === 0 ? (
          <div className="card card-pad empty-state">
            <p>
              {trashed
                ? "휴지통이 비어 있습니다."
                : leads.length === 0
                  ? "아직 수집된 리드가 없습니다."
                  : "조건에 맞는 리드가 없습니다."}
            </p>
            {!trashed && leads.length === 0 && (
              <button className="btn btn-primary" onClick={() => window.open(publicUrl, "_blank")}>공개 리드폼 열어서 테스트 제출</button>
            )}
          </div>
        ) : (
          <>
          {/* 일괄 작업 바(2026-08-08) — 전체선택은 항상, 액션은 선택이 있을 때만 */}
          <div className="il-bulk" style={{ padding: "0 2px 10px" }}>
            <label className="bulk-check">
              <input type="checkbox" checked={sel.allSelected} onChange={sel.toggleAll} />
              전체 선택
            </label>
            {sel.count > 0 && (
              <>
                <span className="bulk-count">{sel.count}건</span>
                {trashed ? (
                  <>
                    <button className="btn btn-ghost btn-sm" disabled={bulkBusy}
                      onClick={() => runBulkAction("복원", () => bulkRestoreLeads([...sel.selected]))}>
                      복원
                    </button>
                    <button className="btn btn-ghost btn-sm danger" disabled={bulkBusy}
                      onClick={() => runBulkAction("영구 삭제", () => bulkPermanentDeleteLeads([...sel.selected]),
                        `${sel.count}건을 영구 삭제할까요? 되돌릴 수 없습니다.`)}>
                      영구 삭제
                    </button>
                  </>
                ) : (
                  <>
                    {outboundEnabled && (
                      <button className="btn btn-ghost btn-sm" disabled={bulkBusy} aria-expanded={randomOpen}
                        onClick={() => {
                          setWindowStart(koreaInput(Date.now() + 60000));
                          setWindowEnd(koreaInput(Date.now() + 3600000));
                          setRandomOpen(!randomOpen);
                        }}>
                        지정한 시간 내 랜덤하게 전송
                      </button>
                    )}
                    <select className="input bulk-select" value="" disabled={bulkBusy}
                      onChange={(e) => e.target.value && onBulkStatusChange(e.target.value)}
                      aria-label="일괄 상태 변경">
                      <option value="">상태 변경…</option>
                      {statusOptions
                        .filter((s) => s.status !== "AS_REQUESTED")
                        .map((s) => (
                          <option key={s.key} value={s.key}>{s.label}(으)로</option>
                        ))}
                    </select>
                    {/* 확인 표시 — 리드 상태와 무관한 '내가 봤는지'만 바꾼다(V32) */}
                    <button className="btn btn-ghost btn-sm" disabled={bulkBusy}
                      onClick={() => runBulkAction("확인 처리", () => markLeadsSeen([...sel.selected]))}>
                      확인으로 변경
                    </button>
                    <button className="btn btn-ghost btn-sm" disabled={bulkBusy}
                      onClick={() => runBulkAction("휴지통 이동", () => bulkTrashLeads([...sel.selected]),
                        `${sel.count}건을 휴지통으로 이동할까요?`)}>
                      휴지통
                    </button>
                  </>
                )}
                <button className="btn btn-ghost btn-sm" disabled={bulkBusy} onClick={sel.clear}>해제</button>
              </>
            )}
          </div>

          {randomOpen && !trashed && sel.count > 0 && outboundEnabled && (
            <div className="lp-schedule">
              <strong>선택한 {sel.count}건 랜덤 전송 예약 · 한국 시간</strong>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                <label>시작 시간
                  <input className="input" type="datetime-local" value={windowStart} min={koreaInput(Date.now())}
                    onChange={(e) => setWindowStart(e.target.value)} />
                </label>
                <label>종료 시간
                  <input className="input" type="datetime-local" value={windowEnd} min={windowStart}
                    onChange={(e) => setWindowEnd(e.target.value)} />
                </label>
              </div>
              {routing && <small>전송 시점의 업체별 잔여 한도에 따라 순차 배정합니다. 재시도는 기존 업체로만 전송하며 한도가 없으면 보류됩니다.</small>}
              <small>선택한 리드를 시간대 안에 분산합니다. 성공하면 접수 시각이 예약 시각으로 변경되고 원래 시각은 이력에 남습니다.</small>
              <div>
                <button type="button" className="btn btn-primary btn-sm" disabled={bulkBusy} onClick={reserveSelected}>예약 저장</button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={bulkBusy} onClick={() => setRandomOpen(false)}>닫기</button>
              </div>
            </div>
          )}

          {/* 한 리드 = 한 줄(U3). 전체 답변·방문자정보는 줄을 클릭해 여는 상세 패널에서 본다. */}
          <div className={`flead-rows sel-on${trashed ? " trash" : ""}`} role="list">
            <div className="flead-head" aria-hidden="true">
              <span />
              <span>이름</span>
              <span>연락처</span>
              <span>답변 요약</span>
              <span>출처</span>
              <span>상태</span>
              <span>접수일시</span>
              <span />
            </div>
            {paging.pageItems.map((l) => {
              const name = pickName(l.answers);
              const phone = pickPhone(l.answers);
              const summary = summarizeAnswers(l.answers, [name, phone]);
              // 출처 칩 — media_from(자체) 우선, 없으면 utm source. 클릭하면 그 값으로 필터.
              const source = leadSource(l.utm);
              const sourceKey = l.utm?.media_from != null ? "media_from" : "source";
              return (
                <div
                  role="listitem"
                  key={l.id}
                  className={`flead-row${detailId === l.id ? " active" : ""}${sel.selected.has(l.id) ? " selected" : ""}`}
                  onClick={() => setDetailId(l.id)}
                  title="클릭하면 상세(전체 답변·방문자정보·메모)가 열립니다"
                >
                  <label className="fl-check" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={sel.selected.has(l.id)}
                      onChange={() => sel.toggle(l.id)}
                      aria-label="리드 선택"
                    />
                  </label>
                  <span className="fl-name">
                    <span className="fl-name-text">{name}</span>
                    {l.phoneVerified && (
                      <span className="fl-flag verified" title="휴대폰 문자 인증을 통과한 리드">인증</span>
                    )}
                    {!trashed && dupIds.has(l.id) && (
                      <span className="fl-flag dup" title={`중복 판정 항목: ${uniqueFieldLabels.join(", ")}`}>중복</span>
                    )}
                    {!trashed && l.advertiserSeenAt && (
                      <span
                        className="fl-flag seen"
                        title={`광고주가 ${new Date(l.advertiserSeenAt).toLocaleString("ko-KR")}에 열람`}
                      >
                        👁
                      </span>
                    )}
                  </span>
                  <span className="fl-phone">{phone ? maskPhone(phone) : "—"}</span>
                  <span className="fl-summary" title={summary}>
                    <OutboundLabel lead={l} />
                    {summary || "—"}
                    {(l.tags?.length ?? 0) > 0 && (
                      <span className="fl-tags">
                        {l.tags!.map((t) => (
                          <button
                            key={t}
                            className="fl-tag"
                            title="이 태그로 필터"
                            onClick={(e) => {
                              e.stopPropagation();
                              setTagFilter(t);
                            }}
                          >
                            #{t}
                          </button>
                        ))}
                      </span>
                    )}
                  </span>
                  <span className="fl-src" onClick={(e) => e.stopPropagation()}>
                    {source && (
                      <button
                        className="fl-src-chip"
                        title={`이 출처로 필터 — ${Object.entries(l.utm ?? {}).map(([k, v]) => `${trackingKeyLabel(k)}=${v}`).join(" · ")}`}
                        onClick={() => {
                          setUtmKeyFilter(sourceKey);
                          setUtmValueFilter(source);
                        }}
                      >
                        {source}
                      </button>
                    )}
                  </span>
                  <span className="fl-status" onClick={(e) => e.stopPropagation()}>
                    {trashed || l.statusKey === "AS_REQUESTED" ? (
                      // AS 대기 리드는 셀렉트로 못 바꾼다 — 상세 패널의 인정/거부로만 처리(통합 축 V29)
                      <span className={`pill ld-pill ld-${leadStatusClass(l.statusKey)}`}>
                        {leadStatusLabel(l.statusKey, statusNames)}
                      </span>
                    ) : (
                      <select
                        className={`lead-status-select ld-${leadStatusClass(l.statusKey)}`}
                        value={l.statusKey}
                        onChange={(e) => onStatus(l.id, e.target.value)}
                        aria-label="리드 상태"
                      >
                        {statusOptions
                          .filter((s) => s.status !== "AS_REQUESTED")
                          .map((s) => (
                            <option key={s.key} value={s.key}>{s.label}</option>
                          ))}
                      </select>
                    )}
                  </span>
                  <span className="fl-time">
                    {l.outboundScheduledAt && <small style={{ display: "block", color: "var(--indigo-strong)" }} title="한국 시간">
                      {l.outboundWebhookStatus === "PENDING" ? "예약 전송 중" : "예약 " + scheduleLabel(l.outboundScheduledAt)}
                    </small>}
                    {new Date(l.createdAt).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" })}
                  </span>
                  <span className="fl-actions" onClick={(e) => e.stopPropagation()}>
                    {trashed ? (
                      <>
                        <button className="btn btn-ghost btn-sm" onClick={() => onRestore(l.id)}>복원</button>
                        <button className="btn btn-ghost btn-sm danger" onClick={() => onPermanent(l.id)}>영구삭제</button>
                      </>
                    ) : (
                      <button className="btn btn-ghost btn-sm danger" onClick={() => onDelete(l.id)}>삭제</button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
          <Pagination total={paging.total} page={paging.page} pages={paging.pages} pageSize={paging.pageSize} onPage={paging.setPage} onPageSize={paging.setPageSize} unit="건" />
          </>
        )}
      </main>
      {detailId != null && (
        <LeadSidePanel
          key={detailId}
          leadId={detailId}
          trashed={trashed}
          formName={form?.name || "리드"}
          variant="drawer"
          onClose={() => setDetailId(null)}
          onChanged={(updated) => setLeads((prev) => prev.map((l) => (l.id === updated.id ? updated : l)))}
        />
      )}
      {/* 광고 URL 빌더 — 리드폼 단독 주소(/f/{id})용. 랜딩 목록과 같은 모달 재사용. */}
      {adUrlOpen && (
        <AdUrlBuilder
          baseUrl={publicUrl}
          title={form?.name || "리드폼"}
          onClose={() => setAdUrlOpen(false)}
        />
      )}
    </div>
  );
}
