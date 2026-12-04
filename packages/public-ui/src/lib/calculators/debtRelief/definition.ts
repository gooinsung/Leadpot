import type { LeadAnswer } from "../../../api/client";
import { formatKrw, formatWon, manwonToWon, toInt } from "../format";
import type { CalcView, CalculatorDef } from "../types";
import { DISQUALIFY_SHORT, DISQUALIFY_TEXT, screenDebtRelief, type DebtMix, type Job } from "./eligibility";
import { calcDebtRelief, type DebtReliefResult } from "./index";
import { LATEST_YEAR } from "./standards";

/**
 * 개인회생 탕감액 계산기 정의 — 자격 판정({@link screenDebtRelief})과 계산({@link calcDebtRelief})을
 * 폼·화면에 붙이는 껍데기. 여기가 하는 일은 "질문 스펙 · 표시 문구 · 리드 저장 형태"뿐이다.
 *
 * 흐름(사용자 결정 2026-12-04): 질문 6개 → "진단 중" 2초 → **결과 + 연락처 한 화면** → 접수.
 * 연락처를 받기 전에 대상 여부·금액을 보여주고, 대상이 아니어도 상담을 원하면 연락처를 받는다.
 */

const COUNT_OPTIONS = (max: number, suffix = "명") =>
  Array.from({ length: max + 1 }, (_, i) => ({
    label: i === max ? `${i}${suffix} 이상` : `${i}${suffix}`,
    value: String(i),
  }));

const JOB_OPTIONS: { label: string; value: Job }[] = [
  { label: "직장인", value: "employee" },
  { label: "자영업·사업자", value: "business" },
  { label: "프리랜서", value: "freelancer" },
  { label: "아르바이트·일용직", value: "parttime" },
  { label: "무직", value: "none" },
];

const DEBT_MIX_OPTIONS: { label: string; value: DebtMix }[] = [
  { label: "담보대출·세금 체납만 있어요", value: "secured_only" },
  { label: "일반 채무와 섞여 있어요", value: "mixed" },
  { label: "일반 채무만 있어요", value: "unsecured_only" },
];

// ── 결과 화면 문구(사용자 지정 2026-12-04) ─────────────────────────────
const TITLE_ELIGIBLE = "개인회생 탕감 대상입니다";
const TITLE_INELIGIBLE = "개인회생 신청 대상이 아니에요";
const CAUTION = "※ 입력하신 정보로 계산한 예상치로, 정확하지 않을 수 있어요. 상담을 통해 정확한 내용을 확인하세요.";
const CTA_ELIGIBLE = {
  lead: "상담을 통해 감면액이 달라질 수 있어요. 지금 바로 상담 신청하세요!",
  contactPrompt: "추가로 생활 여건·채무 사정 정보가 있으면 최종 확인이 가능해요. 이름과 연락처를 남겨주세요.",
  submitLabel: "지금 바로 무료 상담 신청",
};
const CTA_INELIGIBLE = {
  lead: "",
  contactPrompt: "더 자세한 상담을 원하시면 연락처를 남겨주세요.",
  submitLabel: "상담 신청하기",
};
/** 조건은 통과했지만 소득이 매달 갚을 최소액에도 못 미쳐 금액을 낼 수 없는 드문 경우. */
const NOTICE_CONSULT = "소득에 비해 매달 갚아야 할 최소 금액이 커서, 정확한 탕감액은 상담으로 확인이 필요해요.";
/** 재산을 입력값 그대로 청산가치로 보기 때문에(면제재산 공제 안 함) 상담에서 좋아질 수 있음을 알린다. */
const WARNING_ASSETS_EXEMPT = "전월세 보증금 등 일부 재산은 갚을 금액 계산에서 빠질 수 있어, 상담 시 탕감액이 더 늘어날 수 있어요.";

/** 기존 결과 항목 5개(이름을 바꾸면 구글시트 열·알림톡 변수가 깨진다). */
const LEGACY_LABELS = ["예상 탕감액", "예상 탕감률", "예상 월 변제금", "월 가용소득", "변제 대상 채무"] as const;

/** 총변제액을 결정한 기준 → 사용자에게 보여줄 한 줄 설명. 결과 신뢰도의 핵심이다. */
const BINDING_HINT: Record<DebtReliefResult["bindingConstraint"], string> = {
  DISPOSABLE_INCOME: "소득에서 생계비를 뺀 금액(가용소득)으로 정해졌습니다",
  MIN_REPAYMENT: "법이 정한 최소 변제금액(최저변제액)이 적용됐습니다",
  LIQUIDATION_VALUE: "보유 재산 가치만큼은 갚아야 하는 원칙(청산가치 보장)이 적용됐습니다",
  FULL_DEBT: "소득이 충분해 채무를 전액 변제하게 됩니다",
};

/** 전제·경고 플래그 → 화면 문구. 재산 관련 경고를 맨 앞에 둔다(오차가 위험한 방향이다). */
const WARNING_TEXT: Partial<Record<string, string>> = {
  ASSETS_ASSUMED_ZERO: "재산이 없다고 가정한 결과입니다. 재산이 있으면 탕감액이 줄어듭니다.",
  SECURED_DEBT_NOT_SPLIT: "담보 대출을 분리하지 않고 전체를 무담보 채무로 계산했습니다.",
  EXTRA_LIVING_COST_OMITTED:
    "주거비·의료비 등 추가 생계비를 넣지 않았습니다. 인정받으면 탕감액이 더 늘어납니다.",
  EXTRA_LIVING_COST_CAPPED: "추가 생계비가 법정 상한(기준 중위소득 100%)에 걸려 일부만 반영됐습니다.",
  LIVING_COST_PRORATED: "배우자 소득이 있어 생계비를 소득 비율로 나눠 계산했습니다.",
  PERIOD_EXTENDED: "법정 최소 변제금액을 맞추기 위해 변제기간이 36개월보다 길어졌습니다.",
  LIVING_COST_REDUCED:
    "소득이 법정 생계비보다 적어, 생계비를 줄여 변제하는 안으로 계산했습니다. 실무에서 흔한 방식이지만 법원 재량이라 상담으로 확인이 필요합니다.",
  NO_RELIEF: "소득이 충분해 탕감 없이 전액 변제하게 됩니다. 개인회생의 실익이 거의 없습니다.",
};

/** 기존 5개 항목을 같은 값으로 채운다(대상 아님·상담 필요 리드). */
function fillLegacy(value: string): Record<string, string> {
  return Object.fromEntries(LEGACY_LABELS.map((l) => [l, value]));
}

function pickJob(raw: string | undefined): Job | undefined {
  return JOB_OPTIONS.some((o) => o.value === raw) ? (raw as Job) : undefined;
}
function pickDebtMix(raw: string | undefined): DebtMix | undefined {
  return DEBT_MIX_OPTIONS.some((o) => o.value === raw) ? (raw as DebtMix) : undefined;
}
function pickDischarge(raw: string | undefined): boolean | undefined {
  if (raw === "yes") return true;
  if (raw === "no") return false;
  return undefined;
}

function run(raw: Record<string, string>): CalcView {
  const totalDebt = manwonToWon(raw.totalDebt);
  const monthlyIncome = manwonToWon(raw.monthlyIncome);
  // 선택지를 안 고른 경우와 0을 구분해야 한다 — 미입력이면 undefined 로 넘겨 '재산 0 가정' 경고가 붙게 한다.
  // 옛 폼의 재산 선택지 값(0·1000·3000·5000·8000)도 만원 금액으로 그대로 읽힌다.
  const assets = raw.assets === undefined || raw.assets === "" ? undefined : manwonToWon(raw.assets);

  // ── ① 자격 판정 ──
  const codes = screenDebtRelief({
    totalDebt,
    monthlyIncome,
    assets,
    job: pickJob(raw.job),
    debtMix: pickDebtMix(raw.debtMix),
    recentDischarge: pickDischarge(raw.recentDischarge),
  });
  if (codes.length > 0) {
    return {
      ok: false,
      title: TITLE_INELIGIBLE,
      headlineLabel: "",
      headline: "",
      reasons: codes.map((c) => DISQUALIFY_TEXT[c]),
      cta: CTA_INELIGIBLE,
      breakdown: [],
      warnings: [],
      data: { ...fillLegacy("대상 아님"), "진단 결과": "대상 아님", "불가 사유": codes.map((c) => DISQUALIFY_SHORT[c]).join(", ") },
    };
  }

  // ── ② 계산 ──
  const r = calcDebtRelief({
    totalDebt,
    monthlyIncome,
    dependents: toInt(raw.dependents),
    assets,
    // 담보채무는 1번 질문에서 이미 제외하고 받았으므로 0 을 **명시**한다.
    // undefined 로 두면 "담보 대출을 분리하지 않았다" 경고가 늘 붙어 거짓 안내가 된다.
    securedDebt: 0,
    // 자녀 교육비(추가생계비)는 묻지 않는다 — 탕감액이 **낮게** 나오고(안전한 방향)
    // EXTRA_LIVING_COST_OMITTED 경고가 그대로 상담 훅이 된다.
    minorChildren: 0,
  });
  return r.eligible ? eligibleView(r) : consultView();
}

/** 조건은 통과했는데 금액을 낼 수 없는 경우 — 대상으로 보고 상담으로 넘긴다. */
function consultView(): CalcView {
  return {
    ok: false,
    title: TITLE_ELIGIBLE,
    headlineLabel: "",
    headline: "",
    notice: NOTICE_CONSULT,
    cta: CTA_ELIGIBLE,
    breakdown: [],
    warnings: [],
    data: { ...fillLegacy("상담 필요"), "진단 결과": "상담 필요", "불가 사유": "" },
  };
}

function eligibleView(r: DebtReliefResult): CalcView {
  const months = r.repaymentMonths;
  const warnings = (r.assumptions as string[]).map((f) => WARNING_TEXT[f]).filter((s): s is string => !!s);
  if (r.liquidationValue > 0) warnings.unshift(WARNING_ASSETS_EXEMPT);
  return {
    ok: true,
    title: TITLE_ELIGIBLE,
    // 탕감률을 가장 크게 — 금액보다 비율이 더 강하게 꽂힌다(사용자 결정 2026-08-13).
    headlineLabel: "나의 예상 탕감률은?",
    headline: `${r.reliefRate}%`,
    headlineSub: `예상 탕감액 ${formatKrw(r.reliefAmount)}`,
    headlineNote: `월 ${formatKrw(r.monthlyRepayment)}씩 ${months}개월 상환`,
    caution: CAUTION,
    cta: CTA_ELIGIBLE,
    breakdown: [
      { label: "변제 대상 채무", value: formatWon(r.unsecuredDebt), hint: "담보 채무 제외" },
      {
        label: `적용 생계비 (${r.householdSize}인 가구)`,
        value: formatWon(r.livingCost),
        hint: r.assumptions.includes("LIVING_COST_REDUCED")
          ? "변제가 가능하도록 줄여 적용한 금액"
          : `${r.year}년 기준 중위소득의 60%`,
      },
      { label: "월 가용소득", value: formatWon(r.disposableIncome), hint: "소득 − 생계비" },
      { label: "법정 최소 변제금액", value: formatWon(r.minRepayment) },
      { label: "청산가치 (재산)", value: formatWon(r.liquidationValue) },
      { label: "총 변제금액", value: formatWon(r.totalRepayment), hint: BINDING_HINT[r.bindingConstraint] },
      { label: "월 변제금", value: `${formatWon(r.monthlyRepayment)} × ${months}개월` },
    ],
    warnings,
    data: {
      "예상 탕감액": formatKrw(r.reliefAmount),
      "예상 탕감률": `${r.reliefRate}%`,
      "예상 월 변제금": `${formatWon(r.monthlyRepayment)} × ${months}개월`,
      "월 가용소득": formatWon(r.disposableIncome),
      "변제 대상 채무": formatWon(r.unsecuredDebt),
      "진단 결과": "대상",
      "불가 사유": "",
    },
  };
}

export const debtReliefCalculator: CalculatorDef = {
  key: "debtRelief",
  name: "개인회생 탕감액 계산기",
  description:
    "채무·직업과 소득·부양가족·재산·담보 구성·면책 이력을 묻고, 신청 대상인지와 개인회생으로 얼마를 탕감받을 수 있는지 법정 산식으로 계산합니다. 결과와 함께 연락처를 받습니다.",
  disclaimer:
    "본 결과는 법정 산식에 따른 예상치이며 실제 인가 금액은 법원 심리(추가 생계비 인정 범위·재산 평가·채권자 이의)에 따라 달라질 수 있습니다. 법률 자문이 아닙니다.",

  resultBeforeContact: true,
  preGateLoading: {
    title: `${LATEST_YEAR}년 최신 데이터로 진단 중이에요`,
    desc: "입력하신 정보로 개인회생 가능 여부와 탕감액을 계산하고 있어요",
    durationMs: 2000,
  },

  // 규격상 필수라 남겨 두지만 resultBeforeContact 모드에서는 화면에 쓰이지 않는다(문구는 CalcView.cta).
  // 제출 버튼 씨앗값(빌더)으로만 쓰인다.
  gate: {
    title: "진단이 끝났습니다",
    highlight: "",
    bullets: [],
    explain: { title: "", body: "" },
    submitLabel: CTA_ELIGIBLE.submitLabel,
  },

  followUp:
    "위 진단 내용으로 **도산 전문 변호사가 직접 무료 상담 전화**를 드리고 있습니다.\n전화를 꼭 받아 더 자세한 설명을 들어보세요 — 추가 생계비를 인정받으면 탕감액이 더 늘어날 수 있습니다.",

  // 빌더 미리보기용 예시 — 채무 8,000만 / 직장인 월 450만 / 3인 / 재산 1,000만
  sampleInput: {
    totalDebt: "8000",
    monthlyIncome: "450",
    job: "employee",
    dependents: "2",
    assets: "1000",
    debtMix: "mixed",
    recentDischarge: "no",
  },

  // toAnswers() 의 label 과 순서·문구가 같아야 한다. 앞 5개는 이름을 바꾸지 않는다.
  outputLabels: [...LEGACY_LABELS, "진단 결과", "불가 사유"],

  inputs: [
    {
      key: "totalDebt",
      // 담보채무를 따로 묻지 않고 여기서 제외시킨다(사용자 결정 2026-08-13, B안).
      question: "주택담보대출을 제외한 총 채무는 얼마인가요?",
      description: "카드·신용대출·연체금 등을 합한 금액이에요. 주택담보대출은 빼고 입력해주세요.",
      required: true,
      answerType: "number",
      unit: "만원",
      placeholder: "예: 5000",
    },
    {
      key: "monthlyIncome",
      // 가용소득은 **채무자 본인**의 소득으로 산정한다. 배우자 소득은 합산하지 않는다.
      question: "직업과 월 소득을 알려주세요",
      description: "아르바이트·일용직·직장·사업 등 고정 수입이 있기만 하면 가능해요. 세금을 뺀 본인 소득만 입력해주세요.",
      required: true,
      answerType: "job_income",
      choiceKey: "job",
      unit: "만원",
      placeholder: "예: 250",
      options: JOB_OPTIONS,
    },
    {
      key: "dependents",
      // 소득이 있는 배우자·성인 가족은 부양가족이 아니다. 포함하면 생계비가 부풀려진다.
      question: "본인이 부양하는 가족이 몇 명인가요?",
      description: "본인은 제외하고, 소득이 있는 가족도 빼고 세어주세요. 부양가족이 많으면 탕감액이 커집니다.",
      required: true,
      answerType: "single",
      options: COUNT_OPTIONS(4),
    },
    {
      key: "assets",
      question: "보유하신 재산은 얼마인가요?",
      description: "부동산·차량·전월세 보증금·예금·보험 해지환급금 합계예요. 대략적인 금액도 괜찮아요. 없으면 0을 입력해주세요.",
      required: true,
      answerType: "number",
      unit: "만원",
      placeholder: "예: 1000 (없으면 0)",
    },
    {
      key: "debtMix",
      question: "담보대출이나 밀린 세금이 있으세요?",
      required: true,
      answerType: "single",
      options: DEBT_MIX_OPTIONS,
    },
    {
      key: "recentDischarge",
      question: "최근 5년 안에 법원에서 면책받은 적이 있으세요?",
      description: "개인회생을 끝까지 마친 경우예요. 진행 중이거나 중간에 멈췄다면 '없어요'를 눌러주세요.",
      required: true,
      answerType: "single",
      options: [
        { label: "있어요", value: "yes" },
        { label: "없어요", value: "no" },
      ],
    },
  ],

  run,

  /**
   * 여기 label 이 그대로 **구글시트 열 이름**이자 **문자·알림톡 변수**(`{{예상 탕감액}}`)가 된다.
   * 값은 {@link CalcView.data} 에서만 가져온다 — 화면 문구를 파싱하면 문구 수정 때마다 저장이 깨진다.
   */
  toAnswers(view): LeadAnswer[] {
    return this.outputLabels.map((label) => ({
      label,
      fieldType: "calc",
      value: view.data[label] ?? "",
    }));
  },
};
