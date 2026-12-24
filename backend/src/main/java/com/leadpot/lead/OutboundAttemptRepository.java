package com.leadpot.lead;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;

interface OutboundAttemptRepository extends JpaRepository<OutboundAttempt, Long> {
    boolean existsByFormIdAndTargetIdAndStatus(Long formId, String targetId, String status);
    List<OutboundAttempt> findByLeadIdOrderByIdDesc(Long leadId);
    Optional<OutboundAttempt> findFirstByLeadIdOrderByIdDesc(Long leadId);
    List<OutboundAttempt> findTop50ByStatusAndStartedAtBeforeOrderByStartedAt(String status, Instant before);
}
