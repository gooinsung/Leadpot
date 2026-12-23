package com.leadpot.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.net.InetSocketAddress;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.form.Form;
import com.leadpot.form.FormRepository;
import com.leadpot.form.FormType;
import com.leadpot.lead.Lead;
import com.sun.net.httpserver.HttpServer;

@SpringBootTest
class SingleOutboundQuotaTest {
    @Autowired FormRepository forms;
    @Autowired OutboundWebhookService webhook;
    @Autowired SingleOutboundQuota quota;

    private Form create(String url) {
        var form = new Form(1L, "단일 한도", FormType.BASIC);
        form.setSettingsConfig(Map.of("outboundWebhookEnabled", true, "outboundWebhookUrl", url,
                "outboundWebhookDailyLimit", 1, "outboundWebhookMonthlyLimit", 2));
        return forms.save(form);
    }

    @Test
    void rejectsInvalidLimits() {
        for (String key : List.of("outboundWebhookDailyLimit", "outboundWebhookMonthlyLimit")) {
            for (Object n : List.of(-1, 0, 1.5, "10", 1000000001)) {
                assertThatThrownBy(() -> OutboundTarget.validate(Map.of(key, n)))
                        .isInstanceOf(InvalidSubmissionException.class);
            }
        }
    }

    @Test
    void independentCalendarWindowsAndLateFailures() {
        var day = LocalDate.of(2026, 12, 30);
        var balance = new SingleOutboundBalance(1L, day);
        assertThat(balance.reserve(day, 1, 2)).isNull();
        assertThat(balance.reserve(day, 1, 2)).contains("일일");
        assertThat(balance.reserve(day.plusDays(1), 1, 2)).isNull();
        assertThat(balance.reserve(day.plusDays(1), null, 2)).contains("월간");
        balance.release(day);
        assertThat(balance.reserve(day.plusDays(1), 1, 2)).contains("일일");
        assertThat(balance.reserve(day.plusDays(1), null, 2)).isNull();
        assertThat(balance.reserve(day.plusDays(2), 1, 2)).isNull();
        balance.release(day.plusDays(1));
        assertThat(balance.reserve(day.plusDays(2), null, 1)).contains("월간");
    }

    @Test
    void onlyOneClaimWinsLastSlot() throws Exception {
        String url = "https://example.invalid/";
        var form = create(url);
        var ready = new CyclicBarrier(2);
        try (var workers = Executors.newFixedThreadPool(2)) {
            java.util.concurrent.Callable<Boolean> race = () -> {
                ready.await(10, TimeUnit.SECONDS);
                return quota.reserve(form.getId(), url).blocked() == null;
            };
            var a = workers.submit(race);
            var b = workers.submit(race);
            assertThat(List.of(a.get(), b.get())).containsExactlyInAnyOrder(true, false);
        }
    }

    @Test
    void failedHttpReleasesSlotAndExcessNeverReachesReceiver() throws Exception {
        var calls = new AtomicInteger();
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", ex -> {
            ex.sendResponseHeaders(calls.incrementAndGet() == 1 ? 500 : 200, -1);
            ex.close();
        });
        server.start();
        try {
            var form = create("http://127.0.0.1:" + server.getAddress().getPort());
            var lead = new Lead();
            lead.setFormId(form.getId());
            lead.setAnswers(List.of());
            assertThat(webhook.retry(form, lead).code()).isEqualTo(500);
            assertThat(webhook.retry(form, lead).success()).isTrue();
            assertThat(webhook.retry(form, lead).blocked()).isTrue();
            assertThat(calls.get()).isEqualTo(2);
        } finally {
            server.stop(0);
        }
    }
}
