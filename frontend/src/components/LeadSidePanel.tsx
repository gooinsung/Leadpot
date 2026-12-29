import { koreaInput, scheduleIso, scheduleLabel } from "../lib/outboundTime";
import { canRecoverPending, deliveryBlockReason, deliveryLabel, outboundEnabledForMode, routingTargets } from "../lib/outboundRouting";
import { toast } from "../lib/toast";
import { OutboundHistory, OutboundPicker } from "./OutboundLeadInfo";
import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { LeadTransferDialog } from "./LeadTransferDialog";
import { Loading } from "./Loading";
import {
  addLeadNote,
  deleteLeadNote,
  getLead,
  getLeadAdvertiserActivity,
  getLeadStatusOptions,
  listAsRequests,
  listLeadNotes,
  resolveAsRequest,
  resolveOutbound,
  retryOutboundWebhook,
  scheduleOutbound,
  ackOutboundWebhook,
  reviewOutboundWebhook,
  getForm,
  updateLeadStatus,
  updateLeadAnswers,
  updateLeadTags,
  ApiError,
  type AsRequest,
  type Lead,
  type LeadAdvertiserActivity,
  type LeadNote,
  type LeadStatusOption,
} from "../api/client";
import { leadStatusClass, pickName, pickPhone } from "../lib/leadDisplay";
import { TRACKING_KEY_LABELS, trackingKeyLabel } from "../lib/tracking";
import { useAuth } from "../lib/authContext";
import { publicSiteUrl, type FormBlock } from "@leadpot/public-ui";
import { LeadAnswerFields } from "./LeadAnswerFields";
import { buildAnswerColumns, type LeadAnswerColumn } from "../lib/answerColumns";

/** 확신 등급 배지 문구(V33). 등급 정의는 api/client.ts 의 AdvertiserActivityLevel 참고. */
const ADV_LEVEL_LABEL: Record<string, string> = {
  NOT_VIEWED: "열람 기록 없음",
  VIEWED: "열람함",
  ACTED: "열람 + 처리함",
};

function fmtDateTime(iso: string | null): string {
  if (!iso) return "-";
  return new Date(iso).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" });
}

/** 두 시각 사이 간격을 사람이 읽는 말로("29분" · "3시간" · "2일"). */
function elapsed(from: string, to: string | null): string {
  if (!to) return "-";
  const ms = new Date(to).getTime() - new Date(from).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "-";
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min}분`;
  const hour = Math.round(min / 60);
  if (hour < 48) return `${hour}시간`;
  return `${Math.round(hour / 24)}일`;
}

interface Props {
  /** 표시할 리드 id. 바뀌면 패널 내용이 교체된다. */
  leadId: number;
  /** 헤더에 보여줄 리드폼 이름(없으면 생략). */
  formName?: string;
  /**
   * pane   = 통합 인박스 스플릿 뷰의 오른쪽 상세(상시 표시, 2단 그리드 — 가이드 §4)
   * drawer = 일반 페이지 우측에 겹치는 서랍(목록 맥락 유지, 딤 배경 없음)
   */
  variant?: "pane" | "drawer";
  onClose: () => void;
  /** 상태·태그·메모 변경 후 최신 리드를 부모에게 알린다(목록 갱신용). */
  onChanged?: (lead: Lead) => void;
  /** 폼별 뷰로 가는 링크 표시(통합 인박스에서만 의미 있음). */
  showFormLink?: boolean;
  trashed?: boolean;
}

/**
 * 리드 상세 패널 (U2 → 리디자인 §4) — 통합 인박스(스플릿 pane)와 폼별 목록(서랍)이 함께 쓴다.
 * pane 은 히어로 헤더(폼명·#id / 이름 / 연락처·접수일시 / [폼에서 열기][유효로 확정]) +
 * 2단 그리드(답변·방문자 | 상태·태그·메모)로 배치가 다르고, 내용(섹션)은 두 변형이 공유한다.
 */
export function LeadSidePanel({
  leadId,
  formName,
  variant = "pane",
  onClose,
  onChanged,
  showFormLink,
  trashed = false,
}: Props) {
  const { user } = useAuth();
  const [lead, setLead] = useState<Lead | null>(null);
  const [notes, setNotes] = useState<LeadNote[]>([]);
  const [loading, setLoading] = useState(true);
  const [memo, setMemo] = useState("");
  // 광고주메모(공유) / 마케터메모(전용) 선택 — 기본은 내부용(실수로 새어나가지 않게).
  const [memoShared, setMemoShared] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [schedule, setSchedule] = useState<string | null>(null);
  const [scheduleError, setScheduleError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // 통합 상태 축(V29): 고정 4 + 이 폼 광고주의 커스텀. 폼별로 다르므로 리드마다 다시 불러온다.
  const [options, setOptions] = useState<LeadStatusOption[]>([]);
  const [asHistory, setAsHistory] = useState<AsRequest[]>([]);
  const [asNote, setAsNote] = useState("");
  // 광고주가 이 리드를 보기는 했는지(V33). 실패해도 상세 자체는 떠야 하므로 null 로 두고 섹션만 접는다.
  const [advActivity, setAdvActivity] = useState<LeadAdvertiserActivity | null>(null);
  const [advOpen, setAdvOpen] = useState(false);
  // 이 리드의 리드폼에 외부 API 전달이 켜져 있는지 — 한 번도 전송 안 된 리드에 [지금 전송]을 띄울지 판단한다.
  const [outboundConfig, setOutboundConfig] = useState<Record<string, unknown> | null>(null);
  const [targetId, setTargetId] = useState("");
  const routing = outboundConfig?.outboundMode === "ROUND_ROBIN";
  const targets = routingTargets(outboundConfig).filter(t => t.enabled !== false);
  const outboundEnabled = outboundEnabledForMode(outboundConfig) &&
    (routing || !!(outboundConfig?.outboundWebhookUrl as string | undefined)?.trim());
  const webhookStatus = lead?.outboundWebhookStatus;
  const failedOrHeld = webhookStatus === "FAILED" || webhookStatus === "HELD";
  const needsReview = webhookStatus === "SUCCESS" ? !!lead?.outboundWebhookReviewAt : failedOrHeld && !lead?.outboundWebhookAckedAt;
  const reserved = lead?.outboundScheduledAt;
  const blockReason = lead && outboundConfig ? deliveryBlockReason(lead, routing) : "";
  const canSend = outboundEnabled && !blockReason;
  const recoverPending = outboundEnabled && lead && canRecoverPending(lead, routing);
  const canSendNow = (canSend && !reserved) || recoverPending;
  const routedSuccess = routing && webhookStatus === "SUCCESS" && !!lead?.outboundTargetId;
  const canPick = canSend && routing && !reserved && schedule === null &&
    (routedSuccess || (!lead?.outboundTargetId && (!webhookStatus || webhookStatus === "HELD")));
  const selectedTarget = canPick ? targets.find(t => t.id === targetId) : undefined;
  // 답변 수정 — 입력칸은 이 리드의 리드폼 항목에서 만든다(선택형은 선택형 그대로).
  const [formBlocks, setFormBlocks] = useState<FormBlock[]>([]);
  const [transferring, setTransferring] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editValues, setEditValues] = useState<Record<string, string>>({});

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [l, n, as, adv] = await Promise.all([
        getLead(leadId),
        listLeadNotes(leadId),
        listAsRequests(leadId).catch(() => [] as AsRequest[]),
        getLeadAdvertiserActivity(leadId).catch(() => null),
      ]);
      setLead(l);
      setNotes(n);
      setAsHistory(as);
      setAdvActivity(adv);
      getLeadStatusOptions(l.formId).then(setOptions).catch(() => setOptions([]));
      setOutboundConfig(null);
      setTargetId("");
      getForm(l.formId)
        .then((f) => {
          setFormBlocks(f.blocks);
          setOutboundConfig(f.settingsConfig ?? {});
        })
        .catch(() => setOutboundConfig(null));
      return l;
    } catch {
      setLead(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [leadId]);

  useEffect(() => {
    setSchedule(null);
    setScheduleError("");
    setMemo("");
    setTagInput("");
    setEditing(false);
    setFormBlocks([]);
    setAdvOpen(false);
    reload();
  }, [reload]);

  // 순차 분배는 배정 후 비동기 전송한다. 상세를 열어 둔 동안만 잠시 결과를 확인한다.
  const reflectDelivery = useEffectEvent((updated: Lead) => {
    setLead(updated);
    onChanged?.(updated);
  });
  useEffect(() => {
    if (webhookStatus !== "PENDING" || busy) return;
    let active = true;
    let remaining = 12;
    async function check() {
      const updated = await getLead(leadId).catch(() => null);
      if (!active) return;
      if (updated && updated.outboundWebhookStatus !== "PENDING") {
        reflectDelivery(updated);
      } else if (--remaining > 0) {
        timer = window.setTimeout(check, 2500);
      }
    }
    let timer = window.setTimeout(check, 2000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [leadId, webhookStatus, busy]);

  // ESC 로 닫기 (pane 은 상시 표시라 서랍에서만 의미가 있지만 무해)
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !transferring) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, transferring]);

  async function changeStatus(opt: LeadStatusOption) {
    if (!lead || opt.key === lead.statusKey || busy) return;
    setBusy(true);
    setError("");
    try {
      await updateLeadStatus(leadId, opt.status, opt.customStatusId);
      const fresh = await reload(); // 상태변경 SYSTEM 이력이 서버에 쌓이므로 다시 읽는다
      if (fresh) onChanged?.(fresh);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "상태를 변경하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  /** AS 인정(→무효·환급) / 거부(→유효 확정). */
  async function resolveAs(accept: boolean) {
    if (!lead || busy) return;
    setBusy(true);
    setError("");
    try {
      await resolveAsRequest(leadId, accept, asNote.trim());
      setAsNote("");
      const fresh = await reload();
      if (fresh) onChanged?.(fresh);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "AS 처리에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function changeSchedule(cancel: boolean) {
    if (!lead || busy) return;
    const at = cancel ? null : scheduleIso(schedule ?? "");
    if (at !== null && (!at || Date.parse(at) <= Date.now())) {
      setScheduleError("현재보다 이후 시각을 선택해주세요.");
      return;
    }
    setBusy(true);
    setScheduleError("");
    try {
      const updated = await scheduleOutbound(leadId, at);
      setLead(updated);
      setSchedule(null);
      onChanged?.(updated);
    } catch (e) {
      setScheduleError(e instanceof ApiError ? e.message : "예약을 변경하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function retryWebhook() {
    if (!lead || busy || !canSendNow || schedule !== null) return;
    if (routedSuccess) {
      if (!selectedTarget) return;
      const warning = selectedTarget.id === lead.outboundTargetId
        ? "같은 업체에 중복 접수될 수 있습니다."
        : "이 업체에 개인정보를 제공할 수 있는지 확인해주세요.";
      if (!window.confirm(`#${lead.id} 리드를 ${selectedTarget.name}에 지금 재전송할까요?\n${warning} 성공하면 선택한 업체 한도에서 1건이 차감됩니다.`)) return;
    } else if (selectedTarget && !window.confirm(`#${lead.id} 리드를 ${selectedTarget.name}에 지정 전송할까요? 업체 한도는 그대로 적용됩니다.`)) return;
    setBusy(true);
    setScheduleError("");
    try {
      const updated = await retryOutboundWebhook(leadId, selectedTarget?.id);
      if (updated.outboundWebhookStatus === "PENDING") {
        toast.info(`#${leadId} 전송 요청을 등록했습니다. 수신 결과는 잠시 후 확인해주세요.`);
      }
      setTargetId("");
      setLead(updated);
      onChanged?.(updated);
    } catch (e) {
      setScheduleError(e instanceof ApiError ? e.message : "전송에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function resolveDelivery(success: boolean) {
    if (!lead || busy || webhookStatus !== "UNKNOWN") return;
    const outcome = success ? "수신 완료로 확정하고 성공 건수에 반영합니다." : "미수신으로 확정하고 확보해 둔 한도를 반환합니다.";
    if (!window.confirm(`#${lead.id} · ${lead.outboundTargetName ?? "담당 업체"}에 수신 여부를 확인하셨나요?\n${outcome} 이 작업은 전송을 실행하지 않습니다.`)) return;
    setBusy(true);
    setScheduleError("");
    try {
      const updated = await resolveOutbound(leadId, success);
      setLead(updated);
      listLeadNotes(leadId).then(setNotes).catch(() => {});
      onChanged?.(updated);
      toast.success(success ? "수신 완료로 확정했습니다." : "미수신으로 확정했습니다.");
    } catch (e) {
      setScheduleError(e instanceof ApiError ? e.message : "수신 결과를 확정하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  // 실패·보류는 확인 시 목록에서 제외하고, 성공은 미확인으로 표시한 경우에만 목록에 넣는다.
  async function ackWebhook(ack: boolean) {
    if (!lead || busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = lead.outboundWebhookStatus === "SUCCESS"
        ? await reviewOutboundWebhook(leadId, !ack)
        : await ackOutboundWebhook(leadId, ack);
      setLead(updated);
      onChanged?.(updated);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "전달 확인 상태를 변경하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  /**
   * 수정 입력칸 — 리드에 남은 답변 순서대로(지금 폼 항목이면 그 입력형, 폼에서 지워진 항목이면 글자 입력),
   * 그 뒤에 접수 이후 폼에 새로 생긴 항목. 계산기 결과(calc)는 사람이 고치는 값이 아니라 뺀다.
   */
  function editColumns(): LeadAnswerColumn[] {
    if (!lead) return [];
    const formCols = buildAnswerColumns(formBlocks);
    const byLabel = new Map(formCols.map((c) => [c.label, c]));
    const out: LeadAnswerColumn[] = [];
    const seen = new Set<string>();
    for (const a of lead.answers) {
      if (!a.label || seen.has(a.label) || a.fieldType === "calc") continue;
      seen.add(a.label);
      out.push(byLabel.get(a.label) ?? { label: a.label, fieldType: a.fieldType === "textarea" ? "textarea" : "text", required: false });
    }
    for (const c of formCols) if (!seen.has(c.label)) out.push(c);
    return out;
  }

  function startEdit() {
    if (!lead) return;
    const v: Record<string, string> = {};
    for (const a of lead.answers) {
      if (a.label && a.fieldType !== "calc" && !(a.label in v)) v[a.label] = a.value ?? "";
    }
    setEditValues(v);
    setError("");
    setEditing(true);
  }

  async function saveEdit() {
    if (!lead || busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await updateLeadAnswers(lead.id, editValues);
      setLead(updated);
      setEditing(false);
      onChanged?.(updated);
      listLeadNotes(lead.id).then(setNotes).catch(() => {});
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "수정에 실패했습니다. 입력값을 확인해주세요.");
    } finally {
      setBusy(false);
    }
  }

  async function saveTags(next: string[]) {
    if (!lead) return;
    setBusy(true);
    const before = lead;
    setLead({ ...lead, tags: next }); // 낙관적 반영
    try {
      const updated = await updateLeadTags(leadId, next);
      setLead(updated);
      onChanged?.(updated);
    } catch {
      setLead(before);
    } finally {
      setBusy(false);
    }
  }

  function addTag() {
    const v = tagInput.trim();
    setTagInput("");
    if (!v || (lead?.tags ?? []).includes(v)) return;
    void saveTags([...(lead?.tags ?? []), v]);
  }

  async function submitMemo() {
    const body = memo.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      const note = await addLeadNote(leadId, body, memoShared);
      setNotes((prev) => [...prev, note]);
      setMemo("");
    } finally {
      setBusy(false);
    }
  }

  async function removeNote(noteId: number) {
    setNotes((prev) => prev.filter((n) => n.id !== noteId)); // 낙관적 제거
    try {
      await deleteLeadNote(leadId, noteId);
    } catch {
      listLeadNotes(leadId).then(setNotes).catch(() => {});
    }
  }

  const tags = lead?.tags ?? [];
  const split = variant === "pane";
  const validOpt = options.find((o) => o.status === "VALID");
  const canConfirmValid =
    !!lead && !!validOpt && lead.statusKey !== "VALID" && lead.statusKey !== "AS_REQUESTED";

  /* ---------- 섹션 (두 변형이 공유) ---------- */

  /** 좁은 화면(모바일)에서만 보이는 전화 걸기 버튼 — 휴대폰에선 리드를 열면 대부분 바로 전화한다. PC 에선 CSS 가 숨긴다. */
  const phone = lead ? pickPhone(lead.answers) : null;
  const callButton = phone && (
    <a className="btn ip-call-m" href={`tel:${phone.replace(/[^\d+]/g, "")}`}>
      📞 전화 걸기 <span className="tnum">{phone.replace(/^(\d{3})(\d{3,4})(\d{4})$/, "$1-$2-$3")}</span>
    </a>
  );

  const answersSection = lead && (
    <div className="card card-pad ip-answers">
      <div className="ip-section-head">
        <div className="ip-section-label" style={{ marginTop: 0, marginBottom: 0 }}>답변</div>
        {!editing && (
          <div className="ip-answer-actions">
            {!trashed && (
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy}
                onClick={() => setTransferring(true)}>
                다른 리드폼으로 접수
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={startEdit} disabled={busy || formBlocks.length === 0}>
              수정
            </button>
          </div>
        )}
      </div>
      {transferring && !trashed && (
        <LeadTransferDialog
          lead={lead}
          onClose={() => setTransferring(false)}
          onSuccess={(created) => {
            setTransferring(false);
            toast.success(`다른 리드폼에 새 리드 #${created.id}로 접수했습니다.`);
            listLeadNotes(lead.id).then(setNotes).catch(() => {});
            onChanged?.(lead);
          }}
        />
      )}
      {editing ? (
        <>
          <LeadAnswerFields
            columns={editColumns()}
            values={editValues}
            disabled={busy}
            onChange={(label, value) => setEditValues((v) => ({ ...v, [label]: value }))}
          />
          <p className="dash-sub" style={{ margin: "2px 0 0", fontSize: 12 }}>
            바뀐 내용은 아래 이력에 남습니다(마케터만 보임). 구글시트·외부 API 로는 다시 보내지 않습니다.
          </p>
          <div className="ip-actions">
            <button className="btn btn-ghost btn-sm" onClick={() => { setEditing(false); setError(""); }} disabled={busy}>
              취소
            </button>
            <button className="btn btn-primary btn-sm" onClick={saveEdit} disabled={busy}>
              {busy ? "저장 중…" : "저장"}
            </button>
          </div>
        </>
      ) : (
        lead.answers.map((a, i) => (
          <div key={`${a.label}-${i}`} className="ip-answer">
            <span className="ip-k">{a.label}</span>
            <span className="ip-v">{a.value || "-"}</span>
          </div>
        ))
      )}
    </div>
  );

  /**
   * '유입' = 리드가 들어온 실제 랜딩 주소. Referer 헤더는 브라우저 정책상 도메인까지만 오는 경우가
   * 많아(https://sub.leadpot.kr/) 랜딩 id 로 주소를 만든다. 랜딩이 없으면(폼 직접 링크) Referer 로 대신한다.
   */
  const landingUrl = lead
    ? lead.landingPageId != null && user?.subdomain
      ? publicSiteUrl(user.subdomain, lead.landingPageId)
      : lead.referer
    : null;
  /** 출처(유입 파라미터) — 키 라벨 순서(자체 파라미터 먼저)대로, 빈 값은 뺀다. */
  const labelOrder = Object.keys(TRACKING_KEY_LABELS);
  const utmEntries = Object.entries(lead?.utm ?? {})
    .filter(([, v]) => v != null && String(v).trim() !== "")
    .sort(([a], [b]) => (labelOrder.indexOf(a) + 1 || 99) - (labelOrder.indexOf(b) + 1 || 99));

  const visitorSection = lead && (
    <div className="card card-pad ip-answers">
      <div className="ip-section-label" style={{ marginTop: 0 }}>방문자</div>
      {lead.phoneVerified && (
        <div className="ip-answer">
          <span className="ip-k">휴대폰 인증</span>
          <span className="ip-v">✓ 문자 인증 완료</span>
        </div>
      )}
      <div className="ip-answer">
        <span className="ip-k">기기</span>
        <span className="ip-v">{[lead.device, lead.os, lead.browser].filter(Boolean).join(" · ") || "-"}</span>
      </div>
      <div className="ip-answer">
        <span className="ip-k">IP · 언어</span>
        <span className="ip-v">{`${lead.submitterIp ?? "-"} · ${lead.language ?? "-"}`}</span>
      </div>
      {landingUrl && (
        <div className="ip-answer">
          <span className="ip-k">유입</span>
          <span className="ip-v">
            <a href={landingUrl} target="_blank" rel="noreferrer">{landingUrl}</a>
          </span>
        </div>
      )}
      {utmEntries.length > 0 && (
        <div className="ip-answer">
          <span className="ip-k">출처</span>
          <span className="ip-v ip-utm-tags">
            {utmEntries.map(([k, v]) => (
              <span key={k} className="badge ip-utm-tag">
                <span className="ip-utm-k">{trackingKeyLabel(k)}:</span> {String(v)}
              </span>
            ))}
          </span>
        </div>
      )}
    </div>
  );

  /**
   * 아웃바운드 웹훅(외부 API 전달) 최신 결과 — 시도한 적 있을 때, 또는 연동이 켜진 리드폼의 미전송 리드일 때 보인다.
   * 미전송 = 연동을 켜기 전에 들어온 리드 → [지금 전송]으로 바로 보낸다(사용자 지시 2026-11-06).
   */
  const webhookSection = lead && (webhookStatus || lead.outboundWebhookSentAt || outboundEnabled || reserved) && (
    <div className={split ? "card card-pad" : ""}>
      <div className="ip-section-label" style={split ? { marginTop: 0 } : undefined}>외부 API 전달</div>
      {(lead.outboundTargetName || (routing && (!webhookStatus || webhookStatus === "HELD"))) && (
        <div className="ip-answer">
          <span className="ip-k">배정 업체</span>
          <span className="ip-v">{lead.outboundTargetName || "미배정"}</span>
        </div>
      )}
      <div className="ip-answer">
        <span className="ip-k">결과</span>
        <span className="ip-v" aria-live="polite">
          <span className={`badge ${webhookStatus === "SUCCESS" ? "b-normal" : webhookStatus === "FAILED" || webhookStatus === "UNKNOWN" ? "b-bad" : ""}`}>
            {deliveryLabel(webhookStatus)}
            {lead.outboundWebhookCode != null && ` · HTTP ${lead.outboundWebhookCode}`}
          </span>
        </span>
      </div>
      {lead.outboundWebhookSentAt && (
        <div className="ip-answer">
          <span className="ip-k">{webhookStatus === "PENDING" ? "대기 등록" : webhookStatus === "HELD" ? "보류 시각" : "전송 시각"}</span>
          <span className="ip-v">{fmtDateTime(lead.outboundWebhookSentAt)}</span>
        </div>
      )}
      {lead.outboundWebhookResponse && (
        <div className="ip-answer">
          <span className="ip-k">{webhookStatus === "HELD" ? "보류 사유" : "응답값"}</span>
          <span className="ip-v" style={{ wordBreak: "break-all" }}>{lead.outboundWebhookResponse}</span>
        </div>
      )}
      {failedOrHeld && lead.outboundWebhookAckedAt && (
        <div className="ip-answer">
          <span className="ip-k">확인 시각</span>
          <span className="ip-v">{fmtDateTime(lead.outboundWebhookAckedAt)}</span>
        </div>
      )}
      {webhookStatus === "SUCCESS" && lead.outboundWebhookReviewAt && (
        <div className="ip-answer">
          <span className="ip-k">전달 미확인</span>
          <span className="ip-v">{fmtDateTime(lead.outboundWebhookReviewAt)}</span>
        </div>
      )}
      {!webhookStatus && !reserved && (
        <p className="dash-sub" style={{ margin: "4px 0 0" }}>외부 API 전달 연동을 켜기 전에 들어온 DB입니다.</p>
      )}
      {webhookStatus === "UNKNOWN" ? (
        <p className="dash-sub">수신 여부가 불분명해 한도 1건을 확보해 두었습니다. 업체에 확인한 뒤 결과를 확정해주세요.</p>
      ) : recoverPending ? (
        <p className="dash-sub">일괄 전송 대기 중입니다. 중복 접수를 피하려면 전송이 중단됐고 업체에서 받지 못한 경우에만 재시도해주세요.</p>
      ) : blockReason ? (
        <p className="dash-sub">{blockReason}</p>
      ) : webhookStatus === "HELD" && !reserved ? (
        <p className="dash-sub">보류된 리드는 자동으로 다시 보내지 않습니다. 전송 설정과 한도를 확인한 뒤 직접 전송하거나 예약해주세요.</p>
      ) : routedSuccess && !reserved && schedule === null ? (
        <p className="dash-sub">지금 재전송할 업체를 선택하세요. 기존 전송 이력은 유지됩니다.</p>
      ) : routing && webhookStatus === "FAILED" && (
        <p className="dash-sub">재시도는 기존 배정 업체로만 가능합니다.</p>
      )}
      {canPick && (
        <OutboundPicker formId={lead.formId} targets={targets} value={targetId} busy={busy} previousId={routedSuccess ? lead.outboundTargetId : null}
          onChange={id => { setTargetId(id); setScheduleError(""); }} />
      )}
      {reserved && (
        <div className="ip-answer">
          <span className="ip-k">{webhookStatus === "PENDING" ? "예약 전송 중" : "전송 예약"}</span>
          <span className="ip-v">{scheduleLabel(reserved)} (한국 시간)</span>
        </div>
      )}
      {canSend && schedule !== null && (
        <div className="lp-schedule">
          <label>전송 일시 (한국 시간)
            <input aria-label="전송 일시" className="input" type="datetime-local" value={schedule}
              min={koreaInput(Date.now())} onChange={(e) => setSchedule(e.target.value)} />
          </label>
          {routing && <small>{lead.outboundTargetId ? "기존 배정 업체로만 전송합니다." : "전송 시점에 업체를 순차 배정합니다."} 한도가 없으면 보류됩니다.</small>}
          <small>성공하면 접수 시각이 예약 시각으로 바뀌고 이전 시각은 이력에 남습니다.</small>
          {webhookStatus === "SUCCESS" && <strong>이미 성공한 건입니다. 수신처에 중복 접수될 수 있습니다.</strong>}
          <div>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => changeSchedule(false)}>예약 저장</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => { setSchedule(null); setScheduleError(""); }}>닫기</button>
          </div>
        </div>
      )}
      {scheduleError && <p role="alert" className="auth-error">{scheduleError}</p>}
      <div className="ip-actions">
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          {webhookStatus === "UNKNOWN" && (
            <>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => resolveDelivery(true)}>수신 완료로 확정</button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => resolveDelivery(false)}>미수신으로 확정</button>
            </>
          )}
          {canSendNow && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy || schedule !== null || (routedSuccess && !selectedTarget)} onClick={retryWebhook}>
              {routedSuccess ? "지금 재전송"
                : recoverPending || webhookStatus === "FAILED" || webhookStatus === "SUCCESS" ? "재시도" : "지금 전송"}
            </button>
          )}
          {schedule === null && webhookStatus !== "PENDING" && (
            <>
              {canSend && <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !!selectedTarget}
                onClick={() => { setScheduleError(""); setSchedule(koreaInput(reserved ? Date.parse(reserved) : Date.now() + 600000)); }}>
                {reserved ? "예약 변경" : "전송 예약"}
              </button>}
              {reserved && <button type="button" className="btn btn-ghost btn-sm danger" disabled={busy}
                onClick={() => changeSchedule(true)}>예약 취소</button>}
            </>
          )}
          {(failedOrHeld || webhookStatus === "SUCCESS") && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy}
              onClick={() => ackWebhook(needsReview)}
              title={needsReview
                ? "전송 결과를 유지하고 전달 실패·미확인 목록에서 뺍니다."
                : "재전송 없이 전달 실패·미확인 목록에 추가합니다."}
            >
              {needsReview ? "확인으로 처리" : "미확인으로 처리"}
            </button>
          )}
        </div>
      </div>
      {lead.outboundTargetId && <OutboundHistory leadId={lead.id} status={lead.outboundWebhookStatus} />}
    </div>
  );

  const statusTagsSection = lead && (
    <div className={split ? "card card-pad" : ""}>
      {/* 상태 — 통합 축(V29). 유효로 넘기면 과금(단가 차감)이 확정된다. */}
      <div className="ip-section-label" style={split ? { marginTop: 0 } : undefined}>상태</div>
      {lead.statusKey === "AS_REQUESTED" ? (
        <p className="dash-sub" style={{ margin: "0 0 6px" }}>
          AS 처리 대기 중입니다. 아래 <b>AS 요청</b>에서 인정/거부로 처리하세요.
        </p>
      ) : (
        <div className="ip-status-picker">
          {options.map((s) => (
            <button
              key={s.key}
              type="button"
              className={`chip ld-chip ld-${leadStatusClass(s.key)}${lead.statusKey === s.key ? " on" : ""}`}
              disabled={busy || s.status === "AS_REQUESTED"}
              onClick={() => changeStatus(s)}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
      {split && (
        <p className="dash-sub" style={{ fontSize: 12, margin: "10px 0 0" }}>
          유효로 확정하면 광고주 잔액에서 단가가 차감됩니다.
        </p>
      )}

      {/* 태그 */}
      <div className="ip-section-label">태그</div>
      <div className="ip-tags">
        {tags.map((t) => (
          <span key={t} className="badge ip-tag">
            {t}
            <button className="tag-x" onClick={() => saveTags(tags.filter((x) => x !== t))} disabled={busy} aria-label={`${t} 태그 제거`}>
              ×
            </button>
          </span>
        ))}
        <input
          className="input ip-tag-input"
          value={tagInput}
          onChange={(e) => setTagInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addTag();
            }
          }}
          placeholder="태그 입력 후 Enter"
          maxLength={40}
        />
      </div>
    </div>
  );

  /**
   * 광고주 확인(V33) — "보낸 리드를 광고주가 보기는 했나".
   * 확인/미확인 한 비트가 아니라 <b>언제·몇 번 봤고 처리까지 했는지</b>를 보여준다.
   * 배정된 광고주가 없으면(또는 조회 실패) 아예 그리지 않는다.
   */
  const advertiserSection = lead && advActivity && advActivity.level !== "NO_ADVERTISER" && (
    <div className={split ? "card card-pad" : ""}>
      <div className="ip-section-label" style={split ? { marginTop: 0 } : undefined}>광고주 확인</div>
      <div className={`adv-seen lv-${advActivity.level.toLowerCase()}`}>
        <span className="adv-seen-badge">{ADV_LEVEL_LABEL[advActivity.level]}</span>
        <span className="adv-seen-who">
          {advActivity.advertiserName}
          {!advActivity.advertiserActive && " · 비활성 계정"}
        </span>
      </div>
      <p className="dash-sub adv-seen-line">
        {advActivity.level === "NOT_VIEWED" ? (
          <>
            포털에서 연 기록이 없습니다.{" "}
            {advActivity.advertiserLastLoginAt
              ? `마지막 로그인 ${fmtDateTime(advActivity.advertiserLastLoginAt)}.`
              : "포털에 로그인한 적이 없습니다."}
            <br />
            알림톡·구글시트로만 처리했을 수도 있어 <b>안 봤다는 확정은 아닙니다.</b>
          </>
        ) : (
          <>
            {fmtDateTime(advActivity.firstViewedAt)} 최초 열람
            {` (접수 ${elapsed(lead.createdAt, advActivity.firstViewedAt)} 뒤)`}
            {advActivity.viewCount > 1 && ` · 열람 ${advActivity.viewCount}회`}
            {advActivity.lastViewedAt !== advActivity.firstViewedAt &&
              ` · 최근 ${fmtDateTime(advActivity.lastViewedAt)}`}
            {advActivity.acted && <><br />상태 변경·메모까지 남겼습니다.</>}
          </>
        )}
      </p>
      {advActivity.entries.length > 0 && (
        <>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdvOpen((v) => !v)}>
            {advOpen ? "이력 접기" : `이력 ${advActivity.entries.length}건 보기`}
          </button>
          {advOpen && (
            <ul className="ip-notes adv-seen-log">
              {advActivity.entries.map((e) => (
                <li key={e.id} className="ip-note sys">
                  <span className="ip-note-meta">
                    {e.actionLabel}
                    {" · "}
                    {fmtDateTime(e.createdAt)}
                    {e.ip && ` · ${e.ip}`}
                  </span>
                  {e.detail && <div>{e.detail}</div>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );

  const asSection = asHistory.length > 0 && (
    <div className={split ? "card card-pad" : ""}>
      <div className="ip-section-label" style={split ? { marginTop: 0 } : undefined}>AS 요청</div>
      <div className={split ? "ip-answers" : "card card-pad ip-answers"}>
        {asHistory.map((r) => (
          <div key={r.id} style={{ display: "grid", gap: 4, paddingBottom: 8 }}>
            <span className="ip-note-meta">
              {r.status === "OPEN" ? "⏳ 처리 대기" : r.status === "ACCEPTED" ? "✅ 인정(무효 처리)" : "❌ 거부(유효 확정)"}
              {" · "}
              {new Date(r.createdAt).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" })}
            </span>
            <div>사유: {r.reason}</div>
            {r.evidenceUrls.length > 0 && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {r.evidenceUrls.map((u) => (
                  <a key={u} href={u} target="_blank" rel="noreferrer">
                    <img src={u} alt="증빙" style={{ width: 64, height: 64, objectFit: "cover", borderRadius: 6 }} />
                  </a>
                ))}
              </div>
            )}
            {r.resolutionNote && <div className="dash-sub">처리 코멘트: {r.resolutionNote}</div>}
            {r.status === "OPEN" && (
              <div style={{ display: "grid", gap: 6, marginTop: 4 }}>
                <input
                  className="input"
                  value={asNote}
                  onChange={(e) => setAsNote(e.target.value)}
                  placeholder="처리 코멘트 (선택)"
                  maxLength={500}
                />
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => resolveAs(true)}>
                    AS 인정 → 무효(환급)
                  </button>
                  <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => resolveAs(false)}>
                    거부 → 유효 확정
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );

  const notesSection = lead && (
    <div className={split ? "card card-pad" : ""}>
      <div className="ip-section-label" style={split ? { marginTop: 0 } : undefined}>메모 · 이력</div>
      {notes.length > 0 && (
        <ul className="ip-notes">
          {notes.map((n) => (
            <li key={n.id} className={`ip-note${n.kind === "SYSTEM" ? " sys" : ""}`}>
              <span className="ip-note-meta">
                {n.kind === "SYSTEM" ? "이력" : n.sharedWithAdvertiser ? "광고주메모" : "마케터메모"}
                {/* 작성자 역할 표기(2026-08-08 확정): 마케터/광고주 */}
                {n.authorRole === "ADVERTISER" && " · 광고주"}
                {n.authorRole === "MARKETER" && n.kind === "MEMO" && " · 마케터"}
                {" · "}
                {new Date(n.createdAt).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" })}
                {n.authorDeleted && " · 삭제된 광고주"}
                {n.kind === "MEMO" && (
                  <button className="tag-x ip-note-x" onClick={() => removeNote(n.id)} aria-label="메모 삭제">×</button>
                )}
              </span>
              <div className="ip-note-body">{n.body}</div>
            </li>
          ))}
        </ul>
      )}
      <textarea
        className="input"
        rows={2}
        value={memo}
        onChange={(e) => setMemo(e.target.value)}
        placeholder={memoShared ? "광고주메모 추가… (광고주에게도 보입니다)" : "마케터메모 추가… (나만 봅니다)"}
      />
      <div className="ip-actions">
        <label className="dash-sub" style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
          <input type="checkbox" checked={memoShared} onChange={(e) => setMemoShared(e.target.checked)} />
          광고주와 공유
        </label>
        <button className="btn btn-primary btn-sm" onClick={submitMemo} disabled={busy || !memo.trim()}>메모 저장</button>
      </div>
    </div>
  );

  const errorLine = error && (
    <p style={{ margin: "4px 0 0", color: "var(--danger, #e5484d)", fontSize: 13 }}>{error}</p>
  );

  /* ---------- pane(스플릿) 배치 ---------- */
  if (split) {
    return (
      <aside className="inbox-panel ip-split" aria-label="리드 상세">
        {loading && !lead ? (
          <Loading />
        ) : !lead ? (
          <p className="inbox-empty">불러오지 못했습니다.</p>
        ) : (
          <>
            <div className="ip-hero">
              <div className="ip-hero-main">
                <div className="ip-hero-cap">{formName ? `${formName} · ` : ""}#{leadId}</div>
                <h2 className="ip-hero-name">{pickName(lead.answers)}</h2>
                <div className="ip-hero-sub tnum">
                  {phone ?? "연락처 없음"} · {new Date(lead.createdAt).toLocaleString("ko-KR")} 접수
                </div>
              </div>
              <div className="ip-hero-actions">
                {showFormLink && (
                  <a className="btn btn-ghost btn-sm" href={`/forms/${lead.formId}/leads`}>폼에서 열기</a>
                )}
                {canConfirmValid && (
                  <button
                    className="btn btn-green btn-sm"
                    disabled={busy}
                    onClick={() => validOpt && changeStatus(validOpt)}
                  >
                    유효로 확정
                  </button>
                )}
              </div>
            </div>
            {errorLine}
            {callButton}
            <div className="ip-grid">
              <div className="ip-col">
                {answersSection}
                {visitorSection}
                {webhookSection}
              </div>
              <div className="ip-col">
                {statusTagsSection}
                {advertiserSection}
                {asSection}
                {notesSection}
              </div>
            </div>
          </>
        )}
      </aside>
    );
  }

  /* ---------- drawer(서랍) 배치 — 기존 1열 흐름 ---------- */
  return (
    <aside className="inbox-panel lead-drawer" aria-label="리드 상세">
      <div className="ip-head">
        <div className="ip-head-title">
          <span className="ip-title">리드 상세 · #{leadId}</span>
          <span className="ip-head-meta">
            {formName ? `${formName} · ` : ""}
            {lead ? new Date(lead.createdAt).toLocaleString("ko-KR") : ""}
          </span>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={onClose}>닫기 ✕</button>
      </div>

      {loading && !lead ? (
        <Loading />
      ) : !lead ? (
        <p className="inbox-empty">불러오지 못했습니다.</p>
      ) : (
        <div className="ip-body">
          {callButton}
          {answersSection}
          {statusTagsSection}
          {advertiserSection}
          {asSection}
          {errorLine}
          {visitorSection}
          {webhookSection}
          {notesSection}
          {showFormLink && (
            <div className="ip-actions">
              <a className="btn btn-ghost btn-sm" href={`/forms/${lead.formId}/leads`}>폼에서 열기 →</a>
              <span />
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
