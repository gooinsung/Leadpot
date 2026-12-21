package com.leadpot.lead;

import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.form.Form;
import com.leadpot.form.FormRepository;
import com.leadpot.integration.OutboundWebhookService;

import jakarta.annotation.PreDestroy;

/** 단건 예약 전송. 외부 요청 전에 선점 상태를 커밋하고, 결과 불명 건은 자동으로 재발송하지 않는다. */
@Service
public class OutboundScheduleRunner {
    private static final Logger log = LoggerFactory.getLogger(OutboundScheduleRunner.class);
    private static final Duration STALE = Duration.ofMinutes(5);
    private static final String PENDING = OutboundWebhookService.STATUS_PENDING;
    private static final java.time.format.DateTimeFormatter KST = java.time.format.DateTimeFormatter
            .ofPattern("yyyy-MM-dd HH:mm:ss.SSS").withZone(java.time.ZoneId.of("Asia/Seoul"));
    private final LeadNoteRepository notes;
    private final LeadRepository leads;
    private final FormRepository forms;
    private final OutboundWebhookService webhook;
    private final TransactionTemplate tx;
    private final Semaphore slots = new Semaphore(4);
    private final java.util.concurrent.ExecutorService worker = Executors.newFixedThreadPool(4);

    public OutboundScheduleRunner(LeadRepository leads, FormRepository forms, OutboundWebhookService webhook,
            TransactionTemplate tx, LeadNoteRepository notes) {
        this.notes = notes;
        this.leads = leads;
        this.forms = forms;
        this.webhook = webhook;
        this.tx = tx;
    }

    @PreDestroy
    void shutdown() { worker.shutdown(); }

    @Scheduled(fixedDelay = 2000)
    public void poll() {
        if (slots.availablePermits() == 0) return;
        Instant now = Instant.now();
        for (Long id : leads.dueOutbound(now, now.minus(STALE), PageRequest.of(0, 20))) {
            if (worker.isShutdown() || !slots.tryAcquire()) break;
            worker.execute(() -> {
                try {
                    runOne(id);
                } catch (RuntimeException e) {
                    log.error("예약 전송 처리 오류 lead={}", id, e);
                } finally {
                    slots.release();
                }
            });
        }
    }

    private record Job(Form form, Lead lead) {}

    private Job claim(Long id) {
        Lead l = leads.lockForOutbound(id).orElse(null);
        Instant now = Instant.now();
        if (l == null || l.routeAt() != null || l.getOutboundTargetId() != null || l.getDeletedAt() != null || l.getOutboundScheduledAt() == null
                || l.getOutboundScheduledAt().isAfter(now)) return null;
        if (PENDING.equals(l.getOutboundWebhookStatus())) {
            if (l.getOutboundWebhookSentAt().isBefore(now.minus(STALE))) {
                finish(l, new OutboundWebhookService.Result(false, null, "예약 전송 결과 미확인. 수신처 확인 후 재시도해주세요."));
            }
            return null;
        }
        if (l.getOutboundWindowEnd() != null && !now.isBefore(l.getOutboundWindowEnd())) {
            finish(l, new OutboundWebhookService.Result(false, null, "예약 종료 시각이 지나 전송하지 않았습니다."));
            return null;
        }
        Form form = forms.findById(l.getFormId()).orElse(null);
        try {
            if (form == null || !webhook.targetHash(form).equals(l.getOutboundTargetHash())) {
                throw new InvalidSubmissionException("예약 이후 전달 주소가 변경되어 전송하지 않았습니다.");
            }
        } catch (InvalidSubmissionException e) {
            finish(l, new OutboundWebhookService.Result(false, null, e.getMessage()));
            return null;
        }
        l.setOutboundWebhookResult(PENDING, null, null, now);
        return new Job(form, l);
    }

    void runOne(Long id) {
        Job job = tx.execute(status -> claim(id));
        if (job == null) return;
        var end = job.lead().getOutboundWindowEnd();
        var result = end != null && !Instant.now().isBefore(end)
                ? new OutboundWebhookService.Result(false, null, "예약 종료 시각이 지나 전송하지 않았습니다.")
                : webhook.retry(job.form(), job.lead());
        tx.executeWithoutResult(status -> leads.lockForOutbound(id).ifPresent(l -> {
            if (PENDING.equals(l.getOutboundWebhookStatus()) && l.getOutboundScheduledAt() != null) {
                if (result.success()) {
                    applySuccess(l, job.form().getOwnerId(), notes);
                }
                finish(l, result);
            }
        }));
    }

    static void applySuccess(Lead l, Long ownerId, LeadNoteRepository notes) {
        notes.save(new LeadNote(l.getId(), ownerId, LeadNote.KIND_SYSTEM,
                "예약 전송 성공 · 원래 접수 시간 " + KST.format(l.getCreatedAt())
                + " → 변경 후 " + KST.format(l.getOutboundScheduledAt()) + " (한국 시간)"));
        l.applyScheduledTime();
    }

    private static void finish(Lead l, OutboundWebhookService.Result result) {
        l.scheduleOutbound(null, null);
        l.setOutboundWebhookResult(result.success() ? "SUCCESS" : "FAILED", result.code(), result.body(), Instant.now());
    }
}
