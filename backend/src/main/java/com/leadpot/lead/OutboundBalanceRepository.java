package com.leadpot.lead;

import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;

interface OutboundBalanceRepository extends JpaRepository<OutboundBalance, Long> {
    List<OutboundBalance> findByFormId(Long formId);
}
