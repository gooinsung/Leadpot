package com.leadpot.integration;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

/** 알림 대상 선점용 키만 저장한다. 실제 발송 결과는 기존 알림 이력에 남긴다. */
@Entity
@Table(name = "outbound_completion_alerts")
@IdClass(OutboundCompletionAlert.Key.class)
class OutboundCompletionAlert {
    public record Key(Long formId, String targetId, String periodKey) {}

    @Id
    @Column(name = "form_id")
    private Long formId;

    @Id
    @Column(name = "target_id", length = 36)
    private String targetId;

    @Id
    @Column(name = "period_key", length = 10)
    private String periodKey;
}
