"use client";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { blockedMessage, useChoiceNotice } from "./ChoiceNotice";
import { CardOptions } from "./CardOptions";
import { HtmlBlock } from "./HtmlBlock";
import { SubmitCtaButton } from "./LandingCtaButton";
import { ButtonChoiceInput } from "./ButtonChoiceInput";
import {
  ApiError,
  submitLead,
  type ConsentItem,
  type FormBlock,
  type FormDetail,
  type LeadAnswer,
  type LeadConsent,
} from "../api/client";
import { descEmphasisClass, resolveStyle, resolveSubmitLabel } from "./formRenderers/formStyle";
import {
  answerParts,
  choiceAsField,
  choiceSaveValue,
  dateRange,
  numberRange,
  fieldAnswer,
  fieldBlockError,
  fieldDefaultValue,
  groupRows,
  isCardAnswerType,
  isListField,
  isMultiPick,
  buttonChoiceLayout,
  parsePicked,
  stepAnswerType,
} from "../lib/fieldTypes";
import { PhoneInput3 } from "./PhoneInput3";
import { PhoneVerifyBox } from "./PhoneVerifyBox";
import { PHONE_VERIFY_REQUIRED, phoneDigits, phoneVerifyKey, phoneVerifyToken, type PhoneVerifyState } from "../lib/phoneVerify";
import { AddressInput } from "./AddressInput";
import { RadioGroupInput } from "./RadioGroupInput";
import { ConsentItemRow } from "./formRenderers/ConsentItemRow";
import { parseUtm } from "../lib/utm";
import { CompletionView } from "./formRenderers/CompletionView";
import { FormTextBlock } from "./formRenderers/FormTextBlock";
import { firePixelLead } from "../lib/pixels";
import { CalcFollowUp, CalcGateView, CalcLoadingView, CalcResultView } from "./formRenderers/CalcResultView";
import { findCalculator } from "../lib/calculators/registry";
import type { CalcView, CalculatorDef } from "../lib/calculators/types";
import { NO_JOB_VALUE, collectCalcInputs, jobIncomeAnswer, jobIncomeError } from "../lib/calculators/stepInputs";
import { MoneyInput } from "./formRenderers/MoneyInput";

/**
 * 실제 제출 가능한 공개 리드폼 렌더러(비로그인).
 * 단독 공개 리드폼(/f/{id})과 랜딩(/p/{slug}) 인라인·오버레이에서 공용으로 사용.
 */
export function PublicFormView({
  form,
  landingPageId,
  onSubmitted,
  trackingConfig,
}: {
  form: FormDetail;
  landingPageId?: number | null;
  onSubmitted?: () => void;
  trackingConfig?: Record<string, unknown> | null; // 리드 제출 시 전환(Lead) 발사할 픽셀
}) {
  const [edits, setValues] = useState<Record<string, string>>({});
  const [picks, setChoices] = useState<Record<number, number[]>>({});
  const [agreed, setAgreed] = useState<Record<number, boolean>>({});
  const [step, setStep] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState("");
  /** 계산기: 접수 직후 "AI가 계산 중" 을 3초 보여준 다음 결과를 공개한다. */
  const [revealing, setRevealing] = useState(false);

  const consentItems = useMemo(() => (form.consentConfig?.items as ConsentItem[]) ?? [], [form]);

  useEffect(() => {
    const init: Record<number, boolean> = {};
    consentItems.forEach((it, i) => {
      if (it.defaultChecked) init[i] = true;
    });
    setAgreed(init);
  }, [consentItems]);

  const style = resolveStyle(form);
  const sorted = useMemo(() => [...form.blocks].sort((a, b) => a.sortOrder - b.sortOrder), [form]);

  /**
   * 기본 텍스트와 기본 선택을 초기값으로 채운다.
   * 이미 사용자가 만진 값(prev)이 항상 이긴다 → 지운 선택이 되살아나지 않는다.
   * 선택지를 지워 인덱스가 어긋난 경우는 무시한다(존재할 때만 적용).
   */
  const defaults = useMemo(() => {
    const initValues: Record<string, string> = {};
    const initChoices: Record<number, number[]> = {};
    if (form.formType === "BASIC") {
      sorted.forEach((b, i) => {
        if (b.blockType !== "FIELD") return;
        const v = fieldDefaultValue(b);
        if (v != null) initValues[`f${i}`] = v;
      });
    } else {
      // 마지막 연락처 화면은 질문과 별도로 FIELD 순서대로 번호를 매긴다.
      sorted.filter((b) => b.blockType === "FIELD").forEach((b, i) => {
        if (b.fieldType && b.fieldType !== "text" && b.fieldType !== "textarea") return;
        const v = fieldDefaultValue(b);
        if (v != null) initValues[`c${i}`] = v;
      });
      sorted.filter((b) => b.blockType === "CHOICE").forEach((b, i) => {
        if (isCardAnswerType(stepAnswerType(b)) || stepAnswerType(b) === "job_income") {
          const di = b.content?.defaultIndex;
          const opts = (b.content?.options as { label?: string }[]) ?? [];
          if (typeof di === "number" && opts[di] != null) initChoices[i] = [di];
          return;
        }
        // 카드형이 아니면 기본형 입력 항목과 같은 규칙
        const v = fieldDefaultValue(choiceAsField(b));
        if (v != null) initValues[`s${i}`] = v;
      });
    }
    return { initValues, initChoices };
  }, [form.formType, sorted]);

  const values = useMemo(() => ({ ...defaults.initValues, ...edits }), [defaults, edits]);
  const choices = useMemo(() => ({ ...defaults.initChoices, ...picks }), [defaults, picks]);

  // ---- 휴대폰 본인인증(V48) ----
  // 인증 대상은 첫 번째 연락처 항목 하나. 상태는 여기서 들고 있어 스텝형에서 단계를 오가도 유지된다.
  const verifyKey = useMemo(
    () => phoneVerifyKey(form.formType, Boolean(form.requirePhoneVerification), sorted),
    [form.formType, form.requirePhoneVerification, sorted],
  );
  const [phoneVerify, setPhoneVerify] = useState<PhoneVerifyState | null>(null);
  /** 인증 없이 제출을 누른 횟수 — 바뀔 때마다 인증 버튼이 흔들리며 시선을 끈다. */
  const [verifyNudge, setVerifyNudge] = useState(0);
  /** 해당 칸이 인증 대상이면 그 아래에 붙일 인증 칸. */
  function verifySlot(key: string): ReactNode {
    if (key !== verifyKey) return null;
    return <PhoneVerifyBox formId={form.id} phone={values[key] ?? ""} state={phoneVerify} onState={setPhoneVerify} accent={style.accentColor} nudge={verifyNudge} />;
  }

  // ---- 계산기(CALC) ----
  // 계산은 여기서(브라우저에서) 끝난다 — 서버 왕복이 없어 결과가 즉시 뜨고 임베드에서도 그대로 돈다.
  const calculator = useMemo(() => {
    const block = sorted.find((b) => b.blockType === "CALC");
    return findCalculator(block?.content?.calcKey as string | undefined);
  }, [sorted]);
  const choiceBlocks = useMemo(() => sorted.filter((b) => b.blockType === "CHOICE"), [sorted]);
  const calcView: CalcView | null = useMemo(
    () => (calculator ? calculator.run(collectCalcInputs(choiceBlocks, values, choices)) : null),
    [calculator, choiceBlocks, values, choices],
  );

  /**
   * 결과 우선 계산기(탕감액 v2): 연락처 받기 **전에** 결과를 보여주고, 제출 버튼 문구는 결과(대상/불가)에 따라
   * 계산기가 정한다 — 마케터의 제출 버튼 문구·연락처 안내 문구는 이 모드에서 쓰지 않는다(설계 문서 §6).
   */
  const resultFirst = calculator?.resultBeforeContact === true;
  const submitLabel = resultFirst && calcView?.cta ? calcView.cta.submitLabel : resolveSubmitLabel(form, calculator?.gate.submitLabel);

  function setVal(key: string, v: string) {
    setValues((prev) => ({ ...prev, [key]: v }));
  }

  function buildAnswers(): LeadAnswer[] {
    const out: LeadAnswer[] = [];
    if (form.formType === "BASIC") {
      sorted.forEach((b, i) => {
        if (b.blockType !== "FIELD") return;
        out.push({ label: b.label || `항목 ${i + 1}`, fieldType: b.fieldType ?? "text", value: fieldAnswer(b, values[`f${i}`]), ...answerParts(b, values[`f${i}`]) });
      });
    } else {
      const choiceBlocks = sorted.filter((b) => b.blockType === "CHOICE");
      choiceBlocks.forEach((b, i) => {
        const answerType = stepAnswerType(b);
        let value: string;
        let parts = {};
        if (answerType === "job_income") {
          // 직업+소득 한 화면 → 답변 하나로. 예: "직장인 · 월 250만원"
          const opts = (b.content?.options as { label?: string; value?: string }[]) ?? [];
          const o = opts[(choices[i] ?? [])[0]];
          value = o ? jobIncomeAnswer(o.label ?? "", o.value ?? "", values[`s${i}`] ?? "", b.content?.unit as string | undefined) : "";
        } else if (isCardAnswerType(answerType)) {
          const opts = (b.content?.options as { label?: string; saveAs?: string }[]) ?? [];
          // 방문자에게 보인 라벨이 아니라 선택지의 DB 저장값(없으면 라벨)으로 접수한다.
          value = (choices[i] ?? []).map((oi) => choiceSaveValue(opts[oi]?.label, opts[oi]?.saveAs, oi)).join(", ");
        } else {
          value = fieldAnswer(choiceAsField(b), values[`s${i}`]);
          parts = answerParts(choiceAsField(b), values[`s${i}`]);
        }
        out.push({ label: (b.content?.question as string) || `질문 ${i + 1}`, fieldType: answerType, value, ...parts });
      });
      sorted.filter((b) => b.blockType === "FIELD").forEach((b, i) => {
        out.push({ label: b.label || `항목 ${i + 1}`, fieldType: b.fieldType ?? "text", value: fieldAnswer(b, values[`c${i}`]), ...answerParts(b, values[`c${i}`]) });
      });
      // 계산 결과를 답변으로 함께 저장 — 이 label 이 구글시트 열 이름이자 문자 변수({{예상 탕감액}})가 된다.
      if (calculator && calcView) out.push(...calculator.toAnswers(calcView));
    }
    return out;
  }

  function buildConsents(): LeadConsent[] {
    return consentItems.map((it, i) => ({ title: it.title, required: it.required, agreed: Boolean(agreed[i]) }));
  }

  /** 제출 전 전체 검증(필수·형식·동의). 에러 메시지 또는 null. */
  function validateAll(): string | null {
    if (consentItems.some((it, i) => it.required && !agreed[i])) return "필수 동의 항목에 동의해주세요.";
    if (form.formType === "BASIC") {
      for (let i = 0; i < sorted.length; i++) {
        const b = sorted[i];
        if (b.blockType !== "FIELD") continue;
        const e = fieldBlockError(b, values[`f${i}`]);
        if (e) return e;
      }
    } else {
      const choiceBlocks = sorted.filter((b) => b.blockType === "CHOICE");
      for (let i = 0; i < choiceBlocks.length; i++) {
        const b = choiceBlocks[i];
        if (stepAnswerType(b) === "job_income") {
          const e = jobIncomeError(jobValueAt(b, choices[i]), values[`s${i}`] ?? "", b.content?.required === true);
          if (e) return e;
        } else if (isCardAnswerType(stepAnswerType(b))) {
          const label = (b.content?.question as string) || "질문";
          const denied = blockedMessage(b, choices[i]?.[0]);
          if (denied) return denied;
          if (b.content?.required === true && (choices[i] ?? []).length === 0) return `'${label}' 항목을 선택해주세요.`;
        } else {
          const e = fieldBlockError(choiceAsField(b), values[`s${i}`]);
          if (e) return e;
        }
      }
      const contactBlocks = sorted.filter((b) => b.blockType === "FIELD");
      for (let i = 0; i < contactBlocks.length; i++) {
        const b = contactBlocks[i];
        const e = fieldBlockError(b, values[`c${i}`]);
        if (e) return e;
      }
    }
    // 인증 대상 번호를 입력했으면 인증(또는 문자 발송 불가 안내)까지 끝나야 제출된다. 비어 있으면(선택 항목) 통과.
    if (verifyKey) {
      const phone = values[verifyKey] ?? "";
      if (phoneDigits(phone) && !phoneVerifyToken(phoneVerify, phone)) return PHONE_VERIFY_REQUIRED;
    }
    return null;
  }

  async function onSubmit(e?: FormEvent) {
    e?.preventDefault();
    setSubmitError("");
    const err = validateAll();
    if (err) {
      setSubmitError(err);
      if (err === PHONE_VERIFY_REQUIRED) setVerifyNudge((n) => n + 1);
      return;
    }
    setSubmitting(true);
    try {
      await submitLead({
        formId: form.id,
        landingPageId: landingPageId ?? null,
        answers: buildAnswers(),
        consents: buildConsents(),
        utm: parseUtm(),
        phoneVerificationToken: verifyKey ? phoneVerifyToken(phoneVerify, values[verifyKey] ?? "") : null,
      });
      firePixelLead(trackingConfig); // 전환(Lead) 픽셀 발사 — 각 플랫폼이 클릭ID로 자체 귀속
      const success = form.successConfig;
      if (success?.mode === "redirect" && success?.redirectUrl) {
        window.location.href = success.redirectUrl as string;
        return;
      }
      // 계산기가 붙은 폼은 결과 공개 전 3초 로딩을 거친다(리다이렉트 설정이면 여기까지 오지 않는다).
      // 결과가 없는 종류(정책자금 매칭)는 로딩을 연락처 단계 전에 이미 보여줬으므로 건너뛴다.
      // 결과 우선(resultFirst) 계산기는 결과를 이미 보여줬으므로 다시 공개하지 않는다.
      if (calculator && !calculator.noResult && !resultFirst) {
        setRevealing(true);
        setTimeout(() => setRevealing(false), 3000);
      }
      setSubmitted(true);
      onSubmitted?.();
    } catch (err) {
      // 인증 토큰이 만료·사용됨으로 거절되면 인증 칸을 처음으로 돌려 다시 받게 한다.
      if (verifyKey && err instanceof ApiError && err.message.includes("인증")) {
        setPhoneVerify(null);
        setVerifyNudge((n) => n + 1);
      }
      setSubmitError(err instanceof ApiError ? err.message : "제출에 실패했습니다.");
    } finally {
      setSubmitting(false);
    }
  }

  // 계산기: 접수가 끝난 **뒤** 결과를 보여준다(결과를 먼저 보여주면 그것만 보고 나간다).
  // 계산은 이미 끝나 있지만 3초 로딩을 거친다 — 즉시 뜨면 4개 답변으로 뽑은 숫자의 무게가 안 실린다.
  // 결과가 없는 종류(noResult)는 아래 일반 완료 화면(리드폼 완료화면 설정)으로 간다.
  if (submitted && calculator && calcView && !calculator.noResult && !resultFirst) {
    return revealing ? (
      <CalcLoadingView accentColor={style.accentColor} />
    ) : (
      <div className="calc-result-screen">
        <CalcResultView view={calcView} disclaimer={calculator.disclaimer} accentColor={style.accentColor} />
        <CalcFollowUp text={calculator.followUp} />
      </div>
    );
  }
  // 결과 우선 계산기: 결과는 이미 봤다 — 폼 완료 화면 + 계산기 후속 안내(상담 전화).
  if (submitted && calculator && resultFirst) {
    return (
      <div className="calc-result-screen">
        <CompletionView config={form.successConfig} accent={style.accentColor} />
        {calculator.followUp && <CalcFollowUp text={calculator.followUp} />}
      </div>
    );
  }
  if (submitted) return <CompletionView config={form.successConfig} accent={style.accentColor} />;

  return (
    <>
      {form.formType === "BASIC" ? (
        <form onSubmit={onSubmit}>
          {sorted.map((b, i) => (
            <LiveBlock
              key={i}
              block={b}
              idx={i}
              value={values[`f${i}`] ?? ""}
              onChange={(v) => setVal(`f${i}`, v)}
              accent={style.accentColor}
              extra={verifySlot(`f${i}`)}
            />
          ))}
          <ConsentInputs items={consentItems} agreed={agreed} setAgreed={setAgreed} accent={style.accentColor} />
          {submitError && <SubmitError message={submitError} />}
          <SubmitCtaButton
            styleConfig={form.styleConfig}
            type="submit"
            disabled={submitting}
            background={style.buttonColor}
            color={style.buttonText}
            style={{ width: "100%", marginTop: 8 }}
            label={submitting ? "제출 중…" : submitLabel}
          />
        </form>
      ) : (
        <StepFlow
          sorted={sorted}
          contactMessage={(form.typeConfig?.contactMessage as string) || ""}
          contactDescription={(form.typeConfig?.contactDescription as string) || ""}
          consentItems={consentItems}
          values={values} setVal={setVal}
          choices={choices} setChoices={setChoices}
          agreed={agreed} setAgreed={setAgreed}
          step={step} setStep={setStep}
          style={style} styleConfig={form.styleConfig} submitLabel={submitLabel}
          submitting={submitting} submitError={submitError}
          onSubmit={onSubmit}
          calcView={calcView}
          calcDisclaimer={calculator?.disclaimer ?? ""}
          calcGate={calculator?.gate ?? null}
          calcPreGateLoading={calculator?.preGateLoading ?? null}
          calcContactStepLabel={calculator?.contactStepLabel ?? "진단 결과"}
          calcResultFirst={resultFirst}
          verifySlot={verifySlot}
        />
      )}
    </>
  );
}

type LiveFieldProps = {
  block: FormBlock;
  idx: number;
  value: string;
  onChange: (v: string) => void;
  /** 라디오·체크박스의 선택 강조색. */
  accent?: string;
  /** 항목명·설명을 그리지 않는다 — 스텝형 질문처럼 제목을 바깥에서 따로 그릴 때. */
  bare?: boolean;
  /** 입력칸 바로 아래에 붙일 것(휴대폰 본인인증 칸). */
  extra?: ReactNode;
};

function LiveBlock(props: LiveFieldProps) {
  const { block } = props;
  switch (block.blockType) {
    case "IMAGE": {
      const url = block.content?.url as string | undefined;
      return url ? <img className="fr-img" src={url} alt={(block.content?.alt as string) || ""} /> : null;
    }
    case "HTML":
      return <HtmlBlock className="fr-html" html={(block.content?.html as string) || ""} />;
    case "TEXT":
      return <FormTextBlock content={block.content} />;
    case "DIVIDER":
      return <hr className="fr-divider" />;
    case "FIELD":
      return <LiveField {...props} />;
    default:
      return null;
  }
}

/**
 * 입력 항목 하나. 기본형 항목·스텝형 질문(choiceAsField 로 변환)·스텝형 연락처 항목이 모두 이걸로 그려진다 —
 * 입력 유형(lib/fieldTypes)을 늘리면 여기 분기 하나로 두 폼에 함께 반영된다.
 */
function LiveField({ block, idx, value, onChange, accent, bare, extra }: LiveFieldProps) {
  const type = block.fieldType || "text";
  const picked = isListField(type) ? parsePicked(value) : [];
  const multi = isMultiPick(block);
  /** 라디오(·단일 버튼 선택)는 하나만, 체크박스(·다중 버튼 선택)는 여러 개 — 이미 고른 걸 누르면 해제한다. */
  function pick(ci: number) {
    const next = multi ? (picked.includes(ci) ? picked.filter((x) => x !== ci) : [...picked, ci]) : [ci];
    onChange(next.join(","));
  }
  const choices = (block.options?.choices as string[]) ?? [];
  const inputType = type === "email" ? "email" : type === "tel" ? "tel" : type === "number" ? "number" : type === "date" ? "date" : "text";
  return (
    <div className={bare ? "sfr-field" : "field"}>
      {!bare && (
        <label htmlFor={`fld-${idx}`}>
          {block.label || "(제목 없음)"} {block.required && <span className="req">*</span>}
        </label>
      )}
      {!bare && (block.content?.description as string) && (
        <p className={`field-desc${descEmphasisClass(block.content?.descriptionEmphasis)}`}>{block.content?.description as string}</p>
      )}
      {type === "textarea" ? (
        <textarea id={`fld-${idx}`} className="input" rows={3} placeholder={block.placeholder ?? ""} required={block.required} value={value} onChange={(e) => onChange(e.target.value)} />
      ) : type === "select" ? (
        <select id={`fld-${idx}`} className="input" required={block.required} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{block.placeholder || "선택하세요"}</option>
          {choices.map((c, i) => <option key={i} value={c}>{c || `선택지 ${i + 1}`}</option>)}
        </select>
      ) : type === "button_choice" ? (
        <ButtonChoiceInput
          id={`fld-${idx}`}
          choices={choices}
          picked={picked}
          multiple={multi}
          layout={buttonChoiceLayout(block.options?.layout)}
          accent={accent}
          onPick={pick}
        />
      ) : isListField(type) ? (
        <div className="sfr-list" id={`fld-${idx}`} role={type === "radio" ? "radiogroup" : "group"}>
          {choices.map((c, i) => (
            <label key={i} className={`sfr-list-item ${picked.includes(i) ? "sel" : ""}`}>
              <input
                type={type}
                name={`fld-${idx}`}
                checked={picked.includes(i)}
                onChange={() => pick(i)}
                style={{ accentColor: accent }}
              />
              <span className="sfr-list-t">{c || `선택지 ${i + 1}`}</span>
            </label>
          ))}
        </div>
      ) : type === "radio_group" ? (
        <RadioGroupInput id={`fld-${idx}`} name={`fld-${idx}`} rows={groupRows(block)} choices={choices} value={value} onChange={onChange} accent={accent} />
      ) : type === "tel" ? (
        <PhoneInput3 id={`fld-${idx}`} value={value} onChange={onChange} required={block.required} />
      ) : type === "address" || type === "address_detail" ? (
        <AddressInput id={`fld-${idx}`} value={value} onChange={onChange} placeholder={block.placeholder ?? ""} required={block.required} withDetail={type === "address_detail"} jibun={block.options?.jibun === true} />
      ) : (
        <input id={`fld-${idx}`} className="input" type={inputType} {...(type === "date" ? dateRange(block) : type === "number" ? numberRange(block) : {})} inputMode={type === "number" ? "numeric" : type === "email" ? "email" : undefined} placeholder={block.placeholder ?? ""} required={block.required} value={value} onChange={(e) => onChange(e.target.value)} />
      )}
      {extra}
    </div>
  );
}

function ConsentInputs({ items, agreed, setAgreed, accent }: { items: ConsentItem[]; agreed: Record<number, boolean>; setAgreed: (f: (p: Record<number, boolean>) => Record<number, boolean>) => void; accent: string }) {
  if (!items.length) return null;
  return (
    <div className="fr-consent">
      {items.map((it, i) => (
        <ConsentItemRow item={it} key={i}>
          <label className="fr-check">
            <input type="checkbox" checked={Boolean(agreed[i])} style={{ accentColor: accent }} onChange={(e) => setAgreed((p) => ({ ...p, [i]: e.target.checked }))} />{" "}
            {it.title} <span className={it.required ? "req" : "field-optional"}>({it.required ? "필수" : "선택"})</span>
          </label>
        </ConsentItemRow>
      ))}
    </div>
  );
}

function StepFlow(props: {
  sorted: FormBlock[];
  contactMessage: string;
  contactDescription: string;
  consentItems: ConsentItem[];
  values: Record<string, string>;
  setVal: (k: string, v: string) => void;
  choices: Record<number, number[]>;
  setChoices: (f: (p: Record<number, number[]>) => Record<number, number[]>) => void;
  agreed: Record<number, boolean>;
  setAgreed: (f: (p: Record<number, boolean>) => Record<number, boolean>) => void;
  step: number;
  setStep: (f: (s: number) => number) => void;
  style: ReturnType<typeof resolveStyle>;
  /** 제출 버튼 꾸밈(btn* 키) — 리드폼 styleConfig 그대로. */
  styleConfig: Record<string, unknown> | null | undefined;
  submitLabel: string;
  submitting: boolean;
  submitError: string;
  onSubmit: () => void;
  /** 계산기가 붙어 있으면 마지막 단계가 '결과 받기 위한 정보 입력' 화면이 된다. null = 계산기 없음. */
  calcView: CalcView | null;
  calcDisclaimer: string;
  /** 연락처 받기 전 유도 문구(계산기 정의). */
  calcGate: CalculatorDef["gate"] | null;
  /** 마지막 질문 뒤·연락처 단계 전 로딩 문구(정책자금 매칭 등). null = 로딩 없이 바로 연락처 단계. */
  calcPreGateLoading: CalculatorDef["preGateLoading"] | null;
  /** 계산기가 있을 때 연락처 단계 진행 표시줄 라벨. */
  calcContactStepLabel: string;
  /** 마지막 단계에 유도 문구 대신 **결과**를 보여주고 그 아래에서 연락처를 받는다(탕감액 v2). */
  calcResultFirst: boolean;
  /** 연락처 항목 키(`c{i}`)가 인증 대상이면 그 아래에 붙일 휴대폰 인증 칸. */
  verifySlot: (key: string) => ReactNode;
}) {
  const { verifySlot, sorted, contactMessage, contactDescription, consentItems, values, setVal, choices, setChoices, agreed, setAgreed, step, setStep, style, styleConfig, submitLabel, submitting, submitError, onSubmit, calcView, calcDisclaimer, calcGate, calcPreGateLoading, calcContactStepLabel, calcResultFirst } = props;
  const choiceBlocks = sorted.filter((b) => b.blockType === "CHOICE");
  const contactBlocks = sorted.filter((b) => b.blockType === "FIELD");
  /**
   * 단계 구성: [질문 0..n-1] → [마지막 단계]
   *
   * 계산기가 있으면 마지막 단계에 **결과와 연락처를 한 화면에** 둔다 —
   * 결과를 보려고 버튼을 한 번 더 누르게 만들면 그 클릭에서 이탈한다(사용자 결정 2026-08-13).
   */
  const hasCalc = calcView != null;
  const total = choiceBlocks.length + 1;
  const isContact = step >= choiceBlocks.length;
  const [stepError, setStepError] = useState("");
  /**
   * 연락처 단계 전 로딩("정책자금 매칭중…"). 질문을 다 답하고 연락처 단계에 **처음** 들어갈 때 한 번만 보여준다 —
   * '이전'으로 돌아갔다 다시 와도 또 기다리게 하지 않는다. 단일 선택 자동 진행·'다음' 버튼 어느 쪽으로
   * 들어와도 걸리도록 step 변화를 보고 띄운다.
   */
  const [preGateLoading, setPreGateLoading] = useState(false);
  const preGateShown = useRef(false);
  useEffect(() => {
    if (!isContact || !calcPreGateLoading || preGateShown.current) return;
    preGateShown.current = true;
    setPreGateLoading(true);
  }, [isContact, calcPreGateLoading]);
  // 타이머는 따로 둔다 — 위 effect 에서 정리까지 하면 StrictMode 의 이중 실행 때 타이머만 지워지고 로딩이 안 끝난다.
  useEffect(() => {
    if (!preGateLoading) return;
    const t = setTimeout(() => setPreGateLoading(false), calcPreGateLoading?.durationMs ?? 3000);
    return () => clearTimeout(t);
  }, [preGateLoading, calcPreGateLoading]);
  /**
   * 단일 선택 자동 진행 타이머. step 이 바뀌면(자동 진행 자신이든, "이전"/"다음" 수동 클릭이든)
   * 예약돼 있던 타이머를 정리한다 — 안 그러면 "선택 후 곧장 이전으로 되돌아가기" 같은 경우
   * 엉뚱한 단계에서 타이머가 뒤늦게 발화해 한 번 더 넘어가버린다.
   */
  const autoAdvanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (autoAdvanceTimer.current) {
      clearTimeout(autoAdvanceTimer.current);
      autoAdvanceTimer.current = null;
    }
  }, [step]);

  const { stopIfBlocked, notice } = useChoiceNotice(autoAdvanceTimer);

  function toggle(si: number, oi: number, multi: boolean) {
    setStepError("");
    setChoices((prev) => {
      const cur = prev[si] ?? choices[si] ?? [];
      const next = multi ? (cur.includes(oi) ? cur.filter((x) => x !== oi) : [...cur, oi]) : [oi];
      return { ...prev, [si]: next };
    });
    // 단일 선택(카드·목록)은 "다음"을 안 눌러도 고르면 바로 다음 단계로 넘어간다.
    // 선택 표시가 아주 잠깐 눈에 보이도록 최소한의 여유(100ms)만 둔다.
    if (!multi && !stopIfBlocked(choiceBlocks[si], oi)) scheduleAdvance();
  }
  /** 직업 칩 — 단일 선택이지만 아래 소득 칸을 채워야 하므로 자동으로 넘기지 않는다. */
  function pickJob(si: number, oi: number) {
    setStepError("");
    setChoices((prev) => ({ ...prev, [si]: [oi] }));
  }
  function scheduleAdvance() {
    if (autoAdvanceTimer.current) clearTimeout(autoAdvanceTimer.current);
    autoAdvanceTimer.current = setTimeout(() => setStep((s) => s + 1), 100);
  }

  // 필수 미응답·형식 오류 시 다음 단계로 진행 차단
  function goNext() {
    const b = choiceBlocks[step];
    // 결과 단계에는 입력이 없다 — 검증 없이 연락처 단계로 넘긴다.
    if (!b) {
      setStepError("");
      setStep((s) => s + 1);
      return;
    }
    if (stopIfBlocked(b, choices[step]?.[0])) return;
    if (stepAnswerType(b) === "job_income") {
      const e = jobIncomeError(jobValueAt(b, choices[step]), values[`s${step}`] ?? "", b.content?.required === true);
      if (e) {
        setStepError(e);
        return;
      }
    } else if (isCardAnswerType(stepAnswerType(b))) {
      if (b.content?.required === true && (choices[step] ?? []).length === 0) {
        setStepError("이 항목을 선택해주세요.");
        return;
      }
    } else {
      const e = fieldBlockError(choiceAsField(b), values[`s${step}`]);
      if (e) {
        setStepError(e);
        return;
      }
    }
    setStepError("");
    setStep((s) => s + 1);
  }
  function goPrev() {
    setStepError("");
    setStep((s) => s - 1);
  }

  if (preGateLoading && calcPreGateLoading) {
    return <CalcLoadingView accentColor={style.accentColor} title={calcPreGateLoading.title} desc={calcPreGateLoading.desc} />;
  }

  return (
    <div className="sfr">
      {notice}
      <div className="sfr-topbar">
        <div className="sfr-head">
          <span>{isContact ? (hasCalc ? calcContactStepLabel : "마지막 단계") : `질문 ${step + 1} / ${choiceBlocks.length}`}</span>
          <span>SSL 보안연결</span>
        </div>
        <div className="sfr-progress"><i style={{ width: `${((step + 1) / total) * 100}%`, background: style.accentColor }} /></div>
      </div>

      {!isContact ? (
        (() => {
          const b = choiceBlocks[step];
          const answerType = stepAnswerType(b);
          const multi = answerType === "multi";
          const opts = (b.content?.options as { label?: string; desc?: string }[]) ?? [];
          const sel = choices[step] ?? [];
          return (
            <div>
              <h3 className="t-h3" style={{ marginBottom: 4 }}>
                {(b.content?.question as string) || "질문"} {b.content?.required === true && <span className="req">*</span>}
              </h3>
              {(b.content?.description as string) && (
                <p className={`dash-sub${descEmphasisClass(b.content?.descriptionEmphasis)}`} style={{ marginTop: 0 }}>
                  {b.content?.description as string}
                </p>
              )}
              {answerType === "job_income" ? (
                <JobIncomeStep
                  block={b}
                  step={step}
                  picked={sel[0]}
                  onPick={(oi) => pickJob(step, oi)}
                  income={values[`s${step}`] ?? ""}
                  onIncome={(v) => {
                    setStepError("");
                    setVal(`s${step}`, v);
                  }}
                  accent={style.accentColor}
                />
              ) : answerType === "number" && (b.content?.unit as string | undefined) ? (
                // 금액 질문 — 단위("만원")를 칸 안에 크게, 아래 한글 금액(설계 문서 §7).
                <MoneyInput
                  id={`fld-${2000 + step}`}
                  value={values[`s${step}`] ?? ""}
                  onChange={(v) => {
                    setStepError("");
                    setVal(`s${step}`, v);
                  }}
                  unit={b.content?.unit as string}
                  placeholder={(b.content?.placeholder as string) || ""}
                  accent={style.accentColor}
                />
              ) : isCardAnswerType(answerType) ? (
                <CardOptions key={step} options={opts} selected={sel} multi={multi}
                  accent={style.accentColor} onPick={(i) => toggle(step, i, multi)} />
              ) : (
                // 카드형이 아니면 기본형과 같은 입력 컴포넌트 — 제목은 위 질문이 대신한다.
                <LiveField
                  bare
                  block={choiceAsField(b)}
                  idx={2000 + step}
                  value={values[`s${step}`] ?? ""}
                  onChange={(v) => {
                    setStepError("");
                    setVal(`s${step}`, v);
                    // 라디오는 단일 카드처럼 고르면 바로 다음 단계로 넘어간다.
                    // 단일 '버튼 선택'도 마찬가지(다중은 여러 개 고를 수 있어야 하므로 넘기지 않는다).
                    if (answerType === "radio" || (answerType === "button_choice" && b.content?.multiple !== true)) scheduleAdvance();
                  }}
                  accent={style.accentColor}
                />
              )}
            </div>
          );
        })()
      ) : (
        <div>
          {/* 계산기: 결과를 보려면 정보를 입력해야 한다 — 결과 먼저 보여주면 리드가 안 남는다. */}
          {hasCalc && calcResultFirst && calcView ? (
            // 결과 우선: 결과 → (대상이면) 상담 유도 → 연락처 안내. 마케터 안내 문구는 쓰지 않는다.
            <>
              <CalcResultView view={calcView} disclaimer={calcDisclaimer} accentColor={style.accentColor} />
              {calcView.cta?.lead && (
                <p className="calc-cta-lead" style={{ background: `${style.accentColor}1f`, color: style.accentColor }}>
                  {calcView.cta.lead}
                </p>
              )}
              {calcView.cta?.contactPrompt && <p className="calc-contact-prompt">{calcView.cta.contactPrompt}</p>}
            </>
          ) : hasCalc && calcGate ? (
            <CalcGateView
              // 계산기 기본 문구 대신, 마케터가 '마지막 단계·연락처'에 입력한 상단 안내 문구/설명이
              // 있으면 그걸로 덮어쓴다 — 계산기가 붙어도 이 두 입력이 화면에 반영돼야 한다.
              gate={{
                ...calcGate,
                title: contactMessage.trim() ? contactMessage : calcGate.title,
                highlight: contactDescription.trim() ? contactDescription : calcGate.highlight,
              }}
              accentColor={style.accentColor}
            />
          ) : (
            <h3 className="t-h3" style={{ marginBottom: 12 }}>{contactMessage || "연락처를 남겨주세요"}</h3>
          )}
          {!hasCalc && contactDescription && (
            <p className="dash-sub" style={{ marginTop: 0, marginBottom: 12 }}>
              {contactDescription}
            </p>
          )}
          {contactBlocks.map((b, i) => (
            <LiveField key={i} block={b} idx={1000 + i} value={values[`c${i}`] ?? ""} onChange={(v) => setVal(`c${i}`, v)} accent={style.accentColor} extra={verifySlot(`c${i}`)} />
          ))}
          <ConsentInputs items={consentItems} agreed={agreed} setAgreed={setAgreed} accent={style.accentColor} />
          {submitError && <SubmitError message={submitError} />}
        </div>
      )}

      {stepError && <p className="auth-error" style={{ marginTop: 12 }}>{stepError}</p>}
      <div className="sfr-nav">
        {step > 0 && <button className="btn btn-ghost" type="button" onClick={goPrev}>이전</button>}
        {isContact ? (
          <SubmitCtaButton
            styleConfig={styleConfig}
            disabled={submitting}
            onClick={onSubmit}
            background={style.buttonColor}
            color={style.buttonText}
            style={{ flex: 1 }}
            label={submitting ? "제출 중…" : submitLabel}
          />
        ) : (
          <button className="btn" type="button" style={{ flex: 1, background: style.accentColor, color: style.accentText }} onClick={goNext}>다음</button>
        )}
      </div>
    </div>
  );
}

/** 제출 오류 문구. 휴대폰 인증을 건너뛴 경우는 빨간 볼드로 강조한다(사용자 요청 2026-11-09). */
function SubmitError({ message }: { message: string }) {
  const verify = message === PHONE_VERIFY_REQUIRED || message.includes("휴대폰 인증");
  return (
    <p className={verify ? "auth-error pv-required-error" : "auth-error"} role="alert">
      {message}
    </p>
  );
}

/** 직업+소득 단계에서 고른 직업의 value(없으면 라벨). 미선택이면 undefined. */
function jobValueAt(block: FormBlock, picked: number[] | undefined): string | undefined {
  const opts = (block.content?.options as { label?: string; value?: string }[]) ?? [];
  const o = opts[(picked ?? [])[0]];
  return o ? o.value ?? o.label : undefined;
}

/**
 * 직업 + 월 소득 한 화면(탕감액 v2 2번 질문). 위에 직업 칩, 아래 금액 칸 — 무직이면 금액 칸을 숨긴다
 * (소득 0 으로 본다). 칩을 골라도 자동으로 넘어가지 않는다: 아래 소득을 마저 넣어야 하기 때문이다.
 */
function JobIncomeStep({
  block,
  step,
  picked,
  onPick,
  income,
  onIncome,
  accent,
}: {
  block: FormBlock;
  step: number;
  picked: number | undefined;
  onPick: (oi: number) => void;
  income: string;
  onIncome: (digits: string) => void;
  accent: string;
}) {
  const opts = (block.content?.options as { label?: string; value?: string }[]) ?? [];
  const o = picked == null ? undefined : opts[picked];
  const noJob = o != null && (o.value ?? o.label) === NO_JOB_VALUE;
  return (
    <div>
      <div className="job-chips" role="radiogroup" aria-label="직업">
        {opts.map((op, i) => {
          const sel = picked === i;
          return (
            <button
              key={i}
              type="button"
              role="radio"
              aria-checked={sel}
              className={`job-chip${sel ? " sel" : ""}`}
              style={sel ? { borderColor: accent, background: `${accent}1f`, color: accent } : undefined}
              onClick={() => onPick(i)}
            >
              {op.label || `선택지 ${i + 1}`}
            </button>
          );
        })}
      </div>
      {!noJob && (
        <>
          <label className="job-income-label" htmlFor={`fld-${2000 + step}`}>
            월 소득 (세후)
          </label>
          <MoneyInput
            id={`fld-${2000 + step}`}
            value={income}
            onChange={onIncome}
            unit={block.content?.unit as string | undefined}
            placeholder={(block.content?.placeholder as string) || ""}
            accent={accent}
          />
        </>
      )}
    </div>
  );
}
