package com.leadpot.lead;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.support.TransactionTemplate;

import com.leadpot.form.Form;
import com.leadpot.form.FormRepository;
import com.leadpot.form.FormType;
import com.leadpot.integration.OutboundTarget;
import com.leadpot.integration.OutboundWebhookService.Result;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:routing_concurrency;DB_CLOSE_DELAY=-1;MODE=PostgreSQL")
class OutboundConcurrencyTest {
    @MockitoBean OutboundRoutingRunner runner; // 실제 폴링 없이 두 작업자가 직접 선점한다.
    @Autowired FormRepository forms;
    @Autowired LeadRepository leads;
    @Autowired OutboundRouter router;
    @Autowired TransactionTemplate transactions;

    @Test
    void concurrentClaimsReserveLastSlotOnceAndDuplicateFinishCountsOnce() throws Exception {
        var form = new Form(1L, "마지막 한 건", FormType.BASIC);
        form.setSettingsConfig(Map.of(
                "outboundMode", "ROUND_ROBIN", "outboundRoutingEnabled", true, "outboundNotifyComplete", false,
                "outboundTargets", List.of(Map.of("id", UUID.randomUUID().toString(), "name", "A",
                        "url", "https://example.invalid/A", "method", "POST", "params", List.of(), "dailyLimit", 1))));
        forms.save(form);
        Long first = queue(form);
        Long second = queue(form);

        var ready = new CyclicBarrier(2);
        OutboundRouter.Job winner;
        try (var workers = Executors.newFixedThreadPool(2)) {
            var a = workers.submit(() -> claimAfterBothLocked(first, ready));
            var b = workers.submit(() -> claimAfterBothLocked(second, ready));
            var jobs = Stream.of(a.get(10, TimeUnit.SECONDS), b.get(10, TimeUnit.SECONDS))
                    .filter(Objects::nonNull).toList();
            assertThat(jobs).hasSize(1);
            winner = jobs.getFirst();
        }

        Long sent = winner.lead().getId();
        Long held = sent.equals(first) ? second : first;
        assertThat(leads.findById(held).orElseThrow().getOutboundWebhookStatus()).isEqualTo("HELD");
        assertThat(router.history(form.getOwnerId(), held)).isEmpty();
        var busy = router.progress(form.getOwnerId(), form.getId()).targets().getFirst();
        assertThat(busy.state()).isEqualTo("BUSY");
        assertThat(busy.pending()).isOne();
        assertThat(busy.total()).isZero();

        var success = new Result(true, 200, "ok");
        router.finish(sent, winner.attemptId(), success);
        router.finish(sent, winner.attemptId(), success);

        var closed = router.progress(form.getOwnerId(), form.getId()).targets().getFirst();
        assertThat(closed.state()).isEqualTo("DAILY");
        assertThat(closed.pending()).isZero();
        assertThat(closed.today()).isOne();
        assertThat(closed.total()).isOne();
        assertThat(router.history(form.getOwnerId(), sent)).extracting(OutboundRouter.History::status)
                .containsExactly("SUCCESS");
    }

    private Long queue(Form form) {
        var lead = new Lead();
        lead.setFormId(form.getId());
        lead.setAnswers(List.of());
        lead.queueRoute(Instant.now(), OutboundTarget.routingHash(form), null);
        return leads.save(lead).getId();
    }

    private OutboundRouter.Job claimAfterBothLocked(Long id, CyclicBarrier ready) {
        return transactions.execute(tx -> {
            // 서로 다른 리드를 잠근 두 트랜잭션이 같은 폼의 남은 한도를 놓고 경쟁하게 한다.
            leads.lockForOutbound(id).orElseThrow();
            try {
                ready.await(5, TimeUnit.SECONDS);
            } catch (Exception ex) {
                throw new AssertionError(ex);
            }
            return router.claim(id);
        });
    }
}
