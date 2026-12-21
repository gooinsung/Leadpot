package com.leadpot.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.support.TransactionTemplate;

import com.leadpot.form.Form;
import com.leadpot.form.FormRepository;
import com.leadpot.form.FormType;
import com.leadpot.lead.OutboundProgress;
import com.leadpot.lead.OutboundProgress.Stats;

@SpringBootTest
class OutboundCompletionNotifierTest {
    @Autowired OutboundCompletionAlertRepository alerts;
    @Autowired FormRepository forms;
    @Autowired TransactionTemplate tx;

    private final IntegrationSettingsRepository accounts = mock(IntegrationSettingsRepository.class);
    private final NotificationLogWriter logs = mock(NotificationLogWriter.class);
    private final LinkedBlockingQueue<String> messages = new LinkedBlockingQueue<>();
    // 커밋 이후 비동기 작업은 그대로 사용하고 외부 호출만 대체한다.
    private final NotificationService sender = new NotificationService(accounts, null, null, logs, null, null, null, "") {
        @Override
        public String sendTelegram(String token, String chatId, String message) {
            messages.add(chatId + " " + message);
            return null;
        }
    };
    private final Form form = new Form(42L, "상담", FormType.BASIC);
    private final OutboundTarget a = new OutboundTarget("a", "업체A", true, "https://example.org", "GET",
            List.of(), 7, null, true, "HTTP", "", "");
    private final OutboundTarget b = new OutboundTarget("b", "업체B", true, "https://example.org", "GET",
            List.of(), 3, 9, false, "HTTP", "", "");
    private OutboundCompletionNotifier notifier;

    @BeforeEach
    void setup() {
        form.setSettingsConfig(Map.of("notifyEnabled", false, "outboundNotifyComplete", true));
        forms.saveAndFlush(form);
        IntegrationSettings owner = new IntegrationSettings(form.getOwnerId());
        owner.setTelegramEnabled(true);
        owner.setTelegramBotToken("fake");
        owner.setTelegramChatId("owner");
        when(accounts.findById(42L)).thenReturn(Optional.of(owner));
        notifier = new OutboundCompletionNotifier(alerts, accounts, sender, logs);
    }

    @AfterEach
    void close() {
        sender.shutdown();
        forms.deleteById(form.getId());
    }

    private OutboundProgress progress(String day, long countA, long countB, long totalB) {
        return new OutboundProgress(day, null, List.of(
                new Stats("a", "업체A", countA, countA, 0, 7, null, countA == 7 ? "DAILY" : "ACTIVE"),
                new Stats("b", "업체B", countB, totalB, 0, 3, 9, countB == 3 ? "DAILY" : "ACTIVE")));
    }

    @Test
    void sendsOnlyAfterCommitAndCombinesLastTargetWithOverallNotice() throws Exception {
        var partial = progress("2026-12-20", 3, 3, 3);
        tx.executeWithoutResult(status -> {
            notifier.completed(form, b, partial, false);
            status.setRollbackOnly();
        });
        tx.executeWithoutResult(status -> {
            notifier.completed(form, b, partial, false);
            notifier.completed(form, b, partial, false);
            assertThat(messages).isEmpty();
        });
        assertThat(messages.poll(3, TimeUnit.SECONDS)).contains("owner ✅ 업체B 수집 완료", "3/3건", "수동")
                .doesNotContain("전체 DB 수집 완료");
        var full = progress("2026-12-20", 7, 3, 3);
        tx.executeWithoutResult(status -> notifier.completed(form, a, full, true));
        tx.executeWithoutResult(status -> notifier.completed(form, a, full, true));
        assertThat(messages.poll(3, TimeUnit.SECONDS)).contains("업체A 수집 완료", "7/7건", "전체 DB 수집 완료", "자동");
        tx.executeWithoutResult(status -> notifier.completed(form, b, progress("2026-12-21", 3, 3, 6), false));
        assertThat(messages.poll(3, TimeUnit.SECONDS)).contains("2026-12-21", "업체B 수집 완료");
        verify(logs, timeout(3000).times(3)).record(null, form.getId(), 42L, "TELEGRAM_QUOTA", null);
        assertThat(messages).isEmpty();
    }

    @Test
    void disabledAccountDoesNotQueueMilestone() {
        var disabled = new IntegrationSettings(form.getOwnerId());
        when(accounts.findById(42L)).thenReturn(Optional.of(disabled));
        tx.executeWithoutResult(status -> notifier.completed(form, b, progress("2026-12-20", 3, 3, 3), false));
        verify(accounts).findById(42L);
        verifyNoInteractions(logs);
        assertThat(messages).isEmpty();
    }

    @Test
    void noAlertWhenDisabledOrBelowLimitAndLifetimeSentOnlyOnce() throws Exception {
        var full = progress("2026-12-22", 3, 3, 9);
        tx.executeWithoutResult(status -> {
            form.setSettingsConfig(Map.of("outboundNotifyComplete", false));
            notifier.completed(form, b, full, false);
            form.setSettingsConfig(Map.of("outboundNotifyComplete", true));
            notifier.completed(form, a, full, false);
            verifyNoInteractions(accounts);
            notifier.completed(form, b, full, false);
            notifier.completed(form, b, progress("2026-12-23", 0, 0, 9), false);
        });
        assertThat(messages.poll(3, TimeUnit.SECONDS)).contains("누적 9/9건", "2026-12-22");
        verify(logs, timeout(3000)).record(null, form.getId(), 42L, "TELEGRAM_QUOTA", null);
        assertThat(messages).isEmpty();
    }
}
