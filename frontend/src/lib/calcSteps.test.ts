import { describe, expect, it } from "vitest";
import { findCalculator } from "@leadpot/public-ui";
import { regenerateCalcSteps, stepsFromCalculator } from "./calcSteps";

const debtRelief = findCalculator("debtRelief")!;

describe("stepsFromCalculator", () => {
  it("탕감액 계산기 → 질문 6개, 직업+소득·금액 단위가 함께 생성된다", () => {
    const steps = stepsFromCalculator(debtRelief);
    expect(steps).toHaveLength(6);
    expect(steps[1].answerType).toBe("job_income");
    expect(steps[1].calcChoiceInput).toBe("job");
    expect(steps[1].options.length).toBeGreaterThan(0);
    expect(steps[0].unit).toBe("만원");
    expect(steps[3].unit).toBe("만원");
    expect(steps[2].unit).toBeUndefined();
  });
});

describe("regenerateCalcSteps", () => {
  it("같은 calcInput 단계의 varKey 는 이어받고, 새 단계는 비워 둔다", () => {
    const steps = regenerateCalcSteps(debtRelief, [
      { calcInput: "totalDebt", varKey: "f1" },
      { calcInput: "assets", varKey: "f4" },
    ]);
    expect(steps.find((s) => s.calcInput === "totalDebt")?.varKey).toBe("f1");
    expect(steps.find((s) => s.calcInput === "assets")?.varKey).toBe("f4");
    expect(steps.find((s) => s.calcInput === "debtMix")?.varKey).toBeUndefined();
  });
});
