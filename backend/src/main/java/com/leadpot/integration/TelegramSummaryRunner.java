package com.leadpot.integration;

import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import com.leadpot.form.Form;
import com.leadpot.form.FormRepository;
import com.leadpot.lead.LeadRepository;

import jakarta.annotation.PreDestroy;

/** 폼 소유자의 계정 텔레그램으로만 접수 건수를 전송한다. 실시간 알림 설정과 독립적이다. */
@Service
public class TelegramSummaryRunner {
    private static final Logger log = LoggerFactory.getLogger(TelegramSummaryRunner.class);
    private static final DateTimeFormatter KST = DateTimeFormatter.ofPattern("MM/dd HH:mm:ss")
            .withZone(ZoneId.of("Asia/Seoul"));
    private final FormRepository forms;
    private final LeadRepository leads;
    private final IntegrationSettingsRepository settings;
    private final NotificationService notifications;
    private final NotificationLogWriter logs;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean busy = new AtomicBoolean();

    public TelegramSummaryRunner(FormRepository forms, LeadRepository leads, IntegrationSettingsRepository settings,
            NotificationService notifications, NotificationLogWriter logs) {
        this.forms = forms;
        this.leads = leads;
        this.settings = settings;
        this.notifications = notifications;
        this.logs = logs;
    }

    @PreDestroy
    void shutdown() { worker.shutdown(); }

    @Scheduled(fixedDelay = 20000, initialDelay = 10000)
    public void poll() {
        if (!busy.compareAndSet(false, true)) return;
        worker.execute(() -> {
            try {
                runDue(Instant.now());
            } catch (RuntimeException ex) {
                log.error("텔레그램 통계 대상 조회 실패", ex);
            } finally {
                busy.set(false);
            }
        });
    }

    void runDue(Instant now) {
        for (Form form : forms.dueSummaries(now, PageRequest.of(0, 50))) {
            try {
                send(form, now);
            } catch (RuntimeException ex) {
                log.error("텔레그램 통계 처리 실패 form={}", form.getId(), ex);
            }
        }
    }

    void send(Form form, Instant now) {
        int hours = Form.summaryHours(form.getSettingsConfig());
        Instant due = form.getTelegramSummaryAt();
        if (hours == 0 || due == null || due.isAfter(now)) return;
        Duration period = Duration.ofHours(hours);
        // 재시작으로 여러 구간이 지났다면 완료된 구간만 한 번에 합치고 원래 주기는 유지한다.
        Instant from = due.minus(period);
        Instant to = due.plus(period.multipliedBy(Duration.between(due, now).dividedBy(period)));
        var account = settings.findById(form.getOwnerId()).orElse(null);
        boolean ready = NotificationService.telegramReady(account);
        long count = ready ? leads.countByFormIdAndDeletedAtIsNullAndCreatedAtGreaterThanEqualAndCreatedAtLessThan(
                form.getId(), from, to) : 0;
        if (forms.advanceSummary(form.getId(), due, to.plus(period)) != 1 || !ready) return;

        String message = "📊 리드팟 접수 통계 · " + form.getName() + "\n"
                + KST.format(from) + " ~ " + KST.format(to) + " (한국 시간)\n"
                + "지난 " + Duration.between(from, to).toHours() + "시간 동안 리드 " + count + "건이 등록됐어요.";
        String error = notifications.sendTelegram(account.getTelegramBotToken(), account.getTelegramChatId(), message);
        logs.record(null, form.getId(), form.getOwnerId(), "TELEGRAM_SUMMARY",
                error == null ? null : "텔레그램 통계 알림 전송 실패");
    }
}
