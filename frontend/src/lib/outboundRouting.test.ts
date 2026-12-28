import { describe, expect, it } from "vitest";
import type { OutboundStatus } from "../api/client";
import { canRecoverPending, deliveryBlockReason, deliveryLabel, outboundEnabledForMode, routingTargets } from "./outboundRouting";

function lead(status: OutboundStatus | null, id: string | null = null) {
  return { outboundWebhookStatus: status, outboundTargetId: id };
}

describe("외부 API 전달 · 순차 분배", () => {
  it("단일 전송과 순차 분배는 각 모드의 활성화 키만 읽는다", () => {
    const single = { outboundWebhookEnabled: true, outboundRoutingEnabled: false };
    const multi = { outboundWebhookEnabled: false, outboundRoutingEnabled: true };
    expect(outboundEnabledForMode(null)).toBe(false);
    expect(outboundEnabledForMode({ outboundWebhookEnabled: true })).toBe(true);
    expect(outboundEnabledForMode({ ...single, outboundMode: "SINGLE" })).toBe(true);
    expect(outboundEnabledForMode({ ...multi, outboundMode: "SINGLE" })).toBe(false);
    expect(outboundEnabledForMode({ ...single, outboundMode: "ROUND_ROBIN" })).toBe(false);
    expect(outboundEnabledForMode({ ...multi, outboundMode: "ROUND_ROBIN" })).toBe(true);
  });

  it("순차 분배 모드에서만 업체를 노출한다", () => {
    const outboundTargets = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
    expect(routingTargets({ outboundTargets })).toEqual([]);
    expect(routingTargets({ outboundMode: "SINGLE", outboundTargets })).toEqual([]);
    expect(routingTargets({ outboundMode: "ROUND_ROBIN", outboundTargets })).toEqual(outboundTargets);
  });

  it("미전송과 보류 건의 분배, 기존 업체 성공·실패 재전송를 허용한다", () => {
    expect(deliveryBlockReason(lead(null), true)).toBe("");
    expect(deliveryBlockReason(lead("HELD"), true)).toBe("");
    expect(deliveryBlockReason(lead("SUCCESS", "b"), true)).toBe("");
    expect(deliveryBlockReason(lead("FAILED", "b"), true)).toBe("");
  });

  it("단일 연동에서 성공·실패 재전송을 유지하되 순차 분배는 막는다", () => {
    for (const item of [lead("SUCCESS"), lead("FAILED")]) {
      expect(deliveryBlockReason(item, false)).toBe("");
      expect(deliveryBlockReason(item, true)).not.toBe("");
    }
    for (const item of [lead("HELD"), lead("SUCCESS", "b"), lead("FAILED", "b")]) {
      expect(deliveryBlockReason(item, false)).not.toBe("");
    }
  });

  it("단일 일괄 전송의 대기 건만 수동 재시도로 복구하고 예약은 계속 막는다", () => {
    const pending = { ...lead("PENDING"), outboundScheduledAt: null };
    expect(canRecoverPending(pending, false)).toBe(true);
    expect(deliveryBlockReason(pending, false)).not.toBe("");
    expect(canRecoverPending(pending, true)).toBe(false);
    expect(canRecoverPending({ ...pending, outboundTargetId: "a" }, false)).toBe(false);
    expect(canRecoverPending({ ...pending, outboundScheduledAt: "2030-01-01T10:00:00Z" }, false)).toBe(false);
    expect(canRecoverPending({ ...pending, outboundWebhookStatus: "UNKNOWN" }, false)).toBe(false);
  });

  it("대기·수신 미확정 리드의 일반 전송과 예약을 차단한다", () => {
    for (const item of [lead("PENDING"), lead("PENDING", "a"), lead("UNKNOWN", "b")]) {
      expect(deliveryBlockReason(item, true)).not.toBe("");
      expect(deliveryBlockReason(item, false)).not.toBe("");
    }
  });

  it("수신 확인 필요, 분배 보류, 실패를 구별한다", () => {
    expect(deliveryLabel("UNKNOWN")).toBe("수신 확인 필요");
    expect(deliveryLabel("HELD")).toBe("분배 보류");
    expect(deliveryLabel("FAILED")).toBe("실패");
  });
});
