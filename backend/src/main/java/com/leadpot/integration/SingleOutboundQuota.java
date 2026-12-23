package com.leadpot.integration;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Map;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import com.leadpot.form.FormRepository;

import jakarta.persistence.EntityManager;

/** 단일 연동 전용. HTTP 동안 DB 잠금을 잡지 않고 실패한 요청만 전송일 기준으로 반환한다. */
@Service
class SingleOutboundQuota {
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private final FormRepository forms;
    private final EntityManager em;

    SingleOutboundQuota(FormRepository forms, EntityManager em) {
        this.forms = forms;
        this.em = em;
    }

    record Slot(LocalDate day, String blocked) {}

    static boolean configured(Map<String, Object> settings) {
        return settings.get("outboundWebhookDailyLimit") != null || settings.get("outboundWebhookMonthlyLimit") != null;
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public Slot reserve(Long formId, String url) {
        var form = forms.lockForRouting(formId).orElseThrow();
        var settings = form.getSettingsConfig();
        if (settings == null || OutboundTarget.routing(form) || !Boolean.TRUE.equals(settings.get("outboundWebhookEnabled"))
                || !url.equals(settings.get("outboundWebhookUrl"))) {
            return new Slot(null, "전송 설정이 변경되어 전송하지 않았습니다.");
        }
        if (!configured(settings)) return new Slot(null, null);
        LocalDate day = LocalDate.now(KST);
        var balance = em.find(SingleOutboundBalance.class, formId);
        if (balance == null) {
            balance = new SingleOutboundBalance(formId, day);
            em.persist(balance);
        }
        String blocked = balance.reserve(day, OutboundTarget.limit(settings.get("outboundWebhookDailyLimit")),
                OutboundTarget.limit(settings.get("outboundWebhookMonthlyLimit")));
        return new Slot(day, blocked);
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void release(Long formId, LocalDate day) {
        if (forms.lockForRouting(formId).isEmpty()) return;
        var balance = em.find(SingleOutboundBalance.class, formId);
        if (balance != null) balance.release(day);
    }
}
