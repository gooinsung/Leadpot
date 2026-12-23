package com.leadpot.lead;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

/** 접수 관계만 저장한다. 웹훅의 멱등성 키 및 원본 리드의 상태와 독립적이다. */
@Entity
@Table(name = "lead_transfers", uniqueConstraints = @UniqueConstraint(columnNames = {"source_lead_id", "target_form_id"}))
class LeadTransfer {
    @Id
    @Column(name = "target_lead_id")
    private Long targetLeadId;
    @Column(name = "source_lead_id", nullable = false)
    private Long sourceLeadId;
    @Column(name = "target_form_id", nullable = false)
    private Long targetFormId;

    protected LeadTransfer() {}

    LeadTransfer(Long sourceLeadId, Lead created) {
        this.sourceLeadId = sourceLeadId;
        this.targetFormId = created.getFormId();
        this.targetLeadId = created.getId();
    }

    Long targetLeadId() { return targetLeadId; }
}
