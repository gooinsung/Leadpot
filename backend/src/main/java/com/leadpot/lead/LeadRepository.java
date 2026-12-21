package com.leadpot.lead;

import java.util.List;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface LeadRepository extends JpaRepository<Lead, Long> {

    // 명시적으로 단일 ↔ 순차 분배를 변경할 때만 기존 예약과 진행 중인 전송을 보호한다.
    @Query("select count(l) > 0 from Lead l where l.formId = :formId and "
            + "(l.outboundSinglePending = true or l.outboundScheduledAt is not null or l.outboundWebhookStatus in ('PENDING','UNKNOWN'))")
    boolean hasOpenOutbound(Long formId);

    // 활성 리드(휴지통 제외) — 목록·CSV
    List<Lead> findByFormIdAndDeletedAtIsNullOrderByCreatedAtDesc(Long formId);

    // 웹훅 멱등성(V39) — 이미 받은 (form_id, external_id) 인지 사전 확인(빠른 경로, DB 유니크 인덱스가 최종 방어선).
    boolean existsByFormIdAndExternalId(Long formId, String externalId);

    // 휴지통 리드
    List<Lead> findByFormIdAndDeletedAtIsNotNullOrderByCreatedAtDesc(Long formId);

    long countByFormId(Long formId);

    long countByFormIdAndDeletedAtIsNullAndCreatedAtGreaterThanEqualAndCreatedAtLessThan(
            Long formId, java.time.Instant from, java.time.Instant to);

    // 동적 요소(M8): 랜딩 연결폼들의 활성 리드 수 / 최근 리드 (실시간 신청수·최근 신청자·남은 자리)
    long countByFormIdInAndDeletedAtIsNull(java.util.Collection<Long> formIds);

    List<Lead> findTop10ByFormIdInAndDeletedAtIsNullOrderByCreatedAtDesc(java.util.Collection<Long> formIds);

    // 통합 인박스(U1): 내 모든 폼의 활성 리드 합산(최신순).
    List<Lead> findByFormIdInAndDeletedAtIsNullOrderByCreatedAtDesc(java.util.Collection<Long> formIds);

    // 중복 방지: 기간 내 활성 리드(항목 값 대조용). 휴지통 리드는 중복으로 보지 않음.
    List<Lead> findByFormIdAndCreatedAtGreaterThanEqualAndDeletedAtIsNull(Long formId, java.time.Instant after);

    // 실시간 폴링(A6): 특정 시각 이후 접수된 활성 리드 수(광고주 새 리드 감지용).
    long countByFormIdAndDeletedAtIsNullAndCreatedAtAfter(Long formId, java.time.Instant after);

    // 알림톡 #{미확인건수} — 이 리드폼의 마케터 미확인 수(V32 seen_at). 접수 알림에 함께 실어 보낸다.
    long countByFormIdAndDeletedAtIsNullAndSeenAtIsNull(Long formId);

    // 알림톡 #{미확인건수} — 광고주용. 마케터 열람과 독립된 축이다(advertiser_seen_at).
    long countByFormIdAndDeletedAtIsNullAndAdvertiserSeenAtIsNull(Long formId);

    // 커스텀 상태 삭제 가능 판정(V29) — 휴지통 리드도 복원될 수 있으므로 함께 센다.
    boolean existsByCustomStatusId(Long customStatusId);

    /**
     * 리드폼 삭제 시 소속 리드 일괄 삭제(휴지통 포함). 벌크 DELETE 한 방 — 자식(lead_notes·
     * lead_as_requests)은 DB cascade 가 정리한다. leads.form_id FK 에 on delete 가 없어(V5)
     * 이걸 먼저 지우지 않으면 리드폼 삭제가 DB 에서 거부된다(2026-08-09 사용자 제보 버그).
     */
    @org.springframework.data.jpa.repository.Modifying
    @Query("delete from Lead l where l.formId = :formId")
    void deleteAllByFormId(@Param("formId") Long formId);

    // 중복 방지: 기간 내 동일 IP 활성 제출 존재 여부
    boolean existsByFormIdAndSubmitterIpAndCreatedAtGreaterThanEqualAndDeletedAtIsNull(Long formId, String ip, java.time.Instant after);

    // 본인 소유 리드폼들의 전체 활성 리드 수 (대시보드용, K5)
    @Query("select count(l) from Lead l where l.formId in (select f.id from Form f where f.ownerId = :ownerId) "
            + "and l.deletedAt is null")
    long countByOwner(@Param("ownerId") Long ownerId);

    // 대시보드 '신규 리드'(오늘 접수) — 특정 시각 이후 접수된 본인 소유 활성 리드 수
    @Query("select count(l) from Lead l where l.formId in (select f.id from Form f where f.ownerId = :ownerId) "
            + "and l.deletedAt is null and l.createdAt >= :since")
    long countByOwnerSince(@Param("ownerId") Long ownerId, @Param("since") java.time.Instant since);

    // 대시보드 '접수 페이스' — 특정 시각 이후 본인 소유 활성 리드의 접수 시각만(엔티티 전체를 읽지 않음)
    @Query("select l.createdAt from Lead l where l.formId in (select f.id from Form f where f.ownerId = :ownerId) "
            + "and l.deletedAt is null and l.createdAt >= :since")
    List<java.time.Instant> findCreatedAtByOwnerSince(@Param("ownerId") Long ownerId, @Param("since") java.time.Instant since);

    // 대시보드 '리드폼별 오늘 추이' — [리드폼 id, 리드폼 이름, 접수 시각] 만(엔티티 전체를 읽지 않음)
    @Query("select l.formId, f.name, l.createdAt from Lead l, Form f where l.formId = f.id and f.ownerId = :ownerId "
            + "and l.deletedAt is null and l.createdAt >= :since")
    List<Object[]> findFormPaceRowsByOwnerSince(@Param("ownerId") Long ownerId, @Param("since") java.time.Instant since);

    // 본인 소유 리드폼들의 전체 활성 리드 (통계 집계용)
    @Query("select l from Lead l where l.formId in (select f.id from Form f where f.ownerId = :ownerId) "
            + "and l.deletedAt is null")
    List<Lead> findAllByOwner(@Param("ownerId") Long ownerId);

    // 계정 소유 활성 리드 최신순 + 페이지 — 운영자 열람용(2026-08-19 정책 변경, AdminService 주석 참고).
    // findAllByOwner 는 전량을 가져와 큰 계정에서 응답이 폭발한다 → 열람은 상한을 걸어 자른다.
    @Query("select l from Lead l where l.formId in (select f.id from Form f where f.ownerId = :ownerId) "
            + "and l.deletedAt is null order by l.createdAt desc")
    List<Lead> findByOwnerRecent(@Param("ownerId") Long ownerId, org.springframework.data.domain.Pageable pageable);

    // 폼 단위 활성 리드 최신순 + 페이지 (운영자 열람의 폼 필터)
    List<Lead> findByFormIdAndDeletedAtIsNullOrderByCreatedAtDesc(Long formId, org.springframework.data.domain.Pageable pageable);

    // 본인 소유 활성 리드 + 기간(반열림 [from, to)) — 통계 필터용
    @Query("select l from Lead l where l.formId in (select f.id from Form f where f.ownerId = :ownerId) "
            + "and l.deletedAt is null and l.createdAt >= :from and l.createdAt < :to")
    List<Lead> findByOwnerBetween(@Param("ownerId") Long ownerId,
            @Param("from") java.time.Instant from, @Param("to") java.time.Instant to);

    /**
     * 리드 리포트 문자(V47) — 기간(반열림 [from, to)) 안에 접수된 본인 소유 활성 리드를 <b>리드폼별로</b> 센다.
     * 결과 행: {@code [formId(Long), count(Long)]}.
     */
    @Query("select l.formId, count(l) from Lead l where l.formId in (select f.id from Form f where f.ownerId = :ownerId) "
            + "and l.deletedAt is null and l.createdAt >= :from and l.createdAt < :to group by l.formId")
    List<Object[]> countByOwnerBetweenGroupedByForm(@Param("ownerId") Long ownerId,
            @Param("from") java.time.Instant from, @Param("to") java.time.Instant to);

    /** 리드 리포트 비교용 — 기간(반열림 [from, to)) 안의 본인 소유 활성 리드 수. */
    @Query("select count(l) from Lead l where l.formId in (select f.id from Form f where f.ownerId = :ownerId) "
            + "and l.deletedAt is null and l.createdAt >= :from and l.createdAt < :to")
    long countByOwnerBetween(@Param("ownerId") Long ownerId,
            @Param("from") java.time.Instant from, @Param("to") java.time.Instant to);

    /**
     * 자동 승인 대상 — 한 리드폼에서 <b>기준 시각 이후에 접수됐고</b> 유예 기간이 지난 활성 리드.
     *
     * <p>{@code since} 조건이 있어야 소급 적용을 막을 수 있다(설정을 켠 시점 이후 접수분만).
     * 이유는 {@link AutoApproveSettings} 주석 참고. 경계는 양쪽 모두 포함이다.
     */
    @Query("select l from Lead l where l.formId = :formId and l.deletedAt is null "
            + "and l.status in :statuses and l.createdAt >= :since and l.createdAt <= :cutoff")
    List<Lead> findAutoApproveTargets(@Param("formId") Long formId,
            @Param("statuses") java.util.Collection<String> statuses,
            @Param("since") java.time.Instant since,
            @Param("cutoff") java.time.Instant cutoff);

    /**
     * 계정별 활성 리드 수 — 어드민 계정 목록용. 한 방에 집계한다.
     * <p>계정마다 {@link #countByOwner} 를 부르면 계정 수만큼 왕복이 생기는데,
     * DB 가 원격(현재 Neon 싱가포르, 쿼리당 170~280ms)이라 20개 계정이면 수 초가 된다.
     */
    @Query("select f.ownerId, count(l) from Lead l join Form f on l.formId = f.id "
            + "where l.deletedAt is null group by f.ownerId")
    List<Object[]> countActiveGroupedByOwner();

    /**
     * 외부 API 전달 '미전송 일괄 전송'(2026-11-06) — 한 번도 전송 시도가 없는(status null) 활성 리드를
     * 접수 기간 [from, to) 안에서 오래된 순으로. 연동을 켜기 전에 들어온 리드를 지금 보내기 위한 조회.
     */
    @Query("select l from Lead l where l.formId = :formId and l.deletedAt is null "
            + "and l.outboundWebhookStatus is null and l.outboundScheduledAt is null and l.createdAt >= :from and l.createdAt < :to "
            + "order by l.createdAt asc, l.id asc")
    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    List<Lead> findOutboundUnsent(@Param("formId") Long formId, @Param("from") java.time.Instant from,
            @Param("to") java.time.Instant to, org.springframework.data.domain.Pageable page);

    @Query("select count(l) from Lead l where l.formId = :formId and l.deletedAt is null "
            + "and l.outboundWebhookStatus is null and l.outboundScheduledAt is null and l.createdAt >= :from and l.createdAt < :to")
    long countOutboundUnsent(@Param("formId") Long formId, @Param("from") java.time.Instant from,
            @Param("to") java.time.Instant to);

    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("select l from Lead l where l.id = :id")
    java.util.Optional<Lead> lockForOutbound(@Param("id") Long id);

    @org.springframework.data.jpa.repository.Lock(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE)
    @Query("select l from Lead l where l.formId = :formId and l.id in :ids and l.deletedAt is null order by l.id")
    List<Lead> lockOutboundSelection(@Param("formId") Long formId, @Param("ids") List<Long> ids);

    @Query("select l.formId from Lead l where l.outboundRouteAt <= :now and l.deletedAt is null "
            + "group by l.formId order by min(l.outboundRouteAt), l.formId")
    List<Long> queuedForms(java.time.Instant now, org.springframework.data.domain.Pageable page);

    @Query("select l.id from Lead l where l.formId = :formId and l.outboundRouteAt <= :now and l.deletedAt is null "
            + "order by l.outboundRouteAt, l.id")
    List<Long> queuedForForm(Long formId, java.time.Instant now, org.springframework.data.domain.Pageable page);

    @Query("select l.id from Lead l where l.outboundScheduledAt <= :now and l.deletedAt is null "
            + "and l.outboundRouteAt is null and l.outboundTargetId is null "
            + "and (l.outboundWebhookStatus is null or l.outboundWebhookStatus <> 'PENDING' or l.outboundWebhookSentAt < :stale) "
            + "order by l.outboundScheduledAt, l.id")
    List<Long> dueOutbound(@Param("now") java.time.Instant now, @Param("stale") java.time.Instant stale,
            org.springframework.data.domain.Pageable page);
}
