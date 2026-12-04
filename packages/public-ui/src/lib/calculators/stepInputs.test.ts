import { describe, expect, it } from "vitest";
import type { FormBlock } from "../../api/client";
import { isCardAnswerType } from "../fieldTypes";
import {
  collectCalcInputs,
  formatMoneyDigits,
  jobIncomeAnswer,
  jobIncomeError,
  moneyPreview,
  parseMoneyDigits,
} from "./stepInputs";

function choice(content: Record<string, unknown>, sortOrder = 0): FormBlock {
  return { sortOrder, blockType: "CHOICE", content };
}

const JOBS = [
  { label: "직장인", value: "employee" },
  { label: "무직", value: "none" },
];

describe("금액 입력칸 헬퍼", () => {
  it("parseMoneyDigits: 숫자만 남기고 최대 12자리", () => {
    expect(parseMoneyDigits("50,000,000")).toBe("50000000");
    expect(parseMoneyDigits("5천 만원")).toBe("5");
    expect(parseMoneyDigits("1234567890123")).toBe("123456789012");
    expect(parseMoneyDigits("")).toBe("");
  });

  it("formatMoneyDigits: 콤마 표시", () => {
    expect(formatMoneyDigits("12300")).toBe("12,300");
    expect(formatMoneyDigits("0")).toBe("0");
    expect(formatMoneyDigits("")).toBe("");
  });

  it("moneyPreview: 만원 단위면 한글 금액, 그 외 단위는 빈 문자열", () => {
    expect(moneyPreview("5000", "만원")).toBe("5,000만원");
    expect(moneyPreview("12300", "만원")).toBe("1억 2,300만원");
    expect(moneyPreview("50000", "만원")).toBe("5억원");
    expect(moneyPreview("0", "만원")).toBe("0원");
    expect(moneyPreview("", "만원")).toBe("");
    expect(moneyPreview("5000", "원")).toBe("");
    expect(moneyPreview("5000", undefined)).toBe("");
  });
});

describe("직업 + 소득 단계", () => {
  it("job_income 은 카드형(자동 다음 단계)이 아니다", () => {
    expect(isCardAnswerType("job_income")).toBe(false);
  });

  it("jobIncomeError: 직업 미선택·소득 미입력을 막고, 무직이면 소득 없이 통과", () => {
    expect(jobIncomeError(undefined, "250", true)).toBe("직업을 선택해주세요.");
    expect(jobIncomeError("employee", "", true)).toBe("월 소득을 입력해주세요.");
    expect(jobIncomeError("employee", "250", true)).toBeNull();
    expect(jobIncomeError("none", "", true)).toBeNull();
    expect(jobIncomeError(undefined, "", false)).toBeNull();
  });

  it("jobIncomeAnswer: 저장값", () => {
    expect(jobIncomeAnswer("직장인", "employee", "250", "만원")).toBe("직장인 · 월 250만원");
    expect(jobIncomeAnswer("무직", "none", "250", "만원")).toBe("무직");
  });
});

describe("collectCalcInputs", () => {
  it("재산 0 은 \"0\" 으로 담긴다(미입력과 구분)", () => {
    const blocks = [choice({ answerType: "number", calcInput: "assets", unit: "만원" })];
    expect(collectCalcInputs(blocks, { s0: "0" }, {})).toEqual({ assets: "0" });
    expect(collectCalcInputs(blocks, { s0: "" }, {})).toEqual({});
  });

  it("job_income → 금액은 calcInput, 고른 직업 value 는 calcChoiceInput 으로", () => {
    const blocks = [choice({ answerType: "job_income", calcInput: "monthlyIncome", calcChoiceInput: "job", options: JOBS })];
    expect(collectCalcInputs(blocks, { s0: "250" }, { 0: [0] })).toEqual({ monthlyIncome: "250", job: "employee" });
  });

  it("무직이면 소득은 \"0\"", () => {
    const blocks = [choice({ answerType: "job_income", calcInput: "monthlyIncome", calcChoiceInput: "job", options: JOBS })];
    expect(collectCalcInputs(blocks, { s0: "250" }, { 0: [1] })).toEqual({ monthlyIncome: "0", job: "none" });
  });

  it("카드 선택은 value 를 쓰고, calcInput 없는 질문은 건너뛴다", () => {
    const blocks = [
      choice({ answerType: "single", calcInput: "debtMix", options: [{ label: "담보만", value: "secured_only" }] }, 0),
      choice({ answerType: "single", options: [{ label: "아무거나" }] }, 1),
    ];
    expect(collectCalcInputs(blocks, {}, { 0: [0], 1: [0] })).toEqual({ debtMix: "secured_only" });
  });
});
