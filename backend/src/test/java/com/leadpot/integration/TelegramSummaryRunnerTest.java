package com.leadpot.integration;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.annotation.Transactional;

import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.form.Form;
import com.leadpot.form.FormRepository;
import com.leadpot.form.FormType;
import com.leadpot.lead.Lead;
import com.leadpot.lead.LeadRepository;

import jakarta.persistence.EntityManager;

@SpringBootTest
@Transactional
class TelegramSummaryRunnerTest {
    @Autowired FormRepository forms;
    @Autowired LeadRepository leads;
    @Autowired EntityManager em;
    final NotificationService sender = mock(NotificationService.class);
    final IntegrationSettingsRepository accounts = mock(IntegrationSettingsRepository.class);
    final NotificationLogWriter logs = mock(NotificationLogWriter.class);
    final Form form = new Form(17L, "상담", FormType.BASIC);

    private TelegramSummaryRunner runner() {
        IntegrationSettings account = new IntegrationSettings(17L);
        account.setTelegramEnabled(true);
        account.setTelegramChatId("chat");
        account.setTelegramBotToken("test");
        when(accounts.findById(17L)).thenReturn(Optional.of(account));
        return new TelegramSummaryRunner(forms, leads, accounts, sender, logs);
    }

    private void lead(Long id, Instant at, boolean deleted) {
        Lead l = new Lead();
        l.setFormId(id);
        l.setAnswers(List.of());
        ReflectionTestUtils.setField(l, "createdAt", at);
        if (deleted) l.setDeletedAt(at);
        leads.save(l);
    }

    @Test
    void independentIntervalsAndSingleClaim() {
        var runner = runner();
        form.setSettingsConfig(Map.of("notifyEnabled", false, "telegramSummaryHours", 2));
        forms.save(form);
        var due = form.getTelegramSummaryAt();
        lead(form.getId(), due.minusSeconds(7200), false);
        lead(form.getId(), due.minusSeconds(1), false);
        lead(form.getId(), due.minusSeconds(7201), false);
        lead(form.getId(), due.minusSeconds(5), true);
        lead(form.getId(), due, false);
        lead(forms.save(new Form(17L, "다른 폼", FormType.BASIC)).getId(), due.minusSeconds(1), false);
        em.flush();
        em.clear();
        runner.runDue(due.minusSeconds(1));
        verifyNoInteractions(sender);
        runner.runDue(due);
        runner.send(form, due);
        verify(sender).sendTelegram(eq("test"), eq("chat"), contains("지난 2시간 동안 리드 2건"));
        verify(logs).record(null, form.getId(), 17L, "TELEGRAM_SUMMARY", null);
        em.clear();
        runner.runDue(due.plusSeconds(7200));
        verify(sender).sendTelegram(eq("test"), eq("chat"), contains("리드 1건"));
        em.clear();
        runner.runDue(due.plusSeconds(21600));
        verify(sender).sendTelegram(eq("test"), eq("chat"), contains("지난 4시간 동안 리드 0건"));
        verifyNoMoreInteractions(sender);
    }

    @Test
    void disabledAccountSkipsInterval() {
        var runner = runner();
        when(accounts.findById(17L)).thenReturn(Optional.empty());
        form.setSettingsConfig(Map.of("telegramSummaryHours", 2));
        forms.saveAndFlush(form);
        Instant due = form.getTelegramSummaryAt();
        runner.runDue(due);
        em.clear();
        assertThat(forms.findById(form.getId()).orElseThrow().getTelegramSummaryAt()).isEqualTo(due.plusSeconds(7200));
        verifyNoInteractions(sender);
    }

    @Test
    void onlyIntervalChangesResetSchedule() {
        form.setSettingsConfig(Map.of("notifyEnabled", true));
        assertThat(form.getTelegramSummaryAt()).isNull();
        form.setSettingsConfig(Map.of("telegramSummaryHours", 2));
        Instant first = form.getTelegramSummaryAt();
        form.setSettingsConfig(Map.of("telegramSummaryHours", 2, "notifyEnabled", false));
        assertThat(form.getTelegramSummaryAt()).isEqualTo(first);
        form.setSettingsConfig(Map.of("telegramSummaryHours", 3));
        assertThat(form.getTelegramSummaryAt()).isAfter(first);
        form.setSettingsConfig(Map.of());
        assertThat(form.getTelegramSummaryAt()).isNull();
        for (Object invalid : List.of(0, -1, 25, 1.5, "2")) {
            assertThatThrownBy(() -> form.setSettingsConfig(Map.of("telegramSummaryHours", invalid)))
                    .isInstanceOf(InvalidSubmissionException.class);
        }
    }
}
