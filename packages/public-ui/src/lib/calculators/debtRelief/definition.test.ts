import { describe, expect, it } from "vitest";

import { debtReliefCalculator as def } from "./definition";
import { CALCULATORS, findCalculator } from "../registry";
import { policyFundCalculator } from "../policyFund/definition";

/**
 * 계산기 "정의" 계층 테스트 — 계산식 자체는 index.test.ts, 불가 조건은 eligibility.test.ts 가 검증한다.
 * 여기서 막는 것은 **폼·시트·문자와의 접합부가 조용히 깨지는 것**과 **화면 문구**다.
 */

/** 정상 계산이 나오는 입력(1인 가구·월 250만·채무 5천만·재산 없음·직장인·섞여 있음·면책 없음). */
const OK_RAW = {
  totalDebt: "5000",
  monthlyIncome: "250",
  job: "employee",
  dependents: "0",
  assets: "0",
  debtMix: "mixed",
  recentDischarge: "no",
};

/** 사용자 사례(2026-12-04): 채무 4억·월 200만·3인 가구·재산 3천만. */
const CASE_4EOK = {
  totalDebt: "40000",
  monthlyIncome: "200",
  job: "employee",
  dependents: "2",
  assets: "3000",
  debtMix: "mixed",
  recentDischarge: "no",
};

const CAUTION = "※ 입력하신 정보로 계산한 예상치로, 정확하지 않을 수 있어요. 상담을 통해 정확한 내용을 확인하세요.";

describe("질문 구성", () => {
  it("질문은 6개, 이 순서다(2026-12-04 결정)", () => {
    expect(def.inputs.map((i) => i.key)).toEqual(["totalDebt", "monthlyIncome", "dependents", "assets", "debtMix", "recentDischarge"]);
  });

  it("금액 질문은 만원 단위를 갖는다", () => {
    const unitOf = (k: string) => def.inputs.find((i) => i.key === k)?.unit;
    expect(unitOf("totalDebt")).toBe("만원");
    expect(unitOf("monthlyIncome")).toBe("만원");
    expect(unitOf("assets")).toBe("만원");
  });

  it("2번은 직업 칩 + 소득 한 화면이고 고른 직업은 job 키로 들어간다", () => {
    const q = def.inputs[1];
    expect(q.answerType).toBe("job_income");
    expect(q.choiceKey).toBe("job");
    expect(q.options?.map((o) => o.value)).toEqual(["employee", "business", "freelancer", "parttime", "none"]);
    expect(q.description).toContain("고정 수입이 있기만 하면 가능해요");
  });

  it("담보대출은 1번 질문에서 제외하도록 안내한다", () => {
    // 이 안내가 사라지면 담보대출을 포함해 입력하는 사람이 생겨 탕감액이 과대 추정된다.
    expect(def.inputs[0].description).toContain("주택담보대출은 빼고");
  });

  it("담보대출을 묻지 않으므로 '분리하지 않았다' 경고는 뜨지 않는다", () => {
    expect(def.run(OK_RAW).warnings.some((w) => w.includes("담보 대출을 분리하지"))).toBe(false);
  });

  it("추가생계비 미반영 경고는 계속 뜬다(상담 훅)", () => {
    expect(def.run(OK_RAW).warnings.some((w) => w.includes("추가 생계비"))).toBe(true);
  });
});

describe("계약(다른 계층과의 접합부)", () => {
  it("outputLabels 는 기존 5개 이름 그대로 + 진단 결과·불가 사유", () => {
    expect(def.outputLabels).toEqual(["예상 탕감액", "예상 탕감률", "예상 월 변제금", "월 가용소득", "변제 대상 채무", "진단 결과", "불가 사유"]);
  });

  it("outputLabels 와 toAnswers 의 label 이 모든 결과 갈래에서 정확히 일치한다", () => {
    // 어긋나면 빌더가 안내한 {{변수}} 가 실제 리드에 없어 문자가 빈칸으로 나간다.
    for (const raw of [OK_RAW, def.sampleInput, { ...OK_RAW, recentDischarge: "yes" }, { ...OK_RAW, totalDebt: "10000", monthlyIncome: "40", assets: "3000" }]) {
      expect(def.toAnswers(def.run(raw)).map((a) => a.label)).toEqual(def.outputLabels);
    }
  });

  it("결과 답변은 모두 fieldType=calc 로 저장되고 ** 강조 표시가 없다", () => {
    const answers = def.toAnswers(def.run({ ...OK_RAW, recentDischarge: "yes" }));
    expect(answers.every((a) => a.fieldType === "calc")).toBe(true);
    expect(answers.some((a) => a.value.includes("**"))).toBe(false);
  });

  it("registry 로 찾을 수 있고 없는 키는 null 이다", () => {
    expect(findCalculator("debtRelief")).toBe(def);
    expect(findCalculator("nope")).toBeNull();
    expect(findCalculator(undefined)).toBeNull();
  });

  it("계산기 key 가 중복되지 않는다", () => {
    const keys = CALCULATORS.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("모든 계산기가 면책 문구를 갖는다(강제 노출 대상)", () => {
    expect(CALCULATORS.every((c) => c.disclaimer.trim().length > 0)).toBe(true);
  });

  it("선택형 입력의 선택지는 모두 계산값(value)을 갖는다", () => {
    for (const input of def.inputs) {
      if (input.answerType === "number") continue;
      expect(input.options?.length, `${input.key} 선택지 없음`).toBeGreaterThan(0);
      expect(input.options?.every((o) => o.value.trim() !== ""), `${input.key} 선택지 value 누락`).toBe(true);
    }
  });

  it("결과를 연락처보다 먼저 보여주고, 진단 중 로딩은 2초다", () => {
    expect(def.resultBeforeContact).toBe(true);
    expect(def.preGateLoading?.title).toBe("2026년 최신 데이터로 진단 중이에요");
    expect(def.preGateLoading?.durationMs).toBe(2000);
  });

  it("정책자금 계산기는 기존 흐름 그대로다", () => {
    expect(policyFundCalculator.resultBeforeContact).toBeFalsy();
  });
});

describe("대상 — 탕감액을 보여주고 상담 신청으로 잇는다", () => {
  const view = def.run(CASE_4EOK);

  it("4억 사례: 대상, 탕감률 92.5%, 3억 7,000만원, 월 50만원 × 60개월", () => {
    expect(view.ok).toBe(true);
    expect(view.title).toBe("개인회생 탕감 대상입니다");
    expect(view.headlineLabel).toBe("나의 예상 탕감률은?");
    expect(view.headline).toBe("92.5%");
    expect(view.headlineSub).toBe("예상 탕감액 3억 7,000만원");
    expect(view.headlineNote).toBe("월 50만원씩 60개월 상환");
  });

  it("금액 아래 '정확하지 않을 수 있다' 문구와 상담 유도 문구가 붙는다", () => {
    expect(view.caution).toBe(CAUTION);
    expect(view.cta).toEqual({
      lead: "상담을 통해 감면액이 달라질 수 있어요. 지금 바로 상담 신청하세요!",
      contactPrompt: "추가로 생활 여건·채무 사정 정보가 있으면 최종 확인이 가능해요. 이름과 연락처를 남겨주세요.",
      submitLabel: "지금 바로 무료 상담 신청",
    });
  });

  it("리드에 진단 결과 '대상'이 남는다", () => {
    expect(view.data["진단 결과"]).toBe("대상");
    expect(view.data["불가 사유"]).toBe("");
    expect(view.data["예상 탕감액"]).toBe("3억 7,000만원");
  });

  it("재산이 있으면 보증금 안내가 경고 맨 앞에 온다", () => {
    expect(view.warnings[0]).toBe("전월세 보증금 등 일부 재산은 갚을 금액 계산에서 빠질 수 있어, 상담 시 탕감액이 더 늘어날 수 있어요.");
  });

  it("재산 0이면 '재산 없음 가정' 경고도, 보증금 안내도 없다", () => {
    const w = def.run(OK_RAW).warnings;
    expect(w.some((s) => s.includes("재산이 없다고 가정"))).toBe(false);
    expect(w.some((s) => s.includes("보증금"))).toBe(false);
  });

  it("'재산이 많다'·'파산' 안내는 더 이상 나오지 않는다", () => {
    expect(JSON.stringify(view)).not.toMatch(/개인파산|재산이 소득에 비해/);
  });
});

describe("불가 — 걸린 조건만 보여주고 연락처를 받는다", () => {
  const view = def.run({ ...OK_RAW, totalDebt: "1500", recentDischarge: "yes" });

  it("ok=false, 불가 제목과 걸린 조건 문구", () => {
    expect(view.ok).toBe(false);
    expect(view.title).toBe("개인회생 신청 대상이 아니에요");
    expect(view.reasons).toEqual(["총 채무가 2,000만원 미만이면 신청이 불가해요", "최근 5년 안에 면책받은 이력이 있으면 신청이 불가해요"]);
    expect(view.cta).toEqual({ lead: "", contactPrompt: "더 자세한 상담을 원하시면 연락처를 남겨주세요.", submitLabel: "상담 신청하기" });
  });

  it("리드에 '대상 아님'과 짧은 사유가 남는다", () => {
    expect(view.data["진단 결과"]).toBe("대상 아님");
    expect(view.data["불가 사유"]).toBe("채무 2천만원 미만, 5년 내 면책 이력");
    expect(view.data["예상 탕감액"]).toBe("대상 아님");
  });

  it("무직·담보만·재산 과다도 각각 불가가 된다", () => {
    expect(def.run({ ...OK_RAW, job: "none", monthlyIncome: "0" }).reasons).toEqual(["아르바이트·일용직·직장·사업 등 고정 수입이 있어야 신청할 수 있어요"]);
    expect(def.run({ ...OK_RAW, debtMix: "secured_only" }).reasons).toEqual(["담보대출과 세금 체납만 있는 경우 신청이 불가해요"]);
    expect(def.run({ ...OK_RAW, assets: "5000" }).reasons).toEqual(["재산이 빚보다 많은 경우 신청이 불가해요"]);
  });
});

describe("상담 필요 — 조건은 통과했지만 금액을 낼 수 없는 드문 경우", () => {
  // 채무 1억·월 40만·재산 3천만 → 월 50만을 갚아야 하는데 소득이 40만
  const view = def.run({ ...OK_RAW, totalDebt: "10000", monthlyIncome: "40", assets: "3000" });

  it("대상 제목 + 상담 확인 안내, 리드에 '상담 필요'", () => {
    expect(view.ok).toBe(false);
    expect(view.title).toBe("개인회생 탕감 대상입니다");
    expect(view.notice).toBe("소득에 비해 매달 갚아야 할 최소 금액이 커서, 정확한 탕감액은 상담으로 확인이 필요해요.");
    expect(view.reasons ?? []).toEqual([]);
    expect(view.cta?.submitLabel).toBe("지금 바로 무료 상담 신청");
    expect(view.data["진단 결과"]).toBe("상담 필요");
  });
});

describe("옛 폼(질문 4개, 재산이 선택지 값) 호환", () => {
  it("없는 답(직업·담보 구성·면책)은 판정에서 건너뛰고 정상 계산된다", () => {
    const view = def.run({ totalDebt: "5000", monthlyIncome: "250", dependents: "2", assets: "1000" });
    expect(view.ok).toBe(true);
    expect(view.reasons ?? []).toEqual([]);
    expect(view.breakdown.find((b) => b.label === "청산가치 (재산)")?.value).toBe("10,000,000원");
  });

  it("재산을 안 고르면 '재산 없음 가정' 경고가 붙는다", () => {
    const view = def.run({ totalDebt: "5000", monthlyIncome: "250", dependents: "0" });
    expect(view.warnings.some((w) => w.includes("재산이 없다고 가정"))).toBe(true);
  });
});

describe("입력 단위 변환·결과 재료", () => {
  it("만원 단위 입력이 원으로 환산된다", () => {
    const view = def.run(OK_RAW);
    expect(view.breakdown.find((b) => b.label === "변제 대상 채무")?.value).toBe("50,000,000원");
    // 월소득 250만원 - 생계비 1,538,543 = 961,457
    expect(view.breakdown.find((b) => b.label === "월 가용소득")?.value).toBe("961,457원");
    expect(def.toAnswers(view).find((a) => a.label === "예상 탕감률")?.value).toBe("30.8%");
  });

  it("빌더 미리보기 예시는 대상(정상 계산)으로 나온다", () => {
    const view = def.run(def.sampleInput);
    expect(view.ok).toBe(true);
    expect(view.headline).toMatch(/^\d/);
  });

  it("'AI' 라는 표현을 쓰지 않는다(법정 산식 계산이다 · 2026-08-13 결정)", () => {
    const text = [def.name, def.description, def.followUp, def.preGateLoading?.title ?? "", def.preGateLoading?.desc ?? ""].join(" ");
    expect(text).not.toMatch(/\bAI\b/i);
  });

  it("총 변제금액에 '왜 이 금액인지' 근거가 붙는다", () => {
    expect(def.run(OK_RAW).breakdown.find((b) => b.label === "총 변제금액")?.hint).toContain("가용소득");
    // 3인 가구·월 360만·채무 8천만·재산 5천만 → 청산가치가 하한
    const view = def.run({ ...OK_RAW, totalDebt: "8000", monthlyIncome: "360", dependents: "2", assets: "5000" });
    expect(view.breakdown.find((b) => b.label === "총 변제금액")?.hint).toContain("청산가치");
  });

  it("후속 안내 문구가 채워져 있다", () => {
    expect(def.followUp).toContain("무료 상담 전화");
  });
});
