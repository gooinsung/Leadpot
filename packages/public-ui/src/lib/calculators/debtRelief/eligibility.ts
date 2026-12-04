/**
 * 개인회생 신청 **자격 판정**(불가 조건) — 계산 전에 거르는 단계.
 *
 * 탕감액 계산({@link ./index})과 분리한 이유: 여기 조건은 법정 산식이 아니라 "상담해도 진행이 안 되는 사람"을
 * 먼저 걸러 내는 실무 기준이다(사용자 결정 2026-12-04). 계산이 맞아도 이 조건에 걸리면 결과는 '불가'다.
 *
 * 묻지 않은 항목(`undefined`)은 판정에서 **건너뛴다** — 질문이 4개뿐이던 옛 폼도 그대로 돌아야 하기 때문이다.
 */

export type DisqualifyCode =
  | "DEBT_UNDER_MIN"
  | "NO_INCOME"
  | "ASSETS_EXCEED_DEBT"
  | "SECURED_ONLY"
  | "RECENT_DISCHARGE"
  | "DEBT_OVER_LIMIT";

/** 직업 선택지 값. `none` = 무직(고정 수입 없음). */
export type Job = "employee" | "business" | "freelancer" | "parttime" | "none";

/** 채무 구성. `secured_only` = 담보대출·세금 체납만 있음. */
export type DebtMix = "secured_only" | "mixed" | "unsecured_only";

export interface ScreeningInput {
  /** 주택담보대출을 뺀 총채무(원) */
  totalDebt: number;
  /** 월 소득(원) */
  monthlyIncome: number;
  /** 재산(원). undefined = 묻지 않음 */
  assets?: number;
  /** undefined = 묻지 않음 */
  job?: Job;
  /** undefined = 묻지 않음 */
  debtMix?: DebtMix;
  /** 최근 5년 내 면책 이력. undefined = 묻지 않음 */
  recentDischarge?: boolean;
}

/** 이 금액 미만이면 신청 불가(실무 기준). */
export const MIN_DEBT_WON = 20_000_000;
/** 무담보채무 한도(채무자회생법 제579조 1호). 넘으면 일반회생 대상. */
const DEBT_LIMIT_WON = 1_000_000_000;

/** 결과 화면에 그대로 나가는 불가 문구(사용자 지정 2026-12-04). */
export const DISQUALIFY_TEXT: Record<DisqualifyCode, string> = {
  DEBT_UNDER_MIN: "총 채무가 2,000만원 미만이면 신청이 불가해요",
  NO_INCOME: "아르바이트·일용직·직장·사업 등 고정 수입이 있어야 신청할 수 있어요",
  ASSETS_EXCEED_DEBT: "재산이 빚보다 많은 경우 신청이 불가해요",
  SECURED_ONLY: "담보대출과 세금 체납만 있는 경우 신청이 불가해요",
  RECENT_DISCHARGE: "최근 5년 안에 면책받은 이력이 있으면 신청이 불가해요",
  DEBT_OVER_LIMIT: "채무가 10억원을 넘으면 개인회생 신청이 불가해요",
};

/** 리드에 저장되는 짧은 사유(구글시트 '불가 사유' 열). */
export const DISQUALIFY_SHORT: Record<DisqualifyCode, string> = {
  DEBT_UNDER_MIN: "채무 2천만원 미만",
  NO_INCOME: "고정 수입 없음",
  ASSETS_EXCEED_DEBT: "재산이 채무 이상",
  SECURED_ONLY: "담보·체납만 있음",
  RECENT_DISCHARGE: "5년 내 면책 이력",
  DEBT_OVER_LIMIT: "채무 10억원 초과",
};

/** 걸린 불가 조건을 **전부**, 고정된 순서로 돌려준다. 빈 배열 = 통과. */
export function screenDebtRelief(input: ScreeningInput): DisqualifyCode[] {
  const out: DisqualifyCode[] = [];
  if (input.totalDebt < MIN_DEBT_WON) out.push("DEBT_UNDER_MIN");
  if (input.totalDebt > DEBT_LIMIT_WON) out.push("DEBT_OVER_LIMIT");
  if (input.job === "none" || input.monthlyIncome <= 0) out.push("NO_INCOME");
  // 같아도 불가 — 재산만큼은 갚아야 하므로(청산가치 보장) 탕감액이 0이 된다.
  if (input.assets !== undefined && input.assets >= input.totalDebt) out.push("ASSETS_EXCEED_DEBT");
  if (input.debtMix === "secured_only") out.push("SECURED_ONLY");
  if (input.recentDischarge === true) out.push("RECENT_DISCHARGE");
  return out;
}
