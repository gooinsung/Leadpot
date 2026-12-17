/** 브라우저의 현지 시간대와 무관하게 예약은 항상 한국 시간으로 입력하고 표시한다. */
export function koreaInput(ms: number) {
  return new Date(ms + 9 * 3600000).toISOString().slice(0, 16);
}

export function scheduleIso(value: string) {
  const ms = Date.parse(value + "+09:00");
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

export function scheduleLabel(iso: string) {
  return new Date(iso).toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "medium", hour12: false,
  });
}
