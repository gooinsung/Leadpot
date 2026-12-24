import type { OutboundTarget, OutboundWebhookParam } from "../api/client";
import { outboundEnabledForMode } from "./outboundRouting";

export type OutboundEndpoint = Pick<OutboundTarget, "url" | "method" | "params">;
export interface OutboundSettings {
  original: Record<string, unknown>;
  enabled: boolean;
  mode: "SINGLE" | "ROUND_ROBIN";
  strategy: "ROUND_ROBIN" | "FILL_FIRST";
  single: OutboundEndpoint;
  dailyLimit: number | null;
  monthlyLimit: number | null;
  targets: OutboundTarget[];
  notifyComplete: boolean;
}

export function readOutbound(settings?: Record<string, unknown> | null): OutboundSettings {
  return {
    original: Object.fromEntries(Object.entries(settings ?? {}).filter(([key]) => key.startsWith("outbound"))),
    enabled: outboundEnabledForMode(settings),
    mode: settings?.outboundMode === "ROUND_ROBIN" ? "ROUND_ROBIN" : "SINGLE",
    strategy: settings?.outboundStrategy === "FILL_FIRST" ? "FILL_FIRST" : "ROUND_ROBIN",
    dailyLimit: (settings?.outboundWebhookDailyLimit as number | undefined) ?? null,
    monthlyLimit: (settings?.outboundWebhookMonthlyLimit as number | undefined) ?? null,
    single: {
      url: (settings?.outboundWebhookUrl as string) || "",
      method: settings?.outboundWebhookMethod === "POST" ? "POST" : "GET",
      params: (settings?.outboundWebhookParams as OutboundWebhookParam[]) || [],
    },
    targets: (Array.isArray(settings?.outboundTargets) ? settings.outboundTargets as OutboundTarget[] : []).map(t => ({
      ...t, params: t.params || [], autoResume: t.autoResume !== false, enabled: t.enabled !== false,
      successMode: t.successMode || "HTTP",
    })),
    notifyComplete: settings?.outboundNotifyComplete !== false,
  };
}

/** 이전 단일 설정에 교대용 키를 덧붙이지 않는다. 모드 전환 시에도 저장된 반대편 설정을 보존한다. */
export function writeOutbound(config: OutboundSettings, saved: OutboundSettings): Record<string, unknown> {
  const { enabled, single, mode, targets, notifyComplete } = config;
  const { original } = saved;
  if (mode === "SINGLE") {
    if (config === saved) return original;
    return {
      ...original,
      outboundWebhookEnabled: enabled,
      ...(config.dailyLimit === saved.dailyLimit ? {} : { outboundWebhookDailyLimit: config.dailyLimit }),
      ...(config.monthlyLimit === saved.monthlyLimit ? {} : { outboundWebhookMonthlyLimit: config.monthlyLimit }),
      ...(saved.mode === "ROUND_ROBIN" ? { outboundMode: mode, outboundRoutingEnabled: false } : {}),
      ...(single === saved.single ? {} : {
        outboundWebhookUrl: single.url.trim(),
        outboundWebhookMethod: single.method,
        outboundWebhookParams: single.params.filter(p => p.name.trim()),
      }),
    };
  }
  // 교대 모드를 모르는 구버전 서버가 이전 단일 URL로 발송하지 않도록 두 스위치를 분리한다.
  const result = { ...original, outboundWebhookEnabled: false, outboundRoutingEnabled: enabled };
  if (!enabled && saved.mode === "SINGLE") return { ...original, outboundWebhookEnabled: false };
  if (!enabled || config === saved) return result;
  return {
    ...result,
    outboundMode: mode,
    ...(config.strategy === saved.strategy ? {} : { outboundStrategy: config.strategy }),
    outboundTargets: targets.map(t => ({
      ...t, name: t.name.trim(), url: t.url.trim(),
      params: t.params.filter(p => p.name.trim()).map(p => ({ ...p, name: p.name.trim() })),
      successField: t.successMode === "JSON" ? t.successField?.trim() : undefined,
      successValue: t.successMode === "HTTP" ? undefined : t.successValue,
    })),
    outboundNotifyComplete: notifyComplete,
  };
}

export const MAX_TARGETS = 50;
export const MAX_LIMIT = 1_000_000_000;

/** ID는 전송 이력과 한도의 기준이므로 이름·주소 수정 시 유지하고 새 업체에만 발급한다. */
export function newTarget(existing: OutboundTarget[], seed?: OutboundEndpoint): OutboundTarget {
  const names = new Set(existing.map(t => t.name.trim()));
  let i = 0;
  const nextName = () => i < 26 ? String.fromCharCode(65 + i) : `업체 ${i + 1}`;
  while (names.has(nextName())) i++;
  return {
    id: crypto.randomUUID(), name: nextName(), enabled: true,
    url: seed?.url || "", method: seed?.method || "GET", params: seed?.params.map(p => ({ ...p })) || [],
    dailyLimit: null, totalLimit: null, autoResume: true, successMode: "HTTP",
  };
}

export function validateOutbound(config: OutboundSettings): string | null {
  if (config.mode === "SINGLE") {
    return [config.dailyLimit, config.monthlyLimit].some(n => n != null && (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT))
      ? "일일·월간 한도는 1~10억 사이 정수로 입력하거나 비워두세요." : null;
  }
  if (!config.enabled) return null;
  if (!config.targets.length) return "전송할 업체를 추가해주세요.";
  const names = new Set<string>();
  for (const [i, t] of config.targets.entries()) {
    const name = t.name.trim();
    if (!name || names.has(name)) return `${i + 1}번째 업체에 다른 업체와 구분되는 이름을 입력해주세요.`;
    names.add(name);
    try {
      const url = new URL(t.url.trim());
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) throw new Error();
    } catch {
      return `${name} 업체의 전달 URL을 확인해주세요. 사용자 정보와 #을 제외한 HTTP 또는 HTTPS 주소를 입력하세요.`;
    }
    const limits = [t.dailyLimit, t.totalLimit].filter(n => n != null);
    if (!limits.length || limits.some(n => !Number.isInteger(n) || n < 1 || n > MAX_LIMIT)) {
      return `${name} 업체의 일일 한도 또는 누적 한도를 1~10억 사이 정수로 입력해주세요.`;
    }
    if (t.successMode === "JSON" && !t.successField?.trim()) return `${name} 업체의 JSON 필드명을 입력해주세요.`;
    if (t.successMode !== "HTTP" && !t.successValue?.trim()) return `${name} 업체의 성공 판정 값을 입력해주세요.`;
    const keys = t.params.map(p => p.name.trim());
    if (keys.includes("") || new Set(keys).size !== keys.length) return `${name} 업체의 파라미터명을 빠짐없이 중복 없이 입력해주세요.`;
    if (t.params.some(p => (p.source === "answer" && !p.varKey) || (p.source === "builtin" && !p.value))) {
      return `${name} 업체의 전달 파라미터에서 답변 항목이나 시스템 값을 선택해주세요.`;
    }
  }
  return null;
}
