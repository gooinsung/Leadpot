package com.leadpot.integration;

import static org.assertj.core.api.Assertions.*;

import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.Test;

import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.form.Form;
import com.leadpot.form.FormType;

class OutboundTargetTest {
    private static Map<String, Object> target(String name) {
        return new HashMap<>(Map.of("id", UUID.randomUUID().toString(), "name", name,
                "url", "https://example.test/receive?key=private", "method", "GET", "dailyLimit", 7));
    }

    private static Map<String, Object> settings(List<?> targets) {
        return Map.of("outboundMode", "ROUND_ROBIN", "outboundRoutingEnabled", true, "outboundTargets", targets);
    }

    private static Form form(Map<String, Object> settings) {
        Form form = new Form(1L, "접수", FormType.BASIC);
        form.setSettingsConfig(settings);
        return form;
    }

    @Test
    void preservesSingleModeAndValidatesRoutingDefaults() {
        var legacy = form(Map.of("outboundWebhookEnabled", true, "outboundWebhookUrl", "https://example.test/"));
        assertThat(OutboundTarget.active(legacy)).isFalse();
        assertThat(OutboundTarget.read(legacy)).isEmpty();
        var first = target("A");
        first.put("enabled", false);
        first.put("totalLimit", 100);
        var second = target("B");
        second.put("enabled", false);
        second.put("dailyLimit", null);
        second.put("totalLimit", 1_000_000_000);
        var active = form(settings(List.of(first, second)));
        assertThat(OutboundTarget.active(active)).isTrue();
        assertThat(OutboundTarget.notifyComplete(active)).isTrue();
        assertThat(OutboundTarget.read(active)).hasSize(2).allSatisfy(t -> {
            assertThat(t.enabled()).isFalse();
            assertThat(t.autoResume()).isTrue();
            assertThat(t.successMode()).isEqualTo("HTTP");
            assertThat(t.toString()).doesNotContain("private");
        });
        var paused = form(Map.of("outboundMode", "ROUND_ROBIN", "outboundRoutingEnabled", false,
                "outboundNotifyComplete", false));
        assertThat(OutboundTarget.routing(paused)).isTrue();
        assertThat(OutboundTarget.active(paused)).isFalse();
        assertThat(OutboundTarget.notifyComplete(paused)).isFalse();
    }

    @Test
    void rejectsInvalidTargetsWithoutEchoingUrl() {
        var a = target("A");
        for (List<?> invalid : List.of(List.of(), List.of(a, a), List.of(a, target(" A ")))) {
            assertThatThrownBy(() -> OutboundTarget.validate(settings(invalid))).isInstanceOf(InvalidSubmissionException.class);
        }
        for (Map<String, ?> override : List.of(Map.of("url", "file:///private"), Map.of("url", "https://private@test.invalid/"),
                Map.of("url", "http://example.test/#private"), Map.of("id", "not-uuid"), Map.of("method", "PATCH"),
                Map.of("dailyLimit", 0), Map.of("dailyLimit", -1), Map.of("dailyLimit", 1.5),
                Map.of("dailyLimit", 1_000_000_001), Map.of("successMode", "JSON", "successValue", "true"),
                Map.of("successMode", "CONTAINS"), Map.of("params", List.of(Map.of("name", "n", "source", "answer"))))) {
            var invalid = target("A");
            invalid.putAll(override);
            assertThatThrownBy(() -> OutboundTarget.validate(settings(List.of(invalid))))
                    .isInstanceOf(InvalidSubmissionException.class).hasMessageNotContaining("private");
        }
    }

    @Test
    void hashIgnoresJsonKeyOrderButDetectsDeliveryChanges() {
        var target = target("A");
        var param = new LinkedHashMap<String, Object>();
        param.put("name", "token");
        param.put("source", "fixed");
        param.put("value", "test");
        target.put("params", List.of(param));
        String hash = OutboundTarget.routingHash(form(settings(List.of(target))));
        target.put("params", List.of(param.reversed()));
        target.put("dailyLimit", 10);
        assertThat(OutboundTarget.routingHash(form(settings(List.of(target))))).isEqualTo(hash);
        param.put("value", "new");
        assertThat(OutboundTarget.routingHash(form(settings(List.of(target))))).isNotEqualTo(hash);
    }
}
