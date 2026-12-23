package com.leadpot.lead;

import java.util.Optional;

import org.springframework.data.repository.Repository;

interface LeadTransferRepository extends Repository<LeadTransfer, Long> {
    Optional<LeadTransfer> findBySourceLeadIdAndTargetFormId(Long sourceLeadId, Long targetFormId);
    LeadTransfer save(LeadTransfer transfer);
}
