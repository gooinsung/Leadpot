import type { Lead, OutboundTarget, OutboundTargetStats } from "../api/client";

export const outboundStateLabels: Record<OutboundTargetStats["state"], string> = {
  ACTIVE: "전송 가능", DAILY: "오늘 마감", TOTAL: "누적 마감",
  PAUSED: "재개 대기", DISABLED: "사용 안 함", BUSY: "결과 대기",
};

export const HELD_FILTER = "__held__";

/** 순차 분배 설정은 이전 버전의 단일 웹훅이 켜지지 않도록 전용 키를 사용한다. */
export function outboundEnabledForMode(config: Record<string, unknown> | null | undefined): boolean {
  return config?.outboundMode === "ROUND_ROBIN"
    ? config.outboundRoutingEnabled === true
    : config?.outboundWebhookEnabled === true;
}

export function routingTargets(config: Record<string, unknown> | null | undefined): OutboundTarget[] {
  return config?.outboundMode === "ROUND_ROBIN" && Array.isArray(config.outboundTargets)
    ? config.outboundTargets : [];
}

export function deliveryLabel(status: string | null | undefined): string {
  switch (status) {
    case "SUCCESS": return "성공";
    case "FAILED": return "실패";
    case "PENDING": return "전송 대기";
    case "HELD": return "분배 보류";
    case "UNKNOWN": return "수신 확인 필요";
    default: return "미전송";
  }
}

/** 기존 단일 일괄 전송은 서버 재시작으로 대기에 남은 건에 한해 상세에서 직접 복구할 수 있다. */
export function canRecoverPending(
  lead: Pick<Lead, "outboundTargetId" | "outboundWebhookStatus" | "outboundScheduledAt">,
  routing: boolean,
): boolean {
  return !routing && !lead.outboundTargetId && !lead.outboundScheduledAt && lead.outboundWebhookStatus === "PENDING";
}

/** 일반 전송·예약에서 같은 기준으로 중복 전송을 방지한다. 실제 배정과 한도 판정은 서버에서 처리한다. */
export function deliveryBlockReason(
  lead: Pick<Lead, "outboundTargetId" | "outboundWebhookStatus">,
  routing: boolean,
): string {
  const status = lead.outboundWebhookStatus;
  if (status === "PENDING") return "전송 처리 중입니다.";
  if (status === "UNKNOWN") return "업체의 수신 여부를 먼저 확인해주세요.";
  if (lead.outboundTargetId && status === "SUCCESS") return "분배를 완료한 리드는 다시 전송할 수 없습니다.";
  if (routing && !lead.outboundTargetId && (status === "SUCCESS" || status === "FAILED")) {
    return "기존 단일 연동으로 전송한 리드는 순차 분배할 수 없습니다.";
  }
  if (!routing && (lead.outboundTargetId || status === "HELD")) {
    return "순차 분배로 접수한 리드는 단일 연동으로 보낼 수 없습니다.";
  }
  return "";
}
