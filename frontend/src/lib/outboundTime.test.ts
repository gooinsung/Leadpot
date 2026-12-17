import { expect, it } from "vitest";
import { koreaInput, scheduleIso } from "./outboundTime";

it("한국 시간 기준으로 날짜 경계를 넘어 왕복한다", () => {
  const utc = "2026-12-31T15:37:00.000Z";
  expect(koreaInput(Date.parse(utc))).toBe("2027-01-01T00:37");
  expect(scheduleIso("2027-01-01T00:37")).toBe(utc);
  expect(scheduleIso("")).toBe("");
});
