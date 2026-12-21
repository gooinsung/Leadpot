package com.leadpot.form;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.transaction.annotation.Transactional;

public interface FormRepository extends JpaRepository<Form, Long> {

    @Query("select f from Form f where f.telegramSummaryAt <= :now order by f.telegramSummaryAt, f.id")
    List<Form> dueSummaries(Instant now, Pageable page);

    /** 마감 시각이 그대로인 경우만 선점한다. 주기 실행은 폼 편집 일시를 바꾸지 않는다. */
    @Transactional
    @Modifying
    @Query("update Form f set f.telegramSummaryAt = :next where f.id = :id and f.telegramSummaryAt = :expected")
    int advanceSummary(Long id, Instant expected, Instant next);

    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("select f from Form f where f.id = :id")
    Optional<Form> lockForRouting(Long id);

    List<Form> findByOwnerIdOrderByUpdatedAtDesc(Long ownerId);

    // 소유자 본인 리드폼만 조회 (K5 접근권한)
    Optional<Form> findByIdAndOwnerId(Long id, Long ownerId);

    // 공개 웹훅 수신용 — 토큰 해시 + WEBHOOK 활성 상태로만 찾는다(비활성화되면 토큰이 남아 있어도 안 걸림).
    Optional<Form> findByWebhookTokenHashAndSource(String webhookTokenHash, FormSource source);

    /**
     * 계정별 리드폼 수 — 어드민 계정 목록용. 계정마다 따로 세면 왕복이 계정 수만큼 늘어난다
     * (DB 가 원격이라 비싸다). 한 방에 집계한다.
     */
    @org.springframework.data.jpa.repository.Query("select f.ownerId, count(f) from Form f group by f.ownerId")
    List<Object[]> countGroupedByOwner();
}
