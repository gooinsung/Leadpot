package com.leadpot.integration;

import static org.assertj.core.api.Assertions.*;

import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.form.Form;
import com.leadpot.form.FormType;
import com.leadpot.lead.Lead;
import com.sun.net.httpserver.HttpServer;

class OutboundTargetDeliveryTest {
    private final OutboundWebhookService service = new OutboundWebhookService(null, null, null);
    private final Form form = new Form(1L, "통합", FormType.BASIC);
    private final Lead lead = new Lead();
    private final List<String> requests = new CopyOnWriteArrayList<>();
    private HttpServer server;
    private String url;

    @BeforeEach
    void init() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            String params = exchange.getRequestMethod().equals("GET")
                    ? exchange.getRequestURI().getRawQuery()
                    : new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            requests.add(exchange.getRequestMethod() + " " + URLDecoder.decode(params, StandardCharsets.UTF_8));
            int code = Integer.parseInt(exchange.getRequestURI().getPath().substring(1));
            byte[] body = (code == 201 ? "{wrong" : "{\"status\":true,\"id\":2,\"detail\":\"private\"}")
                    .getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(code, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        url = "http://127.0.0.1:" + server.getAddress().getPort();
        form.setSettingsConfig(Map.of("outboundRoutingEnabled", true, "outboundMode", "ROUND_ROBIN",
                "outboundWebhookUrl", url + "/200?original=true"));
        lead.setAnswers(List.of(Map.of("varKey", "f1", "value", "청소: Y / 이동: N", "groupAnswers", List.of("Y", "N"))));
    }

    @AfterEach
    void finish() {
        server.stop(0);
        service.shutdown();
    }

    private OutboundTarget target(int code, String method, String mode, String field, String value) {
        return new OutboundTarget(UUID.randomUUID().toString(), "업체", true, url + "/" + code + "?x=1", method,
                List.of(Map.of("name", "clean", "source", "answer", "varKey", "f1", "part", "row:0"),
                        Map.of("name", "form", "source", "builtin", "value", "formName")),
                2, null, true, mode, value, field);
    }

    @Test
    void perTargetConditionsAndMappings() {
        assertThat(service.sendTarget(form, lead, target(200, "GET", "HTTP", "", "")).success()).isTrue();
        assertThat(service.sendTarget(form, lead, target(200, "POST", "CONTAINS", "", "private")).success()).isTrue();
        assertThat(requests).containsExactly("GET x=1&clean=Y&form=통합", "POST clean=Y&form=통합");
        for (var rule : List.of(Map.entry("id", "2"), Map.entry("status", "true"))) {
            assertThat(service.sendTarget(form, lead, target(200, "GET", "JSON", rule.getKey(), rule.getValue())).success()).isTrue();
        }
        var mismatch = service.sendTarget(form, lead, target(200, "GET", "JSON", "id", "02"));
        assertThat(mismatch.success()).isFalse();
        assertThat(mismatch.code()).isEqualTo(200);
        assertThat(mismatch.body()).doesNotContain("private");
    }

    @Test
    void separatesRejectedUnknownAndPreparationErrors() {
        var rejected = service.sendTarget(form, lead, target(400, "GET", "CONTAINS", "", "private"));
        assertThat(rejected.success()).isFalse();
        assertThat(rejected.code()).isEqualTo(400);
        assertThat(rejected.body()).doesNotContain("private");
        for (int status : List.of(500, 408, 201)) {
            var uncertain = service.sendTarget(form, lead, target(status, "GET", "JSON", "status", "true"));
            assertThat(uncertain.success()).isFalse();
            assertThat(uncertain.code()).isNull();
        }
        var invalid = new OutboundTarget(UUID.randomUUID().toString(), "업체", true, "invalid !private", "GET",
                List.of(), 1, null, true, "HTTP", "", "");
        var failed = service.sendTarget(form, lead, invalid);
        assertThat(failed.code()).isZero();
        assertThat(failed.body()).doesNotContain("private");
        assertThat(requests).hasSize(4);
    }

    @Test
    void singleModeDispatcherNeverSendsRoutedForm() {
        service.dispatchOnLead(form, lead);
        assertThatThrownBy(() -> service.retry(form, lead)).isInstanceOf(InvalidSubmissionException.class);
        assertThatThrownBy(() -> service.dispatchBulk(form, List.of(lead))).isInstanceOf(InvalidSubmissionException.class);
        assertThat(requests).isEmpty();
    }
}
