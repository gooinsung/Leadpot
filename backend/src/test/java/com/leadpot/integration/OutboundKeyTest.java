package com.leadpot.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.Test;

import com.leadpot.auth.User;
import com.leadpot.auth.UserRepository;
import com.leadpot.form.Form;
import com.leadpot.form.FormType;
import com.leadpot.lead.Lead;
import com.sun.net.httpserver.HttpServer;

class OutboundKeyTest {
    private Lead lead() {
        Lead lead = mock(Lead.class);
        when(lead.getId()).thenReturn(42L);
        when(lead.getLandingPageId()).thenReturn(102L);
        when(lead.getCreatedAt()).thenReturn(Instant.parse("2026-12-15T15:01:02Z"));
        when(lead.getSubmitterIp()).thenReturn("192.168.28.108");
        when(lead.getReferer()).thenReturn("https://example.leadpot.kr/");
        return lead;
    }

    @Test
    void keyFormats() {
        Lead lead = lead();
        assertThat(OutboundWebhookService.uniqueKey(lead, "", "", "")).isEqualTo("20261216000102828108");
        assertThat(OutboundWebhookService.uniqueKey(lead, "short", "ip", "4")).isEqualTo("2612160001028108");
        assertThat(OutboundWebhookService.uniqueKey(lead, "date", "leadId", "")).isEqualTo("2026121642");
        when(lead.getSubmitterIp()).thenReturn("::1");
        assertThat(OutboundWebhookService.uniqueKey(lead, "none", "ip", "6")).isEqualTo("000001");
    }

    @Test
    void retryPreservesKeyAndSendsCanonicalUrlSeparately() throws Exception {
        UserRepository users = mock(UserRepository.class);
        User owner = mock(User.class);
        when(owner.getSubdomain()).thenReturn("example");
        when(users.findById(1L)).thenReturn(Optional.of(owner));
        var service = new OutboundWebhookService(null, users, null);
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var bodies = new java.util.concurrent.CopyOnWriteArrayList<String>();
        server.createContext("/", ex -> {
            bodies.add(URLDecoder.decode(new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8), StandardCharsets.UTF_8));
            ex.sendResponseHeaders(200, -1);
            ex.close();
        });
        server.start();
        try {
            Lead lead = lead();
            Form form = new Form(1L, "test", FormType.BASIC);
            form.setSettingsConfig(Map.of("outboundWebhookEnabled", true, "outboundWebhookMethod", "POST",
                    "outboundWebhookUrl", "http://127.0.0.1:" + server.getAddress().getPort(),
                    "outboundWebhookParams", List.of(
                            Map.of("name", "unique_key", "source", "uniqueKey", "ipDigits", 6),
                            Map.of("name", "refer_url", "source", "builtin", "value", "landingUrl"),
                            Map.of("name", "old", "source", "builtin", "value", "referer"))));
            assertThat(service.retry(form, lead).success()).isTrue();
            assertThat(service.retry(form, lead).success()).isTrue();
            String expected = "unique_key=20261216000102828108&refer_url=https://example.leadpot.kr/102&old=https://example.leadpot.kr/";
            assertThat(bodies).containsExactly(expected, expected);
            when(lead.getSubmitterIp()).thenReturn(null);
            assertThat(service.retry(form, lead).success()).isFalse();
            assertThat(bodies).hasSize(2);
        } finally {
            server.stop(0);
            service.shutdown();
        }
    }
}
