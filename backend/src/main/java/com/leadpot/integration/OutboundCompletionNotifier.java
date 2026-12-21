package com.leadpot.integration;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import com.leadpot.form.Form;
import com.leadpot.lead.OutboundProgress;

/** 업체별 마감 알림. 실시간·정기 통계 스위치와 독립적으로 폼 소유자에게만 전달한다. */
@Service
public class OutboundCompletionNotifier {
    private final OutboundCompletionAlertRepository alerts;
    private final IntegrationSettingsRepository accounts;
    private final NotificationService notifications;
    private final NotificationLogWriter logs;

    OutboundCompletionNotifier(OutboundCompletionAlertRepository alerts, IntegrationSettingsRepository accounts,
            NotificationService notifications, NotificationLogWriter logs) {
        this.alerts = alerts;
        this.accounts = accounts;
        this.notifications = notifications;
        this.logs = logs;
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void completed(Form form, OutboundTarget target, OutboundProgress progress, boolean allClosed) {
        if (!OutboundTarget.notifyComplete(form)) return;
        var result = progress.targets().stream().filter(s -> s.id().equals(target.id())).findFirst().orElse(null);
        if (result == null) return;
        boolean total = result.totalLimit() != null && result.total() >= result.totalLimit();
        boolean daily = result.dailyLimit() != null && result.today() >= result.dailyLimit();
        if (!total && !daily) return;

        Long formId = form.getId();
        Long ownerId = form.getOwnerId();
        var account = accounts.findById(ownerId).orElse(null);
        if (!NotificationService.telegramReady(account)) return;
        if (alerts.claim(formId, target.id(), total ? "TOTAL" : progress.day()) == 0) return;
        boolean finalNotice = allClosed && alerts.claim(formId, "ALL", progress.day()) == 1;
        String text = message(form.getName(), target, progress, result, total, finalNotice);
        String token = account.getTelegramBotToken();
        String chatId = account.getTelegramChatId();

        notifications.runAfterCommit(() -> {
            // API 오류에 요청 URL이나 토큰이 포함될 수 있으므로 원문은 기록하지 않는다.
            String error = notifications.sendTelegram(token, chatId, text);
            logs.record(null, formId, ownerId, "TELEGRAM_QUOTA", error == null ? null : "외부 전송 마감 알림 실패");
        });
    }

    static String message(String formName, OutboundTarget target, OutboundProgress progress,
            OutboundProgress.Stats result, boolean total, boolean allClosed) {
        StringBuilder text = new StringBuilder("✅ ").append(target.name()).append(" 수집 완료\n")
                .append("리드폼 · ").append(formName).append(" · ").append(progress.day()).append(" (한국 시간)\n")
                .append(total ? "누적 " + result.total() + "/" + result.totalLimit()
                        : "오늘 " + result.today() + "/" + result.dailyLimit())
                .append("건 전송 성공\n");
        if (total) text.append("누적 목표에 도달해 이 업체로의 전송을 중지했습니다.");
        else if (target.autoResume()) text.append("이 업체는 다음 날 0시에 자동으로 재개됩니다.");
        else text.append("이 업체는 다음 날부터 수동으로 재개할 수 있습니다.");
        if (allClosed) text.append("\n\n🎉 전체 DB 수집 완료\n이후 접수 건은 리드팟에만 저장됩니다.");
        text.append("\n\n오늘 전송 현황");
        for (var row : progress.targets()) {
            if (text.length() > 3500) {
                text.append("\n… 나머지 업체는 리드팟에서 확인해주세요.");
                break;
            }
            text.append("\n").append(row.name()).append(" · ").append(row.today());
            if (row.dailyLimit() != null) text.append("/").append(row.dailyLimit());
            text.append("건");
        }
        return text.toString();
    }
}
