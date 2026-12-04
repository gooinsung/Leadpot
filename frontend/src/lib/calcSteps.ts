import type { CalculatorDef } from "@leadpot/public-ui";

/**
 * 계산기 정의 → 스텝형 질문 단계. 편집 화면(FormEditPage)이 이걸로 질문을 만든다.
 * React 없이 테스트하려고 페이지에서 떼어 냈다.
 */
export interface CalcStepSeed {
  question: string;
  description: string;
  answerType: string;
  placeholder: string;
  required: boolean;
  options: { label: string; desc: string; value?: string }[];
  defaultIndex: null;
  /** 이 단계의 답이 들어갈 계산 입력 키(`totalDebt` 등). */
  calcInput: string;
  /** `job_income` 전용: 고른 직업 칩의 value 가 들어갈 계산 입력 키. 블록 `content.calcChoiceInput` 으로 저장된다. */
  calcChoiceInput?: string;
  /** 금액 칸 단위("만원"). 블록 `content.unit` 으로 저장되어 공개 폼이 칸 오른쪽에 크게 붙인다. */
  unit?: string;
  varKey?: string | null;
}

/**
 * 계산기 정의 → 질문 단계 자동 생성 (사용자 결정 2026-08-13: 수동 매핑이 아니라 자동 생성).
 * 오매핑으로 결과가 조용히 틀리는 것을 원천 차단한다 — 틀린 결과의 책임은 리드팟으로 온다.
 */
export function stepsFromCalculator(def: CalculatorDef): CalcStepSeed[] {
  return def.inputs.map((it) => ({
    question: it.question,
    description: it.description ?? "",
    answerType: it.answerType,
    placeholder: it.placeholder ?? "",
    required: it.required,
    options: (it.options ?? []).map((o) => ({ label: o.label, desc: o.desc ?? "", value: o.value })),
    defaultIndex: null,
    calcInput: it.key,
    ...(it.choiceKey ? { calcChoiceInput: it.choiceKey } : {}),
    ...(it.unit ? { unit: it.unit } : {}),
  }));
}

/**
 * "계산기 질문 최신으로 다시 만들기" — 정의대로 새로 만들되, 같은 계산 입력(calcInput)을 가진 기존 단계의
 * 변수키(varKey)는 이어받는다. 키가 바뀌면 그 질문을 쓰던 문자 템플릿({{f1}} 등)이 조용히 비게 된다.
 */
export function regenerateCalcSteps(
  def: CalculatorDef,
  prev: { calcInput?: string | null; varKey?: string | null }[],
): CalcStepSeed[] {
  const keyByInput = new Map<string, string>();
  for (const p of prev) if (p.calcInput && p.varKey) keyByInput.set(p.calcInput, p.varKey);
  return stepsFromCalculator(def).map((s) => {
    const varKey = keyByInput.get(s.calcInput);
    return varKey ? { ...s, varKey } : s;
  });
}
