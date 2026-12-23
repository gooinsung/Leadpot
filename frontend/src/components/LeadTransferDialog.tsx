import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ApiError, getForm, listForms, transferLead,
  type FormDetail, type FormSummary, type Lead, type LeadAnswer,
} from "../api/client";
import {
  initialTransferEntries, transferEntry, transferError, transferFields, transferOutboundAvailable, transferPayload,
  type TransferEntries, type TransferEntry, type TransferField,
} from "../lib/leadTransfer";

interface Props {
  lead: Lead;
  onClose: () => void;
  onSuccess: (created: Lead) => void;
}

function AnswerInput({ field, entry, onEdit }: {
  field: TransferField;
  entry: TransferEntry;
  onEdit: (values: string[]) => void;
}) {
  const { fieldType, options, title } = field;
  const { values } = entry;
  const value = values[0] ?? "";
  const label = `${title} 접수 값`;
  if (entry.source === "skip") return <span className="lt-skipped">빈 값으로 접수</span>;
  if (options) {
    if (!options.length) return <span className="lt-error">선택할 수 있는 값이 없습니다.</span>;
    const choices = options.map((o, i) => (
      <option value={o.value} key={i}>{o.label === o.value ? o.value : `${o.label} · ${o.value}`}</option>
    ));
    if (fieldType === "checkbox") {
      return (
        <div className="lt-picks" role="group" aria-label={label}>
          {options.map((o, i) => (
            <label key={i} className="lt-check">
              <input type="checkbox" checked={values.includes(o.value)}
                onChange={e => onEdit([...new Set(options.map(c => c.value)
                  .filter(v => v === o.value ? e.target.checked : values.includes(v)))])} />
              {o.label === o.value ? o.value : `${o.label} · ${o.value}`}
            </label>
          ))}
        </div>
      );
    }
    if (fieldType === "radio_group") {
      return (
        <div className="lt-rows">
          {field.rows.map((row, i) => (
            <label key={i}>{row}
              <select className="input" value={values[i] ?? ""}
                onChange={e => onEdit(field.rows.map((_, j) => j === i ? e.target.value : values[j] ?? ""))}>
                <option value="">선택해주세요</option>{choices}
              </select>
            </label>
          ))}
        </div>
      );
    }
    return (
      <select className="input" aria-label={label} value={value} onChange={e => onEdit([e.target.value])}>
        <option value="">선택해주세요</option>{choices}
      </select>
    );
  }
  const placeholder = field.block.placeholder || (field.required ? "직접 입력" : "비워두면 건너뜁니다");
  if (fieldType === "textarea" || value.includes("\n")) {
    return <textarea className="input" rows={2} aria-label={label} value={value} placeholder={placeholder}
      onChange={e => onEdit([e.target.value])} />;
  }
  // 원본에 잘못된 날짜 등이 있더라도 브라우저가 값을 숨기지 않게 직접 수정할 수 있도록 둔다.
  const type = fieldType === "date" && (!value || !transferError(field, entry)) ? "date"
    : fieldType === "tel" ? "tel" : "text";
  return <input className="input" aria-label={label} value={value} placeholder={placeholder} type={type}
    inputMode={fieldType === "number" ? "decimal" : fieldType === "email" ? "email" : undefined}
    onChange={e => onEdit([e.target.value])} />;
}

function MappingRow({ field, entry, answers, error, onChange }: {
  field: TransferField;
  entry: TransferEntry;
  answers: LeadAnswer[];
  error: string | null;
  onChange: (entry: TransferEntry) => void;
}) {
  return (
    <div className="lt-field" data-block-id={field.key} data-invalid={!!error}>
      <div className="lt-label">
        <strong>{field.title}</strong>
        {field.required && <span className="lt-required">필수</span>}
      </div>
      <div className="lt-mapping">
        <label>
          <span className="lt-mobile-label">원본 답변</span>
          <select className="input" aria-label={`${field.title} 원본 답변`} value={entry.source} onChange={e => {
            const source = e.target.value;
            onChange(transferEntry(field, answers, source === "manual" || source === "skip" ? source : Number(source)));
          }}>
            <option value="manual">직접 입력</option>
            {!field.required && <option value="skip">건너뛰기</option>}
            {answers.map((a, i) => (
              <option key={i} value={i} disabled={!a.value?.trim()}>
                {i + 1}. {a.label || "항목명 없음"} · {a.value?.trim() || "답변 없음"}
              </option>
            ))}
          </select>
        </label>
        <div>
          <span className="lt-mobile-label">접수 값</span>
          <AnswerInput field={field} entry={entry} onEdit={values => onChange({ source: "manual", values })} />
        </div>
      </div>
      {error && <p className="lt-error">{error}</p>}
    </div>
  );
}

function FormPicker({ forms, onPick }: { forms: FormSummary[]; onPick: (form: FormSummary) => void }) {
  const [query, setQuery] = useState("");
  const text = query.trim().toLowerCase();
  const filtered = forms.filter(f => f.name.toLowerCase().includes(text) || `#${f.id}`.includes(text));
  if (!forms.length) return <p className="lt-empty">접수할 다른 리드폼이 없습니다.</p>;
  return (
    <>
      <input className="input" type="search" aria-label="리드폼 검색" placeholder="리드폼 이름 또는 번호 검색"
        value={query} onChange={e => setQuery(e.target.value)} />
      <div className="lt-count">접수할 리드폼 <strong>{filtered.length}</strong></div>
      {filtered.length === 0 && <p className="lt-empty" role="status">검색 결과가 없습니다.</p>}
      <div className="lt-forms">
        {filtered.map(form => (
          <button key={form.id} type="button" onClick={() => onPick(form)}>
            <span className="lt-id">#{form.id}</span>
            <strong>{form.name}</strong>
            <span aria-hidden="true">›</span>
          </button>
        ))}
      </div>
    </>
  );
}

function Transfer({ lead, onClose, onSuccess }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const submitting = useRef(false);
  const titleId = useId();
  const [answers] = useState(lead.answers);
  const [forms, setForms] = useState<FormSummary[] | null>(null);
  const [selected, setSelected] = useState<FormSummary | null>(null);
  const [target, setTarget] = useState<{ form: FormDetail; fields: TransferField[] } | null>(null);
  const [entries, setEntries] = useState<TransferEntries>({});
  const [sendOutbound, setSendOutbound] = useState(false);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [validate, setValidate] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        if (!selected) {
          const list = await listForms();
          if (active) setForms(list.filter(f => f.id !== lead.formId));
          return;
        }
        const form = await getForm(selected.id);
        if (!active) return;
        if (form.id !== selected.id || form.id === lead.formId || !form.updatedAt) throw new Error();
        const fields = transferFields(form.blocks);
        setEntries(initialTransferEntries(fields, answers));
        setTarget({ form, fields });
      } catch (e) {
        if (active) setError(e instanceof ApiError ? e.message : "리드폼을 불러오지 못했습니다. 다시 시도해주세요.");
      }
    }
    void load();
    return () => { active = false; };
  }, [selected, lead.formId, answers, retry]);

  useEffect(() => {
    const node = body.current!;
    node.scrollTop = 0;
    if (!selected && forms?.length) node.querySelector("input")?.focus();
    else node.focus();
  }, [selected, forms, target, review]);

  function choose(form: FormSummary | null) {
    if (submitting.current) return;
    setSelected(form);
    if (!form) setForms(null);
    setTarget(null);
    setEntries({});
    setReview(false);
    setSendOutbound(false);
    setError("");
    setValidate(false);
  }

  const fields = target?.fields ?? [];
  const { answers: submitted, sourceIndices } = transferPayload(fields, entries);
  const count = fields.filter(f => submitted[f.key]).length;
  const canSend = transferOutboundAvailable(target?.form.settingsConfig);
  const delivery = canSend && sendOutbound;
  const errors = fields.map(f => transferError(f, entries[f.key]));

  function check() {
    setValidate(true);
    const first = errors.findIndex(Boolean);
    if (first >= 0) {
      const row = body.current?.querySelectorAll<HTMLElement>(".lt-field")[first];
      row?.scrollIntoView({ block: "center" });
      row?.querySelector("select")?.focus({ preventScroll: true });
      return;
    }
    if (!count) {
      setError("접수할 값을 한 개 이상 입력해주세요.");
      body.current?.scrollTo(0, 0);
      return;
    }
    setError("");
    setReview(true);
  }

  async function submit() {
    if (submitting.current || !review || !target || !count || errors.some(Boolean)) return;
    submitting.current = true;
    setBusy(true);
    let created: Lead;
    try {
      created = await transferLead(lead.id, {
        targetFormId: target.form.id, targetUpdatedAt: target.form.updatedAt,
        answers: submitted, sourceIndices, sendOutbound: delivery,
      });
    } catch (e) {
      submitting.current = false;
      setBusy(false);
      setReview(false);
      setError(e instanceof ApiError ? e.message : "접수 결과를 확인할 수 없습니다. 다시 시도하기 전에 대상 리드폼을 확인해주세요.");
      return;
    }
    onSuccess(created);
  }

  function close() {
    if (!submitting.current) onClose();
  }

  return (
    <dialog className="lt-dialog" aria-labelledby={titleId} ref={dialog}
      onKeyDown={e => { if (e.key === "Escape") e.stopPropagation(); }}
      onCancel={e => { e.preventDefault(); close(); }}>
      <div className="lt-head">
        <div>
          <h2 id={titleId}>다른 리드폼으로 접수</h2>
          <p>원본 리드 #{lead.id} · 리드폼 #{lead.formId}</p>
        </div>
        <button type="button" aria-label="닫기" className="btn btn-ghost lt-close" onClick={close} disabled={busy}>×</button>
      </div>
      <div className="lt-body" ref={body} tabIndex={-1}>
        {selected && (
          <div className="lt-target">
            <div>
              <span>{review ? "새 리드를 접수할 리드폼" : "접수할 리드폼"} #{selected.id}</span>
              <strong>{target?.form.name ?? selected.name}</strong>
            </div>
            {!review && <button className="btn btn-ghost btn-sm" type="button" onClick={() => choose(null)}>리드폼 변경</button>}
          </div>
        )}
        {error && (
          <div role="alert" className="lt-alert">
            {error}
            {!target && <button className="btn btn-ghost btn-sm" type="button"
              onClick={() => { setError(""); setRetry(n => n + 1); }}>다시 시도</button>}
          </div>
        )}
        {!error && (!forms || (selected && !target)) && <p role="status" className="lt-empty">리드폼을 불러오는 중…</p>}
        {forms && !selected && <FormPicker forms={forms} onPick={choose} />}
        {target && !fields.length && <p className="lt-empty">이 리드폼에는 답변을 받을 항목이 없습니다.</p>}
        {target && fields.length > 0 && !review && (
          <>
            <p className="lt-hint">원본 답변을 골라 연결하거나 접수 값을 직접 수정하세요. 수정한 값은 새 리드에만 적용됩니다.</p>
            <div className="lt-columns" aria-hidden="true">
              <span>받는 항목</span><span>원본 답변</span><span>접수 값</span>
            </div>
            {fields.map((field, i) => (
              <MappingRow key={field.key} field={field} entry={entries[field.key]} answers={answers}
                error={validate || entries[field.key].mismatch ? errors[i] : null}
                onChange={entry => { setError(""); setEntries(prev => ({ ...prev, [field.key]: entry })); }} />
            ))}
            {canSend ? (
              <div className="lt-outbound">
                <label className="lt-check">
                  <input type="checkbox" checked={sendOutbound} onChange={e => setSendOutbound(e.target.checked)} />
                  외부 DB에도 전송
                </label>
                <p>{target.form.settingsConfig?.outboundMode === "ROUND_ROBIN"
                  ? "받는 리드폼의 업체별 순서와 한도를 적용합니다."
                  : "받는 리드폼에 연결된 외부 DB로 전송을 요청합니다."}</p>
              </div>
            ) : <p className="lt-hint">이 리드폼에 활성화된 외부 DB 연동이 없어 리드팟에만 접수합니다.</p>}
          </>
        )}
        {target && review && (
          <>
            <p className="lt-summary">새 리드 1건 · {count}개 항목 입력</p>
            <dl className="lt-review">
              {fields.map(f => (
                <div key={f.key}><dt>{f.title}</dt><dd>{submitted[f.key] || <span>건너뛰기</span>}</dd></div>
              ))}
            </dl>
            <strong className={delivery ? "lt-send" : ""}>{delivery ? "외부 DB 전송 요청" : "외부 DB 전송 안 함"}</strong>
            <p className="lt-hint">
              {lead.outboundScheduledAt ? "원본 리드와 기존 전송 예약은 유지됩니다." : "원본 리드는 유지됩니다."}
              {" "}방문 정보는 이어받고 동의·휴대폰 인증 이력은 복사하지 않습니다. 실시간 접수 알림과 전환 코드는 실행되지 않습니다.
            </p>
            <p className="lt-notice">고객의 동의 범위와 이 리드폼을 열람할 수 있는 광고주{delivery ? ", 외부 DB 수신 업체" : ""}를 확인한 후 접수해주세요.</p>
          </>
        )}
      </div>
      <div className="lt-actions">
        {target && !!fields.length && !review && <span>입력 {count} / {fields.length}</span>}
        <button className="btn btn-ghost" type="button" disabled={busy}
          onClick={review ? () => setReview(false) : close}>{review ? "이전" : "취소"}</button>
        {target && !!fields.length && (review
          ? <button className="btn btn-primary" key="submit" type="button" disabled={busy} onClick={submit}>{busy ? "접수 중…" : "새 리드로 접수"}</button>
          : <button className="btn btn-primary" key="review" type="button" onClick={check}>접수 내용 확인</button>)}
      </div>
    </dialog>
  );
}

export function LeadTransferDialog(props: Props) {
  return createPortal(<Transfer key={props.lead.id} {...props} />, document.body);
}
