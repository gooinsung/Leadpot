package com.leadpot.integration;

import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.Repository;

/** 성공 수량과 같은 트랜잭션에서 선점한다. 중복 시 충돌 예외로 성공 처리를 취소하지 않는다. */
interface OutboundCompletionAlertRepository extends Repository<OutboundCompletionAlert, OutboundCompletionAlert.Key> {
    @Modifying
    @Query(value = """
            insert into outbound_completion_alerts (form_id, target_id, period_key)
            values (:formId, :targetId, :periodKey) on conflict do nothing
            """, nativeQuery = true)
    int claim(Long formId, String targetId, String periodKey);
}
