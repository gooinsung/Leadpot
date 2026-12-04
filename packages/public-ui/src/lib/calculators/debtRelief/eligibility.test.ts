import { describe, expect, it } from "vitest";
import { DISQUALIFY_SHORT, DISQUALIFY_TEXT, MIN_DEBT_WON, screenDebtRelief, type ScreeningInput } from "./eligibility";

const PASS: ScreeningInput = {
  totalDebt: 50_000_000,
  monthlyIncome: 2_500_000,
  assets: 10_000_000,
  job: "employee",
  debtMix: "mixed",
  recentDischarge: false,
};

describe("screenDebtRelief — 개인회생 불가 조건", () => {
  it("통과: 채무 5천만·소득 250만·재산 1천만·직장인·섞여 있음·면책 없음 → []", () => {
    expect(screenDebtRelief(PASS)).toEqual([]);
  });

  it("채무 2천만원 미만이면 불가, 정확히 2천만원은 통과", () => {
    expect(MIN_DEBT_WON).toBe(20_000_000);
    expect(screenDebtRelief({ ...PASS, totalDebt: 19_999_999, assets: 0 })).toEqual(["DEBT_UNDER_MIN"]);
    expect(screenDebtRelief({ ...PASS, totalDebt: 20_000_000 })).toEqual([]);
  });

  it("무직이거나 소득 0 이면 불가", () => {
    expect(screenDebtRelief({ ...PASS, job: "none" })).toEqual(["NO_INCOME"]);
    expect(screenDebtRelief({ ...PASS, job: undefined, monthlyIncome: 0 })).toEqual(["NO_INCOME"]);
  });

  it("재산이 채무 이상이면 불가, 채무보다 1원 적으면 통과, 재산을 안 물었으면 판정 안 함", () => {
    expect(screenDebtRelief({ ...PASS, assets: PASS.totalDebt })).toEqual(["ASSETS_EXCEED_DEBT"]);
    expect(screenDebtRelief({ ...PASS, assets: PASS.totalDebt - 1 })).toEqual([]);
    expect(screenDebtRelief({ ...PASS, assets: undefined })).toEqual([]);
  });

  it("담보·체납만 있으면 불가", () => {
    expect(screenDebtRelief({ ...PASS, debtMix: "secured_only" })).toEqual(["SECURED_ONLY"]);
    expect(screenDebtRelief({ ...PASS, debtMix: "mixed" })).toEqual([]);
    expect(screenDebtRelief({ ...PASS, debtMix: "unsecured_only" })).toEqual([]);
  });

  it("5년 내 면책 이력이 있으면 불가", () => {
    expect(screenDebtRelief({ ...PASS, recentDischarge: true })).toEqual(["RECENT_DISCHARGE"]);
  });

  it("채무 10억원 초과면 불가, 정확히 10억원은 통과", () => {
    expect(screenDebtRelief({ ...PASS, totalDebt: 1_000_000_001 })).toEqual(["DEBT_OVER_LIMIT"]);
    expect(screenDebtRelief({ ...PASS, totalDebt: 1_000_000_000 })).toEqual([]);
  });

  it("여러 개 동시에 걸리면 고정 순서로 전부 낸다", () => {
    expect(
      screenDebtRelief({ ...PASS, totalDebt: 10_000_000, assets: 0, job: "none", recentDischarge: true }),
    ).toEqual(["DEBT_UNDER_MIN", "NO_INCOME", "RECENT_DISCHARGE"]);
  });

  it("묻지 않은 항목(옛 폼)은 판정에서 건너뛴다", () => {
    expect(screenDebtRelief({ totalDebt: 50_000_000, monthlyIncome: 2_500_000 })).toEqual([]);
  });

  it("화면 문구·저장 라벨이 스펙과 같다", () => {
    expect(DISQUALIFY_TEXT).toEqual({
      DEBT_UNDER_MIN: "총 채무가 2,000만원 미만이면 신청이 불가해요",
      NO_INCOME: "아르바이트·일용직·직장·사업 등 고정 수입이 있어야 신청할 수 있어요",
      ASSETS_EXCEED_DEBT: "재산이 빚보다 많은 경우 신청이 불가해요",
      SECURED_ONLY: "담보대출과 세금 체납만 있는 경우 신청이 불가해요",
      RECENT_DISCHARGE: "최근 5년 안에 면책받은 이력이 있으면 신청이 불가해요",
      DEBT_OVER_LIMIT: "채무가 10억원을 넘으면 개인회생 신청이 불가해요",
    });
    expect(DISQUALIFY_SHORT).toEqual({
      DEBT_UNDER_MIN: "채무 2천만원 미만",
      NO_INCOME: "고정 수입 없음",
      ASSETS_EXCEED_DEBT: "재산이 채무 이상",
      SECURED_ONLY: "담보·체납만 있음",
      RECENT_DISCHARGE: "5년 내 면책 이력",
      DEBT_OVER_LIMIT: "채무 10억원 초과",
    });
  });
});
