package com.leadpot.integration;

import java.net.URI;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.form.Form;
import com.leadpot.form.WebhookTokens;

import tools.jackson.databind.SerializationFeature;
import tools.jackson.databind.json.JsonMapper;

/** 외부 DB 순차 배분용 설정. URL·고정 파라미터에 인증 정보가 있을 수 있어 로그에 남기지 않는다. */
public record OutboundTarget(String id, String name, boolean enabled, String url, String method,
        List<Map<String, Object>> params, Integer dailyLimit, Integer totalLimit, boolean autoResume,
        String successMode, String successValue, String successField) {

    private static final JsonMapper JSON = JsonMapper.builder()
            .enable(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS).build();

    @Override
    public String toString() {
        return "OutboundTarget[id=" + id + "]";
    }

    public static boolean routing(Form form) {
        return form.getSettingsConfig() != null && "ROUND_ROBIN".equals(form.getSettingsConfig().get("outboundMode"));
    }

    public static boolean fillFirst(Form form) {
        return routing(form) && "FILL_FIRST".equals(form.getSettingsConfig().get("outboundStrategy"));
    }

    public static boolean active(Form form) {
        return routing(form) && Boolean.TRUE.equals(form.getSettingsConfig().get("outboundRoutingEnabled"));
    }

    public static boolean notifyComplete(Form form) {
        return form.getSettingsConfig() == null
                || !Boolean.FALSE.equals(form.getSettingsConfig().get("outboundNotifyComplete"));
    }

    public static void validate(Map<String, Object> settings) {
        if (settings != null) {
            limit(settings.get("outboundWebhookDailyLimit"));
            limit(settings.get("outboundWebhookMonthlyLimit"));
        }
        if (settings == null || settings.get("outboundMode") == null || "SINGLE".equals(settings.get("outboundMode"))) {
            return;
        }
        if (!"ROUND_ROBIN".equals(settings.get("outboundMode"))) {
            throw new InvalidSubmissionException("외부 DB 전송 방식을 확인해주세요.");
        }
        if (flag(settings, "outboundWebhookEnabled", false)) {
            throw new InvalidSubmissionException("단일 전송과 순차 분배는 동시에 켤 수 없습니다.");
        }
        parse(settings);
    }

    public static List<OutboundTarget> read(Form form) {
        return routing(form) ? parse(form.getSettingsConfig()) : List.of();
    }

    /** 예약 당시의 수신처·순서·전송 내용이 바뀌었는지 확인한다. JSONB 객체의 키 순서는 무시한다. */
    public static String routingHash(Form form) {
        var destinations = read(form).stream()
                .map(t -> List.of(t.id(), t.enabled(), t.url(), t.method(), t.params())).toList();
        // 기존 교대 전송 예약의 해시는 그대로 유지한다.
        String json = JSON.writeValueAsString(destinations);
        return WebhookTokens.hash(fillFirst(form) ? "FILL_FIRST:" + json : json);
    }

    private static List<OutboundTarget> parse(Map<String, Object> settings) {
        Object strategy = settings.get("outboundStrategy");
        if (strategy != null && !"ROUND_ROBIN".equals(strategy) && !"FILL_FIRST".equals(strategy)) {
            throw new InvalidSubmissionException("업체 전송 순서를 확인해주세요.");
        }
        boolean active = flag(settings, "outboundRoutingEnabled", false);
        flag(settings, "outboundNotifyComplete", true);
        Object raw = settings.get("outboundTargets");
        if (!active && raw == null) return List.of();
        if (!(raw instanceof List<?> entries) || (active && entries.isEmpty()) || entries.size() > 50) {
            throw new InvalidSubmissionException("외부 DB 전송처를 1~50개 등록해주세요.");
        }
        var targets = new ArrayList<OutboundTarget>();
        var ids = new HashSet<String>();
        var names = new HashSet<String>();
        for (var entry : entries) {
            if (!(entry instanceof Map<?, ?> m)) throw new InvalidSubmissionException("전송처 설정을 확인해주세요.");
            String id = text(m, "id");
            try {
                String canonical = UUID.fromString(id).toString();
                if (!canonical.equalsIgnoreCase(id) || !ids.add(canonical)) throw new IllegalArgumentException();
                id = canonical;
            } catch (IllegalArgumentException ex) {
                throw new InvalidSubmissionException("전송처 ID가 잘못되었거나 중복됩니다.");
            }
            String name = text(m, "name").strip();
            if (name.isBlank() || name.length() > 80 || !names.add(name)) {
                throw new InvalidSubmissionException("전송처 이름을 중복 없이 1~80자로 입력해주세요.");
            }
            String url = text(m, "url").strip();
            validateUrl(url);
            String method = text(m, "method");
            if (!method.equals("GET") && !method.equals("POST")) {
                throw new InvalidSubmissionException("전송처의 전송 방식을 GET 또는 POST로 선택해주세요.");
            }
            Integer daily = limit(m.get("dailyLimit"));
            Integer total = limit(m.get("totalLimit"));
            if (daily == null && total == null) {
                throw new InvalidSubmissionException("전송처마다 하루 한도 또는 전체 한도를 입력해주세요.");
            }
            String mode = m.get("successMode") == null ? "HTTP" : text(m, "successMode");
            String expected = text(m, "successValue");
            String field = text(m, "successField").strip();
            if (!Set.of("HTTP", "CONTAINS", "JSON").contains(mode)
                    || (!mode.equals("HTTP") && expected.isBlank()) || (mode.equals("JSON") && field.isBlank())) {
                throw new InvalidSubmissionException("전송처의 성공 판정 조건을 확인해주세요.");
            }
            targets.add(new OutboundTarget(id, name, flag(m, "enabled", true), url, method,
                    params(m.get("params")), daily, total, flag(m, "autoResume", true), mode, expected, field));
        }
        return List.copyOf(targets);
    }

    private static void validateUrl(String url) {
        try {
            URI uri = URI.create(url);
            if (("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()))
                    && uri.getHost() != null && uri.getRawUserInfo() == null && uri.getRawFragment() == null
                    && uri.getPort() != 0 && uri.getPort() <= 65535) return;
        } catch (IllegalArgumentException ignored) {
            // 주소·쿼리 문자열은 오류 응답에서 제외한다.
        }
        throw new InvalidSubmissionException("전송처에 올바른 HTTP 또는 HTTPS 주소를 입력해주세요.");
    }

    private static String text(Map<?, ?> m, String key) {
        if (m.get(key) == null) return "";
        if (m.get(key) instanceof String s) return s;
        throw new InvalidSubmissionException("전송처의 입력값 형식을 확인해주세요.");
    }

    private static boolean flag(Map<?, ?> m, String key, boolean fallback) {
        if (!m.containsKey(key)) return fallback;
        if (m.get(key) instanceof Boolean value) return value;
        throw new InvalidSubmissionException("전송처의 사용 여부를 확인해주세요.");
    }

    static Integer limit(Object value) {
        if (value == null) return null;
        if ((value instanceof Integer || value instanceof Long) && value instanceof Number n
                && n.longValue() >= 1 && n.longValue() <= 1_000_000_000) return n.intValue();
        throw new InvalidSubmissionException("전송 한도는 1~1,000,000,000 사이의 정수로 입력해주세요.");
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> params(Object raw) {
        if (raw == null) return List.of();
        if (!(raw instanceof List<?> list)) throw new InvalidSubmissionException("전송 파라미터를 확인해주세요.");
        var names = new HashSet<String>();
        for (Object entry : list) {
            if (!(entry instanceof Map<?, ?> m) || text(m, "name").isBlank() || !names.add(text(m, "name"))
                    || !Set.of("fixed", "builtin", "uniqueKey", "answer").contains(text(m, "source"))
                    || ("answer".equals(m.get("source")) && text(m, "varKey").isBlank())
                    || ("builtin".equals(m.get("source")) && text(m, "value").isBlank())) {
                throw new InvalidSubmissionException("전송 파라미터의 이름과 값 설정을 확인해주세요.");
            }
        }
        return List.copyOf((List<Map<String, Object>>) list);
    }
}
