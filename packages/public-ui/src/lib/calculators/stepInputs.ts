import type { FormBlock } from "../../api/client";
import { isCardAnswerType, isListField, parsePicked, stepAnswerType } from "../fieldTypes";
import { formatKrw } from "./format";

/**
 * 계산기 질문 단계의 화면 무관 로직 — 금액 입력칸 표시, 직업+소득 단계, 계산 입력 수집.
 * React 없이 테스트하려고 컴포넌트에서 떼어 냈다.
 */

/** 직업 선택지에서 '무직' 의 value. 고르면 소득칸을 숨기고 소득을 0으로 본다. */
export const NO_JOB_VALUE = "none";

/** 숫자만 남기고 최대 12자리. "50,000,000" → "50000000" */
export function parseMoneyDigits(input: string): string {
  return input.replace(/\D/g, "").slice(0, 12);
}

/** 표시용 콤마. "12300" → "12,300" */
export function formatMoneyDigits(digits: string): string {
  return digits ? Number(digits).toLocaleString("ko-KR") : "";
}

/** 칸 아래 한글 금액. 지금은 만원 단위만 지원한다. "12300" → "1억 2,300만원" */
export function moneyPreview(digits: string, unit: string | undefined): string {
  if (!digits || unit !== "만원") return "";
  return formatKrw(Number(digits) * 10_000);
}

/** 직업+소득 단계 검증. 에러 문구 또는 null. 무직이면 소득이 없어도 통과한다. */
export function jobIncomeError(jobValue: string | undefined, incomeDigits: string, required: boolean): string | null {
  if (!required) return null;
  if (!jobValue) return "직업을 선택해주세요.";
  if (jobValue !== NO_JOB_VALUE && !incomeDigits) return "월 소득을 입력해주세요.";
  return null;
}

/** 직업+소득 단계의 리드 저장값. 예: "직장인 · 월 250만원", 무직이면 "무직". */
export function jobIncomeAnswer(jobLabel: string, jobValue: string, incomeDigits: string, unit: string | undefined): string {
  if (jobValue === NO_JOB_VALUE || !incomeDigits) return jobLabel;
  return `${jobLabel} · 월 ${formatMoneyDigits(incomeDigits)}${unit ?? ""}`;
}

/**
 * 계산기 입력값 모으기 — 질문(CHOICE) 블록 중 `content.calcInput` 이 붙은 것들의 답을
 * `{계산기입력키: 값}` 으로 만든다.
 *
 * 인덱스가 아니라 블록에 박힌 키로 찾으므로 **마케터가 단계 순서를 바꿔도 안 깨진다**.
 * 카드 선택지는 `value`(계산에 쓰는 값)를 우선하고 없으면 라벨을 쓴다.
 * 직업+소득(`job_income`)은 금액을 `calcInput` 으로, 고른 직업의 value 를 `calcChoiceInput` 으로 담는다.
 */
export function collectCalcInputs(
  choiceBlocks: FormBlock[],
  values: Record<string, string>,
  choices: Record<number, number[]>,
): Record<string, string> {
  const raw: Record<string, string> = {};
  choiceBlocks.forEach((b, i) => {
    const key = b.content?.calcInput as string | undefined;
    if (!key) return;
    const answerType = stepAnswerType(b);
    const opts = (b.content?.options as { label?: string; value?: string }[]) ?? [];
    if (answerType === "job_income") {
      const picked = opts[(choices[i] ?? [])[0]];
      const jobValue = picked?.value ?? picked?.label ?? "";
      const choiceKey = b.content?.calcChoiceInput as string | undefined;
      if (choiceKey && jobValue) raw[choiceKey] = jobValue;
      const v = (values[`s${i}`] ?? "").trim();
      if (jobValue === NO_JOB_VALUE) raw[key] = "0";
      else if (v) raw[key] = v;
      return;
    }
    if (isCardAnswerType(answerType) || isListField(answerType)) {
      const idx = isCardAnswerType(answerType) ? choices[i] ?? [] : parsePicked(values[`s${i}`] ?? "");
      const picked = idx.map((oi) => opts[oi]?.value ?? opts[oi]?.label ?? "").filter(Boolean);
      // 미선택은 키를 넣지 않는다 — 계산기가 '미입력'과 '0'을 구분해 전제 경고를 붙인다.
      if (picked.length) raw[key] = picked.join(",");
    } else {
      const v = (values[`s${i}`] ?? "").trim();
      if (v) raw[key] = v;
    }
  });
  return raw;
}
