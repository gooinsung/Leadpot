import { describe, expect, it } from "vitest";
import { newTarget, readOutbound, validateOutbound, writeOutbound } from "./outboundSettings";

const legacy = {
  outboundWebhookEnabled: true, outboundWebhookUrl: "https://example.com/a",
  outboundWebhookMethod: "POST",
  outboundWebhookParams: [
    { source: "answer", name: "visit", value: "", varKey: "f1", part: "row:1", rowLabel: "방문" },
    { source: "uniqueKey", name: "id", value: "", suffix: "ip", ipDigits: 6 },
  ],
};

function example() {
  const config = readOutbound(legacy);
  const a = { ...newTarget([], config.single), dailyLimit: 7 };
  const b = { ...newTarget([a]), url: "https://example.com/b", dailyLimit: 3, totalLimit: 15 };
  config.targets = [a, b];
  config.mode = "ROUND_ROBIN";
  return config;
}

describe("외부 DB 업체별 전송 설정", () => {
  it("기존 폼의 다른 항목을 저장해도 외부 전송 설정이 달라지지 않는다", () => {
    for (const original of [{}, legacy, { ...legacy, outboundWebhookEnabled: false, outboundExtra: 123 }]) {
      const saved = readOutbound(original);
      expect(writeOutbound(saved, saved)).toEqual(original);
    }
    const saved = readOutbound(legacy);
    const returned = { ...saved, targets: example().targets };
    expect(writeOutbound(returned, saved)).toEqual(legacy);
    const modified = writeOutbound({ ...saved, single: { ...saved.single, url: "https://example.com/x" } }, saved);
    expect(modified).toEqual({ ...legacy, outboundWebhookUrl: "https://example.com/x" });
  });

  it("교대 전송을 끄면 두 스위치를 모두 끄고 미완성 업체 대신 기존 업체 ID와 설정을 보존한다", () => {
    const saved = readOutbound(writeOutbound(example(), readOutbound(legacy)));
    const config = { ...saved, enabled: false, targets: [...saved.targets, newTarget(saved.targets)] };
    expect(validateOutbound(config)).toBeNull();
    const off = writeOutbound(config, saved);
    expect(off).toEqual({ ...saved.original, outboundWebhookEnabled: false, outboundRoutingEnabled: false });
    const paused = readOutbound(off);
    expect(paused.enabled).toBe(false);
    expect(writeOutbound({ ...paused, enabled: true }, paused)).toEqual(saved.original);
  });

  it("교대 전송에서는 단일 스위치가 켜져 있어도 교대 스위치만 읽고 단일 전송을 차단한다", () => {
    const config = { ...legacy, outboundMode: "ROUND_ROBIN", outboundTargets: example().targets };
    const missing = readOutbound(config);
    expect(missing.enabled).toBe(false);
    expect(writeOutbound(missing, missing)).toEqual({
      ...config, outboundWebhookEnabled: false, outboundRoutingEnabled: false,
    });
    const both = readOutbound({ ...config, outboundRoutingEnabled: true });
    expect(both.enabled).toBe(true);
    expect(writeOutbound(both, both)).toEqual({
      ...config, outboundWebhookEnabled: false, outboundRoutingEnabled: true,
    });
  });

  it("단일 모드로 돌아가면 교대만 끄고 이전 단일 URL·매핑과 업체 설정을 복원한다", () => {
    const saved = readOutbound(writeOutbound(example(), readOutbound(legacy)));
    const single = writeOutbound({ ...saved, mode: "SINGLE" }, saved);
    expect(single).toEqual({ ...saved.original, ...legacy, outboundMode: "SINGLE", outboundRoutingEnabled: false });
    expect(readOutbound(single).enabled).toBe(true);
    const prior = readOutbound(single);
    expect(writeOutbound({ ...prior, mode: "ROUND_ROBIN" }, prior)).toEqual(saved.original);
  });

  it("교대 설정 도중 연동을 끄면 단일 모드에 임시 업체와 교대 설정을 남기지 않는다", () => {
    const config = { ...example(), enabled: false };
    expect(writeOutbound(config, readOutbound(legacy))).toEqual({ ...legacy, outboundWebhookEnabled: false });
  });

  it("기존 단일 설정을 보존하며 새 업체는 별도 ID와 파라미터를 가진다", () => {
    expect(readOutbound(legacy).mode).toBe("SINGLE");
    const config = example();
    const [a, b] = config.targets;
    expect(a.id).not.toBe(b.id);
    expect(a.params).toEqual(config.single.params);
    expect(a.params[0]).not.toBe(config.single.params[0]);
    expect(b.params).toEqual([]);
    expect(validateOutbound(config)).toBeNull();
    const saved = writeOutbound(config, readOutbound(legacy));
    expect(saved).toMatchObject({ ...legacy, outboundWebhookEnabled: false, outboundRoutingEnabled: true });
    expect(saved.outboundNotifyComplete).toBe(true);
    expect(readOutbound(saved).enabled).toBe(true);
    expect(readOutbound(saved).targets).toMatchObject(config.targets);
  });

  it("업체별 일일 또는 누적 한도를 요구하며 둘 다 입력할 수 있다", () => {
    const config = example();
    const a = config.targets[0];
    for (const invalid of [null, -1, 0, 7.1, 1000000001]) {
      a.dailyLimit = invalid;
      expect(validateOutbound(config)).toContain("한도");
    }
    a.dailyLimit = null;
    a.totalLimit = 12;
    expect(validateOutbound(config)).toBeNull();
    config.targets[1].name = " A ";
    expect(validateOutbound(config)).toContain("이름");
  });

  it("응답값과 JSON 필드를 설정하고 중복 키·잘못된 주소를 막는다", () => {
    const config = example();
    const b = config.targets[1];
    b.successMode = "JSON";
    expect(validateOutbound(config)).toContain("필드명");
    b.successField = "status";
    expect(validateOutbound(config)).toContain("판정 값");
    b.successValue = "ok";
    expect(validateOutbound(config)).toBeNull();
    b.successMode = "CONTAINS";
    expect(readOutbound(writeOutbound(config, readOutbound(legacy))).targets[1].successField).toBeUndefined();
    b.params = [config.single.params[0], config.single.params[0]];
    expect(validateOutbound(config)).toContain("중복");
    b.url = "https://user@example.com";
    expect(validateOutbound(config)).toContain("URL");
  });
});

describe("단일 전송 한도", () => {
  it("한도만 바꿀 때 기존 매핑을 유지하고 일·월 한도를 따로 해제한다", () => {
    const saved = readOutbound(legacy);
    const next = writeOutbound({ ...saved, dailyLimit: 7, monthlyLimit: 100 }, saved);
    expect(next).toEqual({ ...legacy, outboundWebhookDailyLimit: 7, outboundWebhookMonthlyLimit: 100 });
    const edited = readOutbound(next);
    const dailyOnly = readOutbound(writeOutbound({ ...edited, monthlyLimit: null }, edited));
    expect(dailyOnly.dailyLimit).toBe(7);
    expect(dailyOnly.monthlyLimit).toBeNull();
    expect(validateOutbound(dailyOnly)).toBeNull();
    expect(validateOutbound(saved)).toBeNull();
  });

  it.each([0, -1, 2.5, 1_000_000_001])("잘못된 한도 %s를 거부한다", n => {
    expect(validateOutbound({ ...readOutbound(legacy), dailyLimit: n })).toBeTruthy();
    expect(validateOutbound({ ...readOutbound(legacy), monthlyLimit: n })).toBeTruthy();
  });
});

describe("업체 전송 순서", () => {
  it("기존 교대 설정을 그대로 읽고 우선순위를 바꿔도 업체 ID와 한도를 보존한다", () => {
    const original = writeOutbound(example(), readOutbound(legacy));
    expect(original).not.toHaveProperty("outboundStrategy");
    const saved = readOutbound(original);
    expect(saved.strategy).toBe("ROUND_ROBIN");
    expect(writeOutbound(saved, saved)).toEqual(original);
    const targets = [...saved.targets].reverse();
    const ordered = readOutbound(writeOutbound({ ...saved, strategy: "FILL_FIRST", targets }, saved));
    expect(ordered.strategy).toBe("FILL_FIRST");
    expect(ordered.targets).toEqual(targets);
    const single = readOutbound(writeOutbound({ ...ordered, mode: "SINGLE" }, ordered));
    const restored = readOutbound(writeOutbound({ ...single, mode: "ROUND_ROBIN" }, single));
    expect(restored.strategy).toBe("FILL_FIRST");
    const alternating = readOutbound(writeOutbound({ ...restored, strategy: "ROUND_ROBIN" }, restored));
    expect(alternating.strategy).toBe("ROUND_ROBIN");
    expect(alternating.targets).toEqual(targets);
  });
});
