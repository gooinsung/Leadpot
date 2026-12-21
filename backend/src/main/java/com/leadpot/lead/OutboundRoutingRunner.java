package com.leadpot.lead;

import java.time.Instant;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import com.leadpot.integration.OutboundWebhookService;
import com.leadpot.integration.OutboundWebhookService.Result;
import jakarta.annotation.PreDestroy;

/** 기존 단일 발송과 별도 스레드. 같은 폼 안에서는 접수 순서대로, 여러 폼은 병렬로 보낸다. */
@Service
class OutboundRoutingRunner {
    private static final Logger log = LoggerFactory.getLogger(OutboundRoutingRunner.class);
    private final LeadRepository leads;
    private final OutboundAttemptRepository attempts;
    private final OutboundRouter router;
    private final OutboundWebhookService webhook;
    private final Set<Long> busy = ConcurrentHashMap.newKeySet();
    private final java.util.concurrent.ExecutorService pool = Executors.newFixedThreadPool(4);

    OutboundRoutingRunner(LeadRepository leads, OutboundAttemptRepository attempts, OutboundRouter router,
            OutboundWebhookService webhook) {
        this.leads = leads;
        this.attempts = attempts;
        this.router = router;
        this.webhook = webhook;
    }

    @PreDestroy
    void shutdown() { pool.shutdown(); }

    @Scheduled(fixedDelay = 1000)
    public void poll() {
        for (Long formId : leads.queuedForms(Instant.now(), PageRequest.of(0, 64))) {
            if (pool.isShutdown() || !busy.add(formId)) continue;
            pool.execute(() -> {
                try {
                    var ids = leads.queuedForForm(formId, Instant.now(), PageRequest.of(0, 50));
                    for (var id : ids) {
                        if (pool.isShutdown()) break;
                        try {
                            runOne(id);
                        } catch (RuntimeException ex) {
                            log.error("순차 분배 처리 오류 lead={}", id, ex);
                        }
                    }
                } finally {
                    busy.remove(formId);
                }
            });
        }
    }

    @Scheduled(fixedDelay = 60000)
    public void recover() {
        for (var a : attempts.findTop50ByStatusAndStartedAtBeforeOrderByStartedAt("PENDING", Instant.now().minusSeconds(300))) {
            router.finish(a.leadId, a.id, new Result(false, null, "전송 중단으로 수신 여부를 확인해주세요."));
        }
    }

    void runOne(Long id) {
        var job = router.claim(id);
        if (job == null) return;
        var end = job.lead().getOutboundWindowEnd();
        Instant now = Instant.now();
        Result result = (end != null && !now.isBefore(end)) || !OutboundRouter.date(now).equals(job.day())
                ? new Result(false, 0, "전송 기한이 지났습니다.")
                : webhook.sendTarget(job.form(), job.lead(), job.target());
        router.finish(id, job.attemptId(), result);
    }
}
