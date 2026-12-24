import { useEffect, useState } from "react";
import {
  ApiError,
  getOutboundProgress,
  resumeOutboundTarget,
  type FormBlock,
  type OutboundProgress,
  type OutboundTarget,
  type OutboundTargetStats,
} from "../api/client";
import { outboundStateLabels as statusLabels } from "../lib/outboundRouting";
import { MAX_LIMIT, MAX_TARGETS, newTarget, type OutboundSettings } from "../lib/outboundSettings";
import { OutboundMappingEditor } from "./OutboundMappingEditor";
import { OutboundUnsentPanel } from "./OutboundUnsentPanel";
import "../styles/features/outbound.css";

function countLabel(count: number, limit?: number | null) {
  return limit == null ? `${count.toLocaleString()}건` : `${count.toLocaleString()} / ${limit.toLocaleString()}건`;
}

/** 현황·재개는 서버에 저장된 업체가 대상이다. 아직 저장하지 않은 편집 내용과 섞지 않는다. */
function ProgressPanel({ formId, dirty }: { formId: number; dirty: boolean }) {
  const [progress, setProgress] = useState<OutboundProgress | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setBusy(true);
    setError("");
    getOutboundProgress(formId)
      .then(data => { if (alive) setProgress(data); })
      .catch(e => { if (alive) setError(e instanceof ApiError ? e.message : "전송 현황을 불러오지 못했습니다."); })
      .finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, [formId, revision]);

  async function resume(t: OutboundTargetStats) {
    if (!window.confirm(`${t.name} 업체의 전송을 지금 재개할까요? 기존 전송 건수는 초기화되지 않습니다.`)) return;
    setBusy(true);
    setError("");
    try {
      setProgress(await resumeOutboundTarget(formId, t.id));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "전송을 재개하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="outbound-box" aria-label="업체별 전송 현황">
      <div className="outbound-row">
        <strong>전송 현황 {progress && <small>· {progress.day} 한국 시간</small>}</strong>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy}
          onClick={() => setRevision(n => n + 1)}>{busy ? "처리 중…" : "새로고침"}</button>
      </div>
      {error && <p className="auth-error" role="alert">{error}</p>}
      {dirty && <p className="dash-sub">저장된 설정 기준입니다. 변경을 저장한 후 재개할 수 있습니다.</p>}
      {progress?.targets.map(t => (
        <div className="outbound-stat" key={t.id}>
          <div className="outbound-row">
            <strong>{t.name}</strong>
            <span className="pill">{statusLabels[t.state]}</span>
            {t.id === progress.nextId && <span className="pill g">다음 전송</span>}
            {t.state === "PAUSED" && <button type="button" className="btn btn-sm"
              disabled={busy || dirty} onClick={() => resume(t)}>전송 재개</button>}
          </div>
          <div className="outbound-row">
            <span>오늘 {countLabel(t.today, t.dailyLimit)}</span>
            <span>누적 {countLabel(t.total, t.totalLimit)}</span>
            {t.pending > 0 && <span>결과 대기 {t.pending}건</span>}
          </div>
        </div>
      ))}
    </section>
  );
}

interface Fields {
  answerBlocks: FormBlock[];
  blockLabel: (block: FormBlock) => string;
}

function TargetDetails({ target, targets, patch, ...fields }: Fields & {
  target: OutboundTarget;
  targets: OutboundTarget[];
  patch: (change: Partial<OutboundTarget>) => void;
}) {
  const sources = targets.filter(t => t.id !== target.id && t.params.length);
  function copyMapping(id: string) {
    const source = sources.find(t => t.id === id);
    if (!source || !window.confirm(`${source.name}의 파라미터를 복사해 ${target.name}의 기존 매핑을 대체할까요? 업체별 고정값을 꼭 확인해주세요.`)) return;
    patch({ params: source.params.map(p => ({ ...p })) });
  }

  return (
    <>
      <div className="outbound-row">
        <label className="field outbound-grow">
          <span className="field-label">업체명</span>
          <input className="input" maxLength={80} value={target.name} placeholder="예: 서울점"
            onChange={e => patch({ name: e.target.value })} />
        </label>
        <label className="fr-check">
          <input type="checkbox" checked={target.enabled} onChange={e => patch({ enabled: e.target.checked })} />
          이 업체 사용
        </label>
      </div>
      <div className="outbound-limits">
        {(["dailyLimit", "totalLimit"] as const).map(key => (
          <label key={key} className="field">
            <span className="field-label">{key === "dailyLimit" ? "일일 한도" : "누적 한도"} (건)</span>
            <input className="input" type="number" inputMode="numeric" min={1} max={MAX_LIMIT}
              value={target[key] ?? ""} placeholder="제한 없음"
              onChange={e => patch({ [key]: e.target.value ? Number(e.target.value) : null })} />
          </label>
        ))}
      </div>
      <p className="dash-sub">
        한도는 하나 이상 입력하세요. 두 한도를 모두 설정하면 먼저 채운 쪽에서 멈춥니다.
        누적 한도는 날짜가 바뀌어도 유지됩니다.
      </p>
      {target.dailyLimit != null && <>
        <label className="fr-check">
          <input type="checkbox" checked={target.autoResume} onChange={e => patch({ autoResume: e.target.checked })} />
          일일 한도 마감 후 다음 날 0시에 자동 재개 (한국 시간)
        </label>
        {!target.autoResume && <p className="dash-sub">일일 마감 후 다음 날에도 일시 중지됩니다. 전송 현황에서 직접 재개하세요.</p>}
      </>}
      <label className="field">
        <span className="field-label">전송 성공 조건</span>
        <select className="input" value={target.successMode}
          onChange={e => patch({ successMode: e.target.value as OutboundTarget["successMode"] })}>
          <option value="HTTP">HTTP 2xx 응답</option>
          <option value="CONTAINS">HTTP 2xx + 본문에 문구 포함</option>
          <option value="JSON">HTTP 2xx + JSON 필드 값 일치</option>
        </select>
      </label>
      {target.successMode !== "HTTP" && (
        <div className="outbound-limits">
          {target.successMode === "JSON" && (
            <label className="field">
              <span className="field-label">JSON 최상위 필드명</span>
              <input className="input" value={target.successField ?? ""} placeholder="예: result"
                onChange={e => patch({ successField: e.target.value })} />
            </label>
          )}
          <label className="field">
            <span className="field-label">{target.successMode === "JSON" ? "일치할 값" : "포함할 문구"}</span>
            <input className="input" value={target.successValue ?? ""} placeholder="예: SUCCESS"
              onChange={e => patch({ successValue: e.target.value })} />
          </label>
        </div>
      )}
      {sources.length > 0 && (
        <label className="field">
          <span className="field-label">다른 업체의 파라미터 복사</span>
          <select className="input" value="" onChange={e => copyMapping(e.target.value)}>
            <option value="">복사할 업체 선택…</option>
            {sources.map(t => <option key={t.id} value={t.id}>{t.name} · {t.params.length}개</option>)}
          </select>
        </label>
      )}
      <OutboundMappingEditor endpoint={target} onChange={patch} {...fields} />
    </>
  );
}

export function OutboundDelivery({ formId, config, saved, onChange, ...fields }: Fields & {
  formId: number | null;
  config: OutboundSettings;
  saved: OutboundSettings;
  onChange: (next: OutboundSettings) => void;
}) {
  const [selectedId, setSelectedId] = useState("");
  const { enabled, targets, mode, single } = config;
  const multi = mode === "ROUND_ROBIN";
  const selected = targets.find(t => t.id === selectedId) ?? targets[0];
  const fillFirst = config.strategy === "FILL_FIRST";
  const selectedIndex = targets.indexOf(selected);
  function moveSelected(offset: -1 | 1) {
    const next = selectedIndex + offset;
    if (selectedIndex < 0 || next < 0 || next >= targets.length) return;
    const ordered = [...targets];
    ordered.splice(selectedIndex, 1);
    ordered.splice(next, 0, selected);
    setSelectedId(selected.id);
    patch({ targets: ordered });
  }
  const dirty = JSON.stringify(config) !== JSON.stringify(saved);
  const patch = (change: Partial<OutboundSettings>) => onChange({ ...config, ...change });
  function switchMode(next: OutboundSettings["mode"]) {
    if (next === "ROUND_ROBIN" && !targets.length) {
      const first = newTarget([], single);
      patch({ mode: next, targets: [first, newTarget([first])] });
    } else patch({ mode: next });
  }
  function addTarget() {
    const target = newTarget(targets);
    patch({ targets: [...targets, target] });
    setSelectedId(target.id);
  }
  function removeTarget(t: OutboundTarget) {
    if (!window.confirm(`${t.name} 업체를 목록에서 삭제할까요? 다시 추가하면 신규 업체로 집계됩니다. 잠시 멈추려면 ‘이 업체 사용’을 해제하세요.`)) return;
    patch({ targets: targets.filter(other => other.id !== t.id) });
    setSelectedId("");
  }

  return (
    <div className="outbound-delivery">
      <label className="fr-check">
        <input type="checkbox" checked={enabled} onChange={e => patch({ enabled: e.target.checked })} />
        리드가 접수되면 외부 URL로 자동 전달
      </label>
      {enabled && (
        <>
          <label className="field">
            <span className="field-label">업체 배정 방식</span>
            <select className="input" value={mode} onChange={e => switchMode(e.target.value as OutboundSettings["mode"])}>
              <option value="SINGLE">단일 업체 전송</option>
              <option value="ROUND_ROBIN">여러 업체 전송 · 업체별 한도 적용</option>
            </select>
          </label>
          {mode !== saved.mode && (
            <p className="dash-sub">
              {multi
                ? "저장하면 단일 전송이 중지되고 여러 업체에 배정합니다. 기존 단일 설정은 유지됩니다."
                : "저장하면 여러 업체 전송이 중지되고 아래 단일 URL로만 보냅니다. 기존 업체별 설정은 유지됩니다."}
            </p>
          )}
          {!multi ? (
            <>
              <div className="outbound-limits">
                {(["dailyLimit", "monthlyLimit"] as const).map(key => (
                  <label key={key} className="field">
                    <span className="field-label">{key === "dailyLimit" ? "일일 전송 한도" : "월간 전송 한도"} (건)</span>
                    <input className="input" type="number" inputMode="numeric" min={1} max={MAX_LIMIT}
                      value={config[key] ?? ""} placeholder="제한 없음"
                      onChange={e => patch({ [key]: e.target.value ? Number(e.target.value) : null })} />
                  </label>
                ))}
              </div>
              <p className="dash-sub">
                빈칸은 무제한입니다. 한도 설정 후 자동·일괄·예약·재전송 중 성공한 건만 합산합니다.
                한도 중 하나라도 차면 리드는 저장하고 외부 전송만 멈춥니다. 한국 시간 매일 0시, 매월 1일 0시에 각각 초기화합니다.
              </p>
              <OutboundMappingEditor {...fields} endpoint={single} onChange={change => patch({ single: { ...single, ...change } })} />
            </>
          ) : (
            <>
              <label className="field">
                <span className="field-label">업체 전송 순서</span>
                <select className="input" value={config.strategy}
                  onChange={e => patch({ strategy: e.target.value as OutboundSettings["strategy"] })}>
                  <option value="ROUND_ROBIN">번갈아 전송</option>
                  <option value="FILL_FIRST">앞 업체 한도부터 채우기</option>
                </select>
              </label>
              <p className="dash-sub">
                {fillFirst
                  ? "목록의 첫 업체부터 한도를 채운 뒤 다음 업체로 넘어갑니다. 예를 들어 A 3건, B 2건이면 A → A → A → B → B 순서입니다. 마지막 건의 수신 확인이 필요하면 새 리드는 보류됩니다."
                  : "한 건씩 번갈아 보냅니다. 예를 들어 A 3건, B 2건이면 A → B → A → B → A 순서입니다."}
                {" "}사용하지 않거나 마감된 업체는 건너뛰고, 모두 마감되면 새 리드는 리드팟에 보류됩니다.
              </p>
              {saved.mode === "ROUND_ROBIN" && (config.strategy !== saved.strategy ||
                targets.some((t, i) => t.id !== saved.targets[i]?.id)) && (
                <p className="outbound-notice">전송 방식이나 업체 순서를 바꿔 저장하면 기존 예약·대기 건은 전송 시점에 보류됩니다. 기존 성공 건수는 유지됩니다.</p>
              )}
              <p className="outbound-notice">
                고객이 동의한 업체와 항목만 연결하세요. 광고주 포털의 리드 열람 권한은 별도로 관리됩니다.
              </p>
              <label className="fr-check">
                <input type="checkbox" checked={config.notifyComplete} onChange={e => patch({ notifyComplete: e.target.checked })} />
                업체별 한도 마감 시 텔레그램 알림 받기
              </label>
              <p className="dash-sub">연동 메뉴의 계정 텔레그램을 사용합니다. 실시간·통계 알림과 별개로 발송됩니다.</p>
              {formId && saved.mode === "ROUND_ROBIN" && saved.enabled && <ProgressPanel formId={formId} dirty={dirty} />}
              <div className="outbound-row">
                <strong>업체 설정 · {targets.length}곳</strong>
                <button type="button" className="btn btn-sm btn-ghost" disabled={targets.length >= MAX_TARGETS}
                  onClick={addTarget}>+ 업체 추가</button>
              </div>
              <div className="outbound-choices">
                {targets.map((t, i) => (
                  <button type="button" key={t.id} aria-pressed={selected?.id === t.id}
                    onClick={() => setSelectedId(t.id)}>
                    <b>{i + 1}. {t.name.trim() || "업체명 미입력"}</b>
                    <span>{t.enabled ? [
                      t.dailyLimit != null && `하루 ${t.dailyLimit}건`,
                      t.totalLimit != null && `누적 ${t.totalLimit}건`,
                    ].filter(Boolean).join(" · ") || "한도 미입력" : "사용 안 함"}</span>
                  </button>
                ))}
              </div>
              {selected && (
                <div className="outbound-box" key={selected.id}>
                  {fillFirst && targets.length > 1 && (
                    <div className="outbound-row">
                      <strong>전송 순위 {selectedIndex + 1} / {targets.length}</strong>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={selectedIndex === 0}
                        onClick={() => moveSelected(-1)}>앞으로 이동</button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={selectedIndex === targets.length - 1}
                        onClick={() => moveSelected(1)}>뒤로 이동</button>
                    </div>
                  )}
                  <TargetDetails {...fields} target={selected} targets={targets}
                    patch={change => patch({ targets: targets.map(t => t.id === selected.id ? { ...t, ...change } : t) })} />
                  {targets.length > 1 && (
                    <div><button className="btn btn-ghost btn-sm danger" type="button"
                      onClick={() => removeTarget(selected)}>이 업체 삭제</button></div>
                  )}
                </div>
              )}
            </>
          )}
          <span className="dash-sub">각 리드 상세에서 전송 결과와 응답값을 확인하고 재시도할 수 있습니다.</span>
          {formId && (dirty
            ? <p className="dash-sub">미전송 DB를 일괄 전송하려면 먼저 변경한 설정을 저장하세요.</p>
            : <OutboundUnsentPanel formId={formId} multi={multi} />)}
        </>
      )}
    </div>
  );
}
