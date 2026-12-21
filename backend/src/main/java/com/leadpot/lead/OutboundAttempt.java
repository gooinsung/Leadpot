package com.leadpot.lead;

import java.time.Instant;

import jakarta.persistence.*;

@Entity
@Table(name = "outbound_attempts")
class OutboundAttempt {
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    Long id;
    Long formId;
    Long leadId;
    @Column(length = 36)
    String targetId;
    @Column(length = 80)
    String targetName;
    @Column(length = 20)
    String status;
    Instant startedAt;
    Instant scheduledAt;
    Instant finishedAt;
    Integer code;
    Instant resolvedAt;

    protected OutboundAttempt() {}

    OutboundAttempt(Lead lead, Instant now) {
        formId = lead.getFormId();
        leadId = lead.getId();
        targetId = lead.getOutboundTargetId();
        targetName = lead.getOutboundTargetName();
        startedAt = now;
        scheduledAt = lead.getOutboundScheduledAt();
        status = "PENDING";
    }
}
