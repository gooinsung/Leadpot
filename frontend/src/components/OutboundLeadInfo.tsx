import { useEffect, useState } from "react";
import { getOutboundHistory, getOutboundProgress, type InboxItem, type OutboundAttempt, type OutboundProgress } from "../api/client";
import { deliveryLabel, HELD_FILTER, outboundStateLabels } from "../lib/outboundRouting";
import { scheduleLabel } from "../lib/outboundTime";

interface FilterProps {
  targets: { id: string; name: string }[];
  value: string;
  onChange: (value: string) => void;
}

export function OutboundFilter({ targets, value, onChange }: FilterProps) {
  return (
    <select className="input outbound-filter" value={value} onChange={(e) => onChange(e.target.value)} aria-label="전송 업체 필터">
      <option value="">전송 업체 전체</option>
      <option value={HELD_FILTER}>분배 보류</option>
      {targets.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
      {value && value !== HELD_FILTER && !targets.some(t => t.id === value) && <option value={value}>선택한 업체</option>}
    </select>
  );
}

/** 미배정 또는 재전송 업체 선택에 사용한다. 실제 한도는 전송 직전 서버에서 다시 확인한다. */
export function OutboundPicker({ formId, targets, value, onChange, busy, previousId }: FilterProps & { formId: number; busy: boolean; previousId?: string | null }) {
  const [progress, setProgress] = useState<OutboundProgress | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    getOutboundProgress(formId)
      .then(data => { if (active) setProgress(data); })
      .catch(() => { if (active) setProgress(null); });
    return () => { active = false; };
  }, [formId, revision]);
  const next = progress?.targets?.find(t => t.id === progress.nextId);
  return (
    <div className="outbound-pick">
      <div>
        <label htmlFor={`outbound-pick-${formId}`}>{previousId ? "재전송할 업체" : "지금 전송할 업체"}</label>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setRevision(n => n + 1)}>한도 새로고침</button>
      </div>
      <select id={`outbound-pick-${formId}`} className="input" value={value} disabled={busy} onChange={e => onChange(e.target.value)}>
        {previousId ? <option value="">업체 선택</option>
          : <option value="">순차 자동 배정{next && ` · 다음 업체 ${next.name}`}</option>}
        {targets.map(t => {
          const stats = progress?.targets?.find(item => item.id === t.id);
          return (
            <option key={t.id} value={t.id} disabled={!!stats && stats.state !== "ACTIVE"}>
              {t.name}{previousId === t.id && " (기존 업체)"}{stats && ` · ${outboundStateLabels[stats.state]}`}
              {stats?.dailyLimit && ` · 오늘 ${stats.today}/${stats.dailyLimit}`}
              {stats?.totalLimit && ` · 누적 ${stats.total}/${stats.totalLimit}`}
            </option>
          );
        })}
      </select>
      {previousId ? <small>선택한 업체로 즉시 전송합니다. 예약은 기존 배정 업체로만 가능합니다.</small>
        : value ? <small>예약하려면 순차 자동 배정을 선택해주세요.</small>
        : progress?.nextId === null && <small>지금 전송 가능한 업체가 없습니다. 한도와 재개 상태를 확인해주세요.</small>}
    </div>
  );
}

type Delivery = Pick<InboxItem, "outboundTargetName" | "outboundWebhookStatus" | "outboundWebhookAckedAt">;

export function OutboundLabel({ lead }: { lead: Delivery }) {
  const { outboundTargetName: name, outboundWebhookStatus: status } = lead;
  if (!name && status !== "HELD" && status !== "UNKNOWN") return null;
  return (
    <span className="outbound-label" data-status={status}>
      <span title={name ?? undefined}>{name || "미배정"}</span>
      <span>
        {deliveryLabel(status)}
        {(status === "HELD" || status === "FAILED") && (lead.outboundWebhookAckedAt ? " · 확인" : " · 미확인")}
      </span>
    </span>
  );
}

export function OutboundHistory({ leadId, status }: { leadId: number; status: string | null }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<OutboundAttempt[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setFailed(false);
    setRows(null);
    getOutboundHistory(leadId)
      .then(items => { if (active) setRows(items); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [open, leadId, status]);
  return (
    <details className="outbound-history" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>업체별 전송 이력</summary>
      {failed ? <p role="alert">이력을 불러오지 못했습니다. 닫았다 다시 열어주세요.</p>
        : !rows ? <p>불러오는 중…</p>
        : !rows.length ? <p>아직 전송 이력이 없습니다.</p>
        : rows.map(row => (
          <div key={row.id}>
            <strong>{row.targetName} · {deliveryLabel(row.status)}{row.code != null && ` · HTTP ${row.code}`}</strong>
            <div>시작 {scheduleLabel(row.startedAt)}{row.finishedAt && ` · 종료 ${scheduleLabel(row.finishedAt)}`} (한국 시간)</div>
            {row.resolvedAt && <div>수동 확정 {scheduleLabel(row.resolvedAt)} (한국 시간)</div>}
          </div>
        ))}
    </details>
  );
}
