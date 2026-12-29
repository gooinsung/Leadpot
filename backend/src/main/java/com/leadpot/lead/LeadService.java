package com.leadpot.lead;

import java.net.URI;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.leadpot.common.TrackingParams;
import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.common.error.NotFoundException;
import com.leadpot.form.Form;
import com.leadpot.form.FormBlock;
import com.leadpot.form.FormService;
import com.leadpot.form.dto.FormBlockDto;
import com.leadpot.form.dto.FormResponse;
import com.leadpot.form.dto.FormSummary;
import com.leadpot.integration.NotificationService;
import com.leadpot.integration.OutboundTarget;
import com.leadpot.ipblock.IpBlockService;
import com.leadpot.ipblock.IpMatcher;
import com.leadpot.ipblock.SiteIpBlockHit;
import com.leadpot.ipblock.SiteIpBlockService;
import com.leadpot.lead.dto.ImportResult;
import com.leadpot.lead.dto.InboxResponse;
import com.leadpot.lead.dto.LeadNoteResponse;
import com.leadpot.lead.dto.LeadResponse;
import com.leadpot.lead.dto.LeadSubmitRequest;
import com.leadpot.lead.dto.ManualLeadRequest;
import com.leadpot.lead.dto.UtmFacet;

/** 리드 수집(공개 제출) + 조회(본인 리드폼만 K5). */
@Service
public class LeadService {

    private final LeadRepository leadRepository;
    private final OutboundRouter outboundRouter;
    private final LeadNoteRepository leadNoteRepository;
    private final FormService formService;
    private final com.leadpot.landing.LandingPageRepository landingRepository;
    private final IpBlockService ipBlockService;
    private final SiteIpBlockService siteIpBlockService;
    private final NotificationService notificationService;
    private final com.leadpot.integration.OutboundWebhookService outboundWebhookService;
    private final LeadStatusService leadStatusService;
    private final CustomLeadStatusRepository customStatusRepository;
    private final LeadAsRequestService asRequestService;
    private final com.leadpot.auth.UserRepository userRepository;
    private final com.leadpot.phoneverify.PhoneVerificationService phoneVerificationService;
    private final com.leadpot.adautomation.AdAutomationTrigger adAutomationTrigger;

    public LeadService(LeadRepository leadRepository, LeadNoteRepository leadNoteRepository, OutboundRouter outboundRouter,
            FormService formService, IpBlockService ipBlockService, NotificationService notificationService,
            com.leadpot.integration.OutboundWebhookService outboundWebhookService,
            SiteIpBlockService siteIpBlockService, LeadStatusService leadStatusService,
            CustomLeadStatusRepository customStatusRepository, LeadAsRequestService asRequestService,
            com.leadpot.auth.UserRepository userRepository,
            com.leadpot.landing.LandingPageRepository landingRepository,
            com.leadpot.phoneverify.PhoneVerificationService phoneVerificationService,
            com.leadpot.adautomation.AdAutomationTrigger adAutomationTrigger) {
        this.leadRepository = leadRepository;
        this.outboundRouter = outboundRouter;
        this.leadNoteRepository = leadNoteRepository;
        this.formService = formService;
        this.ipBlockService = ipBlockService;
        this.notificationService = notificationService;
        this.outboundWebhookService = outboundWebhookService;
        this.siteIpBlockService = siteIpBlockService;
        this.leadStatusService = leadStatusService;
        this.customStatusRepository = customStatusRepository;
        this.asRequestService = asRequestService;
        this.userRepository = userRepository;
        this.landingRepository = landingRepository;
        this.phoneVerificationService = phoneVerificationService;
        this.adAutomationTrigger = adAutomationTrigger;
    }

    /** 외부 DB 전송만 요청한다. 다른 폼 접수에서는 마케터가 전송을 선택한 경우에만 호출한다. */
    void dispatchOutbound(Form form, Lead lead) {
        if (OutboundTarget.active(form)) {
            try {
                lead.queueRoute(Instant.now(), OutboundTarget.routingHash(form), null);
            } catch (RuntimeException ex) {
                lead.setOutboundWebhookResult("HELD", null, "순차 분배 설정을 확인해주세요.", Instant.now());
            }
        } else {
            outboundWebhookService.dispatchOnLead(form, lead);
        }
    }

    /** 방문자 정보(요청 헤더에서 추출한 값). */
    public record Visitor(String ip, String userAgent, String referer, String language) {
    }

    @Transactional
    public Long submit(LeadSubmitRequest req, Visitor visitor) {
        return submit(req, visitor, false);
    }

    /**
     * @param external true 면 웹훅 등 외부 유입({@link com.leadpot.lead.webhook.WebhookLeadService}) —
     *                 방문자 IP 가 없는(서버 대 서버) 요청이라 IP 차단(K2) 을 건너뛴다. 그 외 검증(필수·형식·K3·동의)은
     *                 공개 제출과 동일하게 적용한다(META-LEADS-PLAN §4-3).
     */
    @Transactional
    public Long submit(LeadSubmitRequest req, Visitor visitor, boolean external) {
        Form form = formService.getEntity(req.formId());
        // ⚠️ 2026-08-31 사용자 결정: 웹훅 수신(V39) 리드폼도 공개 제출(SELF 경로)을 받는다 — 마케터가
        // 같은 리드폼에 연락처를 직접 입력해 접수시킬 수도 있어야 한다는 실사용 요구. 즉 겸용이 정상.
        // (SELF 폼이 웹훅 경로를 타는 것만은 여전히 못 막는다 — WebhookLeadService 가 source=WEBHOOK 인
        // 리드폼만 토큰으로 찾으므로 자연히 막힌다.)
        if (!external) {
            checkIpBlocked(form, visitor);
        }
        validate(form, req);
        checkDuplicates(form, req.answersOrEmpty(), visitor.ip());
        // 휴대폰 본인인증(V48) — 인증을 켠 폼은 통과 토큰이 있어야 받는다. 화면이 아니라 여기가 최종 관문이다.
        // 웹훅 등 외부 유입은 방문자가 우리 폼을 거치지 않으므로 인증 대상이 아니다.
        boolean phoneVerified = !external
                && phoneVerificationService.consume(form, req.answersOrEmpty(), req.phoneVerificationToken());

        Lead lead = new Lead();
        lead.setFormId(form.getId());
        lead.setLandingPageId(req.landingPageId());
        lead.setAnswers(stampVarKeys(form, req.answersOrEmpty()));
        lead.setConsents(req.consentsOrEmpty());
        lead.setExternalId(req.externalId());
        // 공개 엔드포인트라 임의 키가 올 수 있다 — 허용 키만 남기고 길이를 자른다.
        lead.setUtm(TrackingParams.sanitize(req.utm()));
        // 분야 도장(V35) — 접수 순간 폼의 분야를 새긴다. 이후 폼 분야를 바꿔도 이 리드는 안 바뀐다.
        lead.setCategory(form.getCategory());
        // 리드당 가치 도장(V44) — 분야와 같은 규칙. 이후 단가를 바꿔도 이 리드의 수익은 그대로.
        lead.setLeadValue(com.leadpot.form.LeadValues.of(form.getSettingsConfig()));
        lead.setGroupTag(req.groupTag());
        // 상태는 엔티티 기본값(NEW). 변경은 LeadStatusService 단일 관문으로만 한다(V29).
        lead.setPhoneVerified(phoneVerified);
        lead.setSubmitterIp(cut(visitor.ip(), 64));
        applyUserAgent(lead, visitor.userAgent());
        lead.setReferer(cut(visitor.referer(), 1024));
        lead.setLanguage(cut(visitor.language(), 40));

        if (outboundWebhookService.singleActive(form)) lead.expectSingleResult();
        leadRepository.save(lead);

        // 리드 접수 훅 — 커밋 후 비동기로 텔레그램/구글시트 알림(best-effort). 접수를 방해하지 않는다.
        notificationService.notifyNewLead(form, lead, () -> isLikelyDuplicate(form, req));
        // 아웃바운드 웹훅(외부 API 전달) — 연동이 꺼져 있으면 내부에서 조용히 아무 일도 하지 않는다.
        dispatchOutbound(form, lead);
        // 광고 자동화(V49, docs/AD-AUTOMATION-PLAN.md) — 커밋 후 별도 스레드에서 규칙 확인만 예약한다.
        // 편의 기능이라 접수와 철저히 무관해야 한다: 여기서는 DB 조회·매체 호출을 하지 않고, 무슨 일이 있어도
        // 접수를 실패시키지 않는다(트리거 내부도 예외를 삼키지만 한 번 더 감싼다).
        try {
            adAutomationTrigger.onLeadSubmitted(form.getId());
        } catch (RuntimeException ignored) { // NOSONAR — 접수 보호가 우선
        }
        return lead.getId();
    }

    /**
     * 리드 답변에 항목의 불변 변수키(`varKey`)를 심는다 — 메시지 템플릿이 항목명 대신 이 키로 값을 찾는다.
     *
     * 접수 시점의 항목명은 방금 렌더한 리드폼의 것이라 최신이므로 항목명으로 매칭해도 안전하다
     * (나중에 항목명이 바뀌어도 이미 심어둔 키로 찾으므로 깨지지 않는다 — 이게 varKey 를 두는 이유).
     * 클라이언트가 보낸 varKey 는 신뢰하지 않고 서버가 다시 계산해 덮어쓴다.
     */
    private static List<Map<String, Object>> stampVarKeys(Form form, List<Map<String, Object>> answers) {
        // 항목명 → 변수키. 같은 항목명이 여러 개면 나온 순서대로 하나씩 소비한다.
        Map<String, java.util.Deque<String>> keysByLabel = new LinkedHashMap<>();
        for (FormBlock b : form.getBlocks()) {
            if (b.getVarKey() == null || b.answerLabel().isBlank()) {
                continue;
            }
            keysByLabel.computeIfAbsent(b.answerLabel(), k -> new java.util.ArrayDeque<>()).add(b.getVarKey());
        }
        List<Map<String, Object>> out = new ArrayList<>(answers.size());
        for (Map<String, Object> a : answers) {
            Map<String, Object> copy = new LinkedHashMap<>(a);
            java.util.Deque<String> keys = keysByLabel.get(str(a.get("label")));
            String key = (keys == null) ? null : keys.poll();
            if (key == null) {
                copy.remove("varKey"); // 리드폼에 없는 항목 — 임의로 보낸 키를 남기지 않는다
            } else {
                copy.put("varKey", key);
            }
            out.add(copy);
        }
        return out;
    }

    /**
     * 알림용 중복 판정: 신원 식별 항목(연락처·이메일 유형 또는 중복 불허 항목)의 값이
     * 이 리드폼의 기존(휴지통 제외) 리드에 이미 있으면 중복으로 본다. best-effort — 실패 시 false.
     */
    private boolean isLikelyDuplicate(Form form, LeadSubmitRequest req) {
        try {
            List<Map<String, Object>> answers = req.answersOrEmpty();
            List<String> identityLabels = form.getBlocks().stream()
                    .filter(b -> "FIELD".equals(b.getBlockType().name()))
                    .filter(b -> {
                        String ft = b.getFieldType();
                        boolean contact = "tel".equals(ft) || "email".equals(ft);
                        boolean noDup = b.getOptions() != null
                                && Boolean.FALSE.equals(b.getOptions().get("allowDuplicate"));
                        return contact || noDup;
                    })
                    .map(FormBlock::getLabel)
                    .filter(l -> l != null && !l.isBlank())
                    .toList();
            if (identityLabels.isEmpty()) {
                return false;
            }
            List<Lead> existing = leadRepository.findByFormIdAndDeletedAtIsNullOrderByCreatedAtDesc(form.getId());
            for (String label : identityLabels) {
                String value = valueByLabel(answers, label);
                if (value.isBlank()) {
                    continue;
                }
                boolean dup = existing.stream().anyMatch(l -> l.getAnswers() != null && l.getAnswers().stream()
                        .anyMatch(a -> label.equals(str(a.get("label"))) && value.equals(str(a.get("value")))));
                if (dup) {
                    return true;
                }
            }
            return false;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** 리드 목록. trashed=휴지통 여부, status=상태 필터(빈값=전체), q=답변 값/라벨 부분검색. */
    @Transactional(readOnly = true)
    public List<LeadResponse> list(Long ownerId, Long formId, String status, String q, boolean trashed) {
        formService.get(ownerId, formId); // 소유권 확인(아니면 404)
        List<Lead> base = trashed
                ? leadRepository.findByFormIdAndDeletedAtIsNotNullOrderByCreatedAtDesc(formId)
                : leadRepository.findByFormIdAndDeletedAtIsNullOrderByCreatedAtDesc(formId);
        String st = status == null ? "" : status.trim();
        String needle = q == null ? "" : q.trim().toLowerCase();
        return base.stream()
                // 필터 키: 고정 상태는 코드, 커스텀은 C{id} (LeadStatuses.key)
                .filter(l -> st.isEmpty() || st.equals(l.statusKey()))
                .filter(l -> needle.isEmpty() || matchesQuery(l, needle))
                .map(LeadResponse::from).toList();
    }

    // ---------- 통합 인박스 (U1) ----------

    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final int INBOX_DEFAULT_SIZE = 25;
    private static final int INBOX_MAX_SIZE = 100;

    /** {@link #inbox(Long, String, String, Long, String, String, String, String, String, boolean, boolean, Integer, Integer)} — '오늘' 보기 없이. */
    @Transactional(readOnly = true)
    public InboxResponse inbox(Long ownerId, String status, String q, Long formId, String category,
            String from, String to, String utmKey, String utmValue,
            boolean unseen, Integer page, Integer size) {
        return inbox(ownerId, status, q, formId, category, from, to, utmKey, utmValue, unseen, false, page, size);
    }

    /**
     * 통합 인박스: 내 <b>모든 리드폼의 활성 리드</b>를 한 스트림으로. 필터(상태·검색·출처폼·분야·기간·유입)·보기(오늘/미확인)·페이징.
     *
     * <p>세그먼트 숫자(전체·오늘·미확인)는 <b>지금 걸린 필터 안에서</b> 센다(2026-09-24 사용자 지시) —
     * "A 리드폼 + 9/1~9/15" 로 걸러 두면 전체 = 그 조건의 리드 수, 오늘·미확인 = 그 안에서 다시 좁힌 수.
     * '오늘'은 기간을 덮어쓰지 않고 기간 안에서 좁힌다(기간에 오늘이 없으면 0).
     * 드롭다운 옵션 숫자(폼별·상태별·분야별)는 옵션 목록이라 전체 기준 그대로 둔다 — 걸러서 0 이 된 옵션이
     * 사라지면 다른 값으로 바꿀 수가 없다.
     */
    @Transactional(readOnly = true)
    public InboxResponse inbox(Long ownerId, String status, String q, Long formId, String category,
            String from, String to, String utmKey, String utmValue,
            boolean unseen, boolean today, Integer page, Integer size) {
        return inbox(ownerId, status, q, formId, category, from, to, utmKey, utmValue, unseen, today, null, null, page, size);
    }

    /**
     * 태그 필터 포함 — {@code tags} 는 리드폼·랜딩 태그(V46). 리드의 출처 리드폼 태그 + 들어온 랜딩 태그를 합쳐서 본다.
     * {@code tagMode} "or" = 하나라도, 그 외 = 모두 포함(AND). 리드 자체 태그(leads.tags)와는 별개.
     */
    @Transactional(readOnly = true)
    public InboxResponse inbox(Long ownerId, String status, String q, Long formId, String category,
            String from, String to, String utmKey, String utmValue,
            boolean unseen, boolean today, List<String> tags, String tagMode, Integer page, Integer size) {
        return inbox(ownerId, status, q, formId, category, from, to, utmKey, utmValue, unseen, today, false,
                tags, tagMode, page, size);
    }

    /**
     * outboundFailed 필터와 집계에는 미처리 실패·보류, 수신 미확정 및 마케터가 미확인으로 표시한 성공을 포함한다.
     */
    @Transactional(readOnly = true)
    public InboxResponse inbox(Long ownerId, String status, String q, Long formId, String category,
            String from, String to, String utmKey, String utmValue,
            boolean unseen, boolean today, boolean outboundFailed, List<String> tags, String tagMode,
            Integer page, Integer size) {
        return inbox(ownerId, status, q, formId, category, from, to, utmKey, utmValue, unseen, today,
                outboundFailed, tags, tagMode, page, size, null, false);
    }

    @Transactional(readOnly = true)
    public InboxResponse inbox(Long ownerId, String status, String q, Long formId, String category,
            String from, String to, String utmKey, String utmValue,
            boolean unseen, boolean today, boolean outboundFailed, List<String> tags, String tagMode,
            Integer page, Integer size, String outboundTargetId, boolean outboundHeld) {
        // 1) 내 폼(formId → 이름, 태그)
        Map<Long, String> nameById = new LinkedHashMap<>();
        Map<Long, List<String>> formTags = new LinkedHashMap<>();
        for (FormSummary f : formService.list(ownerId)) {
            nameById.put(f.id(), f.name());
            formTags.put(f.id(), f.tags());
        }
        List<String> wantTags = tags == null ? List.of()
                : tags.stream().filter(t -> t != null && !t.isBlank()).map(String::trim).distinct().toList();
        boolean tagOr = "or".equalsIgnoreCase(tagMode);
        // 랜딩 태그는 태그로 거를 때만 읽는다.
        Map<Long, List<String>> landingTags = new java.util.HashMap<>();
        if (!wantTags.isEmpty()) {
            for (com.leadpot.landing.LandingPage lp : landingRepository.findByOwnerIdOrderByUpdatedAtDesc(ownerId)) {
                if (lp.getTags() != null) {
                    landingTags.put(lp.getId(), lp.getTags());
                }
            }
        }
        int pageSize = size == null || size <= 0 ? INBOX_DEFAULT_SIZE : Math.min(size, INBOX_MAX_SIZE);
        if (nameById.isEmpty()) {
            return new InboxResponse(List.of(), 0, 0, pageSize,
                    new InboxResponse.Counts(0, 0, 0, 0, List.of(), List.of(), Map.of(), Map.of(), List.of()), false, List.of());
        }
        List<Long> formIds = new ArrayList<>(nameById.keySet());

        // 2) 전체 활성 리드(최신순)
        List<Lead> all = leadRepository.findByFormIdInAndDeletedAtIsNullOrderByCreatedAtDesc(formIds);

        Map<String, String> targetNames = new LinkedHashMap<>();
        boolean hasOutboundHeld = false;
        for (Lead l : all) {
            if (formId != null && !formId.equals(l.getFormId())) continue;
            if ("HELD".equals(l.getOutboundWebhookStatus())) hasOutboundHeld = true;
            if (l.getOutboundTargetId() != null) {
                String prefix = formId == null ? nameById.get(l.getFormId()) + " · " : "";
                targetNames.putIfAbsent(l.getOutboundTargetId(), prefix + l.getOutboundTargetName());
            }
        }
        // 3) 드롭다운 옵션 카운트 — 전체 기준. 키는 statusKey(고정 코드 | C{id}).
        Instant todayStart = LocalDate.now(KST).atStartOfDay(KST).toInstant();
        Map<Long, Long> perForm = new LinkedHashMap<>();
        formIds.forEach(id -> perForm.put(id, 0L));
        // 고정 4개는 항상 순서대로 보이게 0 으로 깔아둔다(빈 상태도 rail 에 나온다).
        Map<String, Long> byStatus = new LinkedHashMap<>();
        Map<String, String> statusNames = new LinkedHashMap<>();
        for (Map.Entry<String, String> e : LeadStatuses.FIXED_LABELS.entrySet()) {
            byStatus.put(e.getKey(), 0L);
            statusNames.put(e.getKey(), e.getValue());
        }
        for (Lead l : all) {
            String key = l.statusKey();
            byStatus.merge(key, 1L, Long::sum);
            perForm.merge(l.getFormId(), 1L, Long::sum);
        }
        // 분야별 카운트(전체 기준, V35) — 리드에 새겨진 분야만 센다(접수 시점 도장 + 일괄 지정분).
        Map<String, Long> perCategory = new LinkedHashMap<>();
        for (Lead l : all) {
            if (l.getCategory() != null) {
                perCategory.merge(l.getCategory(), 1L, Long::sum);
            }
        }
        List<InboxResponse.CategoryCount> byCategory = perCategory.entrySet().stream()
                .sorted(Map.Entry.<String, Long>comparingByValue().reversed())
                .map(e -> new InboxResponse.CategoryCount(e.getKey(), e.getValue()))
                .toList();
        // 커스텀 상태 이름 붙이기 — 등장한 C{id} 키만 조회한다(광고주별 정의가 흩어져 있어도 id 로 정확).
        for (String key : byStatus.keySet()) {
            if (key.startsWith("C") && !statusNames.containsKey(key)) {
                Long defId = parseCustomKey(key);
                String name = defId == null ? null
                        : customStatusRepository.findById(defId).map(CustomLeadStatus::getName).orElse(null);
                statusNames.put(key, name == null ? "사용자 상태" : name);
            }
        }
        List<InboxResponse.FormCount> byForm = new ArrayList<>();
        for (Long id : formIds) {
            byForm.add(new InboxResponse.FormCount(id, nameById.get(id), perForm.getOrDefault(id, 0L)));
        }

        // 4) 필터
        Instant fromAt = startOfDay(from);
        Instant toAt = endOfDay(to);
        String st = status == null ? "" : status.trim();
        String needle = q == null ? "" : q.trim().toLowerCase();
        // 유입 파라미터 필터 — 키·값이 둘 다 있어야 켜진다(키만 고른 상태는 아직 필터가 아니다).
        String uk = utmKey == null ? "" : utmKey.trim();
        String uv = utmValue == null ? "" : utmValue.trim();
        boolean byUtm = !uk.isEmpty() && !uv.isEmpty();
        // 분야 필터(V35) — 리드에 새겨진 분야 기준. 지정 이전 접수분(null)은 잡히지 않는다.
        String cat = category == null ? "" : category.trim();
        // 필터만 건 집합(scoped) → 세그먼트 숫자는 여기서 세고, 목록(filtered)은 여기에 보기(오늘/미확인)를 더 건다.
        List<Lead> filtered = new ArrayList<>();
        long scopedCount = 0;
        long unseenCount = 0;
        long todayCount = 0;
        long outboundFailedCount = 0;
        for (Lead l : all) {
            if (formId != null && !formId.equals(l.getFormId())) {
                continue;
            }
            if (!cat.isEmpty() && !cat.equals(l.getCategory())) {
                continue;
            }
            if (!st.isEmpty() && !st.equals(l.statusKey())) {
                continue;
            }
            if (fromAt != null && l.getCreatedAt() != null && l.getCreatedAt().isBefore(fromAt)) {
                continue;
            }
            if (toAt != null && l.getCreatedAt() != null && !l.getCreatedAt().isBefore(toAt)) {
                continue;
            }
            if (byUtm && !matchesUtm(l, uk, uv)) {
                continue;
            }
            if (!needle.isEmpty() && !matchesQuery(l, needle)) {
                continue;
            }
            if (!wantTags.isEmpty() && !matchesContentTags(l, formTags, landingTags, wantTags, tagOr)) {
                continue;
            }
            if (outboundHeld && !"HELD".equals(l.getOutboundWebhookStatus())) continue;
            if (outboundTargetId != null && !outboundTargetId.isBlank() && !outboundTargetId.equals(l.getOutboundTargetId())) continue;
            scopedCount++;
            // 미확인 = 마케터가 아직 안 연 리드(V32). 상태(NEW)와 무관하다 —
            // 상태는 광고주도 바꾸므로 '내가 봤는가'의 근거가 될 수 없다.
            boolean isUnseen = l.getSeenAt() == null;
            boolean isToday = l.getCreatedAt() != null && !l.getCreatedAt().isBefore(todayStart);
            if (isUnseen) {
                unseenCount++;
            }
            if (isToday) {
                todayCount++;
            }
            // 확인처리(V50)한 실패는 뺀다 — 마케터가 이미 보고 넘긴 건이다.
            boolean needsReview = l.needsOutboundReview();
            if (needsReview) {
                outboundFailedCount++;
            }
            if ((unseen && !isUnseen) || (today && !isToday) || (outboundFailed && !needsReview)) {
                continue;
            }
            filtered.add(l);
        }

        // 조회 결과의 리드폼별 건수(페이징 전) — 목록 위 '리드폼별 집계'용. 많은 순, 같으면 폼 이름 순.
        Map<Long, Long> resultPerForm = new LinkedHashMap<>();
        for (Lead l : filtered) {
            resultPerForm.merge(l.getFormId(), 1L, Long::sum);
        }
        List<InboxResponse.FormCount> resultByForm = resultPerForm.entrySet().stream()
                .map(e -> new InboxResponse.FormCount(e.getKey(), nameById.get(e.getKey()), e.getValue()))
                .sorted(java.util.Comparator.comparingLong(InboxResponse.FormCount::count).reversed()
                        .thenComparing(f -> f.formName() == null ? "" : f.formName()))
                .toList();

        // 5) 페이징
        int pageIndex = page == null || page < 0 ? 0 : page;
        int start = Math.min(pageIndex * pageSize, filtered.size());
        int end = Math.min(start + pageSize, filtered.size());
        List<InboxResponse.Item> items = filtered.subList(start, end).stream()
                .map(l -> new InboxResponse.Item(l.getId(), l.getFormId(), nameById.get(l.getFormId()),
                        l.getCategory(),
                        l.getAnswers(), l.getStatus(), l.statusKey(), l.getTags(), l.getUtm(),
                        l.getCreatedAt(), l.getSeenAt(), l.getOutboundWebhookStatus(),
                        l.getOutboundWebhookAckedAt(), l.getOutboundWebhookReviewAt(), l.getOutboundScheduledAt(),
                        l.getOutboundTargetId(), l.getOutboundTargetName()))
                .toList();

        return new InboxResponse(items, filtered.size(), pageIndex, pageSize,
                new InboxResponse.Counts(scopedCount, unseenCount, todayCount, outboundFailedCount, byForm, byCategory,
                        byStatus, statusNames, resultByForm),
                hasOutboundHeld, targetNames.entrySet().stream().map(e -> new InboxResponse.Target(e.getKey(), e.getValue())).toList());
    }

    /** 리드의 출처 리드폼 태그 + 들어온 랜딩 태그를 합쳐 고른 태그와 맞는지(AND: 모두 · OR: 하나라도). */
    static boolean matchesContentTags(Lead l, Map<Long, List<String>> formTags, Map<Long, List<String>> landingTags,
            List<String> want, boolean or) {
        java.util.Set<String> have = new java.util.HashSet<>(formTags.getOrDefault(l.getFormId(), List.of()));
        if (l.getLandingPageId() != null) {
            have.addAll(landingTags.getOrDefault(l.getLandingPageId(), List.of()));
        }
        return or ? want.stream().anyMatch(have::contains) : have.containsAll(want);
    }

    /** "C{id}" → id. 형식이 아니면 null. */
    private static Long parseCustomKey(String key) {
        try {
            return Long.valueOf(key.substring(1));
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static Instant startOfDay(String date) {
        if (date == null || date.isBlank()) {
            return null;
        }
        return LocalDate.parse(date.trim()).atStartOfDay(KST).toInstant();
    }

    private static Instant endOfDay(String date) {
        if (date == null || date.isBlank()) {
            return null;
        }
        return LocalDate.parse(date.trim()).plusDays(1).atStartOfDay(KST).toInstant();
    }

    /** 답변 값/라벨 또는 유입 파라미터 값에 검색어(소문자)가 포함되는지. */
    private static boolean matchesQuery(Lead l, String needle) {
        if (l.getAnswers() != null) {
            for (Map<String, Object> a : l.getAnswers()) {
                if (str(a.get("value")).toLowerCase().contains(needle)
                        || str(a.get("label")).toLowerCase().contains(needle)) {
                    return true;
                }
            }
        }
        // "danggun" 을 검색창에 쳐도 당근 유입 리드가 나오게 — 유입 파라미터 값도 검색 대상이다.
        if (l.getUtm() != null) {
            for (Object v : l.getUtm().values()) {
                if (str(v).toLowerCase().contains(needle)) {
                    return true;
                }
            }
        }
        return false;
    }

    /** 유입 파라미터가 정확히 key=value 인지(부분검색 아님 — 드롭다운에서 고른 값 그대로). */
    private static boolean matchesUtm(Lead l, String key, String value) {
        Map<String, Object> utm = l.getUtm();
        return utm != null && utm.get(key) != null && value.equals(utm.get(key).toString());
    }

    /**
     * 유입 파라미터 facet — 내 활성 리드의 유입 파라미터 키별 값·건수.
     * formId 를 주면 그 폼만(폼별 목록), 없으면 내 모든 폼(통합 인박스).
     *
     * <p>키는 {@link TrackingParams#ALLOWED_KEYS} 로 한정된다(저장 관문과 같은 축) —
     * 옛 데이터에 다른 키가 남아 있어도 드롭다운을 오염시키지 않는다.
     * ⚠️ 지금은 목록·인박스와 같은 메모리 집계다. 리드가 수천 건이 되면
     * JSONB GIN 인덱스 + DB 집계로 옮긴다(목록 필터 전체와 함께).
     */
    @Transactional(readOnly = true)
    public List<UtmFacet> utmFacets(Long ownerId, Long formId) {
        List<Lead> leads;
        if (formId != null) {
            formService.get(ownerId, formId); // 소유권 확인(아니면 404)
            leads = leadRepository.findByFormIdAndDeletedAtIsNullOrderByCreatedAtDesc(formId);
        } else {
            List<Long> formIds = formService.list(ownerId).stream().map(FormSummary::id).toList();
            leads = formIds.isEmpty() ? List.of()
                    : leadRepository.findByFormIdInAndDeletedAtIsNullOrderByCreatedAtDesc(formIds);
        }
        // 키 순서는 ALLOWED_KEYS 고정(자체 3개가 화면에서 항상 같은 자리) — LinkedHashMap 으로 유지.
        Map<String, Map<String, Long>> agg = new LinkedHashMap<>();
        for (String key : TrackingParams.ALLOWED_KEYS) {
            agg.put(key, new LinkedHashMap<>());
        }
        for (Lead l : leads) {
            Map<String, Object> utm = l.getUtm();
            if (utm == null) {
                continue;
            }
            for (String key : TrackingParams.ALLOWED_KEYS) {
                String v = str(utm.get(key));
                if (!v.isBlank()) {
                    agg.get(key).merge(v, 1L, Long::sum);
                }
            }
        }
        List<UtmFacet> out = new ArrayList<>();
        for (Map.Entry<String, Map<String, Long>> e : agg.entrySet()) {
            if (e.getValue().isEmpty()) {
                continue; // 등장한 키만 — 빈 드롭다운을 만들지 않는다
            }
            List<UtmFacet.Value> values = e.getValue().entrySet().stream()
                    .sorted(Map.Entry.<String, Long>comparingByValue().reversed())
                    .map(v -> new UtmFacet.Value(v.getKey(), v.getValue()))
                    .toList();
            out.add(new UtmFacet(e.getKey(), values));
        }
        return out;
    }

    /** 휴지통으로 이동(soft delete). 본인 리드폼의 리드만 K5. */
    @Transactional
    public void softDelete(Long ownerId, Long leadId) {
        Lead lead = lockOwnedLead(ownerId, leadId);
        if (lead.getDeletedAt() == null) {
            if (lead.routeAt() != null && lead.getOutboundScheduledAt() == null) {
                lead.setOutboundWebhookResult(lead.getOutboundTargetId() == null ? "HELD" : "FAILED",
                        null, "휴지통 이동으로 분배가 취소됐습니다.", Instant.now());
            }
            if (!"PENDING".equals(lead.getOutboundWebhookStatus())) lead.scheduleOutbound(null, null);
            lead.setDeletedAt(Instant.now());
        }
    }

    /** 휴지통에서 복원. */
    @Transactional
    public void restore(Long ownerId, Long leadId) {
        requireOwnedLead(ownerId, leadId).setDeletedAt(null);
    }

    /** 영구 삭제(휴지통에서 완전 제거). 되돌릴 수 없음. */
    @Transactional
    public void permanentDelete(Long ownerId, Long leadId) {
        Lead l = lockOwnedLead(ownerId, leadId);
        if ("UNKNOWN".equals(l.getOutboundWebhookStatus()) ||
                (l.getOutboundTargetId() != null && "PENDING".equals(l.getOutboundWebhookStatus()))) {
            throw new InvalidSubmissionException("분배 결과를 확인한 뒤 영구 삭제해주세요.");
        }
        leadRepository.delete(l);
    }

    /**
     * 마케터 열람 표시(V32). 상세를 열었을 때 자동으로, 목록에서 '확인으로 변경'으로 일괄 호출된다.
     *
     * <p>리드 상태는 건드리지 않는다 — 열람과 상태는 별개 축이다(상태는 광고주도 바꾸고, VALID 는 과금 트리거다).
     *
     * @param seen true=확인, false=미확인으로 되돌리기
     * @return 실제로 처리한 건수(내 리드가 아닌 id 는 조용히 건너뛴다 — 부분 성공)
     */
    @Transactional
    public int markSeen(Long ownerId, List<Long> ids, boolean seen) {
        if (ids == null || ids.isEmpty()) {
            return 0;
        }
        Instant now = Instant.now();
        int n = 0;
        for (Long id : ids) {
            try {
                Lead lead = requireOwnedLead(ownerId, id);
                if (seen) {
                    lead.markSeen(now);
                } else {
                    lead.markUnseen();
                }
                n++;
            } catch (NotFoundException ignored) {
                // 내 리드가 아니면 건너뛴다(부분 성공).
            }
        }
        return n;
    }

    private Lead requireOwnedLead(Long ownerId, Long leadId) {
        Lead lead = leadRepository.findById(leadId)
                .orElseThrow(() -> new NotFoundException("리드를 찾을 수 없습니다."));
        formService.get(ownerId, lead.getFormId()); // 소유권 확인(아니면 404)
        return lead;
    }

    @Transactional(readOnly = true)
    public long countByOwner(Long ownerId) {
        return leadRepository.countByOwner(ownerId);
    }

    /** 오늘(KST) 접수된 리드 수 — 대시보드 '신규 리드' 카드(2026-08-08 사용자 요청). */
    @Transactional(readOnly = true)
    public long countTodayByOwner(Long ownerId) {
        return leadRepository.countByOwnerSince(ownerId,
                LocalDate.now(KST).atStartOfDay(KST).toInstant());
    }

    /** '접수 페이스'에서 평상시 평균을 내는 일수(어제부터 거슬러 올라감). */
    static final int PACE_USUAL_DAYS = 7;

    /** 대시보드 '접수 페이스' — 지금 접수량을 어제 이시간·평상시 이시간과 비교(2026-11-04 사용자 요청). */
    @Transactional(readOnly = true)
    public com.leadpot.lead.dto.LeadPaceResponse pace(Long ownerId) {
        java.time.ZonedDateTime now = java.time.ZonedDateTime.now(KST);
        Instant since = now.toLocalDate().minusDays(PACE_USUAL_DAYS).atStartOfDay(KST).toInstant();
        return computePace(leadRepository.findCreatedAtByOwnerSince(ownerId, since), now, PACE_USUAL_DAYS);
    }

    /**
     * 접수 시각 목록으로 페이스 계산(순수 함수 — 테스트용으로 분리).
     * 각 날짜 d 에 대해 [d 00:00, d 의 now 와 같은 시각) 구간 접수를 센다. 오늘은 지금까지(포함).
     */
    static com.leadpot.lead.dto.LeadPaceResponse computePace(List<Instant> createdAts,
            java.time.ZonedDateTime now, int usualDays) {
        java.time.LocalTime cut = now.toLocalTime();
        LocalDate today = now.toLocalDate();
        long[] perDay = new long[usualDays + 1]; // [0]=오늘, [1]=어제, ...
        for (Instant at : createdAts) {
            java.time.ZonedDateTime z = at.atZone(KST);
            long back = ChronoUnit.DAYS.between(z.toLocalDate(), today);
            if (back < 0 || back > usualDays) continue;
            boolean within = back == 0 ? !z.toLocalTime().isAfter(cut) : z.toLocalTime().isBefore(cut);
            if (within) perDay[(int) back]++;
        }
        long sum = 0;
        for (int i = 1; i <= usualDays; i++) sum += perDay[i];
        double usual = Math.round(sum * 10.0 / usualDays) / 10.0;
        String asOf = String.format("%02d:%02d", cut.getHour(), cut.getMinute());
        return new com.leadpot.lead.dto.LeadPaceResponse(perDay[0], perDay[1], usual, usualDays, asOf);
    }

    /** 리드폼별 페이스 계산 입력 한 줄(접수 1건). */
    record FormHit(Long formId, String formName, Instant at) {
    }

    /** 대시보드 '리드폼별 오늘 추이' — 리드폼마다 오늘 접수를 어제·최근 7일과 비교(2026-11-05 사용자 요청). */
    @Transactional(readOnly = true)
    public com.leadpot.lead.dto.FormPaceResponse formPace(Long ownerId) {
        java.time.ZonedDateTime now = java.time.ZonedDateTime.now(KST);
        Instant since = now.toLocalDate().minusDays(PACE_USUAL_DAYS).atStartOfDay(KST).toInstant();
        List<FormHit> hits = new ArrayList<>();
        for (Object[] r : leadRepository.findFormPaceRowsByOwnerSince(ownerId, since)) {
            hits.add(new FormHit((Long) r[0], (String) r[1], (Instant) r[2]));
        }
        return computeFormPace(hits, now, PACE_USUAL_DAYS);
    }

    /**
     * 리드폼별 페이스 계산(순수 함수 — 테스트용으로 분리). 같은 시간대 규칙은 {@link #computePace} 와 같고,
     * 하루 전체 기준(어제 하루·최근 N일 하루 평균)을 더 센다. 오늘 이후(미래 시각) 접수는 무시한다.
     */
    static com.leadpot.lead.dto.FormPaceResponse computeFormPace(List<FormHit> hits,
            java.time.ZonedDateTime now, int usualDays) {
        java.time.LocalTime cut = now.toLocalTime();
        LocalDate today = now.toLocalDate();
        // formId → [0..usualDays] 같은 시간대 누적, [usualDays+1 ..] 하루 전체(인덱스 = usualDays+1+back)
        Map<Long, long[]> counts = new LinkedHashMap<>();
        Map<Long, String> names = new LinkedHashMap<>();
        for (FormHit h : hits) {
            java.time.ZonedDateTime z = h.at().atZone(KST);
            long back = ChronoUnit.DAYS.between(z.toLocalDate(), today);
            if (back < 0 || back > usualDays) continue;
            if (back == 0 && z.toLocalTime().isAfter(cut)) continue;
            long[] c = counts.computeIfAbsent(h.formId(), k -> new long[(usualDays + 1) * 2]);
            names.putIfAbsent(h.formId(), h.formName());
            boolean within = back == 0 || z.toLocalTime().isBefore(cut);
            if (within) c[(int) back]++;
            c[usualDays + 1 + (int) back]++;
        }
        List<com.leadpot.lead.dto.FormPaceResponse.Item> items = new ArrayList<>();
        for (Map.Entry<Long, long[]> e : counts.entrySet()) {
            long[] c = e.getValue();
            long sameSum = 0;
            long fullSum = 0;
            for (int i = 1; i <= usualDays; i++) {
                sameSum += c[i];
                fullSum += c[usualDays + 1 + i];
            }
            items.add(new com.leadpot.lead.dto.FormPaceResponse.Item(e.getKey(), names.get(e.getKey()),
                    c[0], c[1], round1((double) sameSum / usualDays),
                    c[usualDays + 2], round1((double) fullSum / usualDays), fullSum));
        }
        items.sort(java.util.Comparator
                .comparingLong(com.leadpot.lead.dto.FormPaceResponse.Item::today).reversed()
                .thenComparing(java.util.Comparator
                        .comparingDouble(com.leadpot.lead.dto.FormPaceResponse.Item::dailyAvg).reversed())
                .thenComparing(com.leadpot.lead.dto.FormPaceResponse.Item::formId));
        String asOf = String.format("%02d:%02d", cut.getHour(), cut.getMinute());
        return new com.leadpot.lead.dto.FormPaceResponse(asOf, usualDays, items);
    }

    private static double round1(double v) {
        return Math.round(v * 10.0) / 10.0;
    }

    @Transactional(readOnly = true)
    public long countByForm(Long ownerId, Long formId) {
        formService.get(ownerId, formId);
        return leadRepository.countByFormId(formId);
    }

    private static final DateTimeFormatter DT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
            .withZone(ZoneId.of("Asia/Seoul"));

    /**
     * 리드 상태 변경 (본인 리드폼의 리드만 K5). 통합 축(V29) — 권한 규칙·이력·과금은
     * {@link LeadStatusService} 가 처리한다. status=CUSTOM 이면 customStatusId 필수.
     */
    @Transactional
    public void updateStatus(Long ownerId, Long leadId, String status, Long customStatusId) {
        Lead lead = leadRepository.findById(leadId)
                .orElseThrow(() -> new NotFoundException("리드를 찾을 수 없습니다."));
        formService.get(ownerId, lead.getFormId()); // 소유권 확인(아니면 404)
        leadStatusService.changeByMarketer(ownerId, lead, status, customStatusId);
    }

    /**
     * 일괄 상태변경(U2). 내 것이 아닌 id 는 건너뛴다(부분 성공). 실제 변경 건수를 돌려준다.
     * AS 처리 대기 등으로 바꿀 수 없는 리드도 건너뛴다 — 일괄 처리에서 한 건 때문에 전체가 막히면 안 된다.
     */
    @Transactional
    public int bulkUpdateStatus(Long ownerId, List<Long> ids, String status, Long customStatusId) {
        if (!LeadStatuses.MARKETER_SETTABLE.contains(status)) {
            throw new InvalidSubmissionException("상태 값이 올바르지 않습니다.");
        }
        if (ids == null || ids.isEmpty()) {
            return 0;
        }
        int n = 0;
        for (Long id : ids) {
            try {
                updateStatus(ownerId, id, status, customStatusId);
                n++;
            } catch (NotFoundException | InvalidSubmissionException ignored) {
                // 내 리드가 아니거나(404) 규칙상 못 바꾸는 리드(AS 대기)는 조용히 건너뛴다(부분 성공).
            }
        }
        return n;
    }

    /** 일괄 복원(2026-08-08, 휴지통 전체선택). 내 것이 아닌 id 는 건너뛴다. */
    @Transactional
    public int bulkRestore(Long ownerId, List<Long> ids) {
        if (ids == null || ids.isEmpty()) {
            return 0;
        }
        int n = 0;
        for (Long id : ids) {
            try {
                restore(ownerId, id);
                n++;
            } catch (NotFoundException ignored) {
                // 내 리드가 아니면 건너뛴다(부분 성공).
            }
        }
        return n;
    }

    /** 일괄 영구 삭제(휴지통 전용, 되돌릴 수 없음). 내 것이 아닌 id 는 건너뛴다. */
    @Transactional
    public int bulkPermanentDelete(Long ownerId, List<Long> ids) {
        if (ids == null || ids.isEmpty()) {
            return 0;
        }
        int n = 0;
        for (Long id : ids) {
            try {
                permanentDelete(ownerId, id);
                n++;
            } catch (NotFoundException ignored) {
                // 내 리드가 아니면 건너뛴다(부분 성공).
            }
        }
        return n;
    }

    /** 일괄 휴지통 이동(U2). 내 것이 아닌 id 는 건너뛴다. 실제 처리 건수를 돌려준다. */
    @Transactional
    public int bulkSoftDelete(Long ownerId, List<Long> ids) {
        if (ids == null || ids.isEmpty()) {
            return 0;
        }
        int n = 0;
        for (Long id : ids) {
            try {
                softDelete(ownerId, id);
                n++;
            } catch (NotFoundException ignored) {
                // 내 리드가 아니면 건너뛴다.
            }
        }
        return n;
    }

    /**
     * 일괄 분야 지정/해제(V35). category 가 비어 있으면 해제(null).
     * 과거 리드에 분야를 소급하는 유일한 경로다 — 접수 도장은 접수 이후분에만 찍히므로,
     * 옛 리드는 마케터가 인박스에서 골라 명시적으로 지정한다. 내 것이 아닌 id 는 건너뛴다.
     */
    @Transactional
    public int bulkUpdateCategory(Long ownerId, List<Long> ids, String category) {
        if (ids == null || ids.isEmpty()) {
            return 0;
        }
        int n = 0;
        for (Long id : ids) {
            try {
                Lead lead = requireOwnedLead(ownerId, id);
                lead.setCategory(category); // setter 가 빈 값 → null 처리
                n++;
            } catch (NotFoundException ignored) {
                // 내 리드가 아니면 건너뛴다(K5).
            }
        }
        return n;
    }

    // ---------- AS 요청(V30, 마케터) ----------

    /** 이 리드의 AS 이력(본인 리드폼만). */
    @Transactional(readOnly = true)
    public List<com.leadpot.lead.dto.LeadAsRequestResponse> asHistory(Long ownerId, Long leadId) {
        requireOwnedLead(ownerId, leadId);
        return asRequestService.history(leadId);
    }

    /** AS 해소(본인 리드폼만). 인정 → 무효(환급) / 거부 → 유효 확정. */
    @Transactional
    public com.leadpot.lead.dto.LeadAsRequestResponse resolveAs(Long ownerId, Long leadId,
            boolean accept, String note) {
        Lead lead = requireOwnedLead(ownerId, leadId);
        return asRequestService.resolve(ownerId, lead, accept, note);
    }

    // ---------- 리드 상세 / 메모(이력) / 태그 (본인 리드폼만 K5) ----------

    /** 리드 단건 상세(본인 리드폼만). */
    @Transactional(readOnly = true)
    public LeadResponse getOne(Long ownerId, Long leadId) {
        return LeadResponse.from(requireOwnedLead(ownerId, leadId));
    }

    /** 선택한 리드 전체를 검증한 뒤 구간을 나누고 각 구간에서 무작위 시각을 하나씩 뽑는다. */
    @Transactional
    public int scheduleRandomOutbound(Long ownerId, Long formId, List<Long> ids, Instant start, Instant end) {
        formService.get(ownerId, formId);
        if (ids == null || ids.isEmpty() || ids.size() > OUTBOUND_BULK_MAX || ids.stream().anyMatch(java.util.Objects::isNull)) {
            throw new InvalidSubmissionException("예약할 리드를 1~1000건 선택해주세요.");
        }
        Instant now = Instant.now();
        if (start == null || end == null || !end.isAfter(start) || !end.isAfter(now)
                || start.isBefore(now.truncatedTo(ChronoUnit.MINUTES)) || end.getEpochSecond() > 253402300799L) {
            throw new InvalidSubmissionException("시작은 현재 분부터, 종료는 시작과 현재 시각 이후로 지정해주세요.");
        }
        Form form = formService.getEntity(formId);
        String hash = scheduleHash(form);
        List<Lead> rows = leadRepository.lockOutboundSelection(formId, ids);
        if (rows.size() != ids.size() || rows.stream().anyMatch(l -> "PENDING".equals(l.getOutboundWebhookStatus()))) {
            throw new InvalidSubmissionException("선택한 리드에 전송 중이거나 예약할 수 없는 건이 있습니다.");
        }
        long first = Math.max(start.toEpochMilli(), Instant.now().toEpochMilli());
        // 마지막 조회 주기와 전송 준비 시간을 남겨 종료 직전 배정으로 인한 누락을 피한다.
        long span = end.toEpochMilli() - first - 3000;
        if (span < rows.size()) throw new InvalidSubmissionException("전송 시간대를 더 넓게 지정해주세요.");
        java.util.Collections.shuffle(rows);
        for (int i = 0; i < rows.size(); i++) {
            long at = java.util.concurrent.ThreadLocalRandom.current().nextLong(
                    first + span * i / rows.size(), first + span * (i + 1) / rows.size());
            var row = rows.get(i);
            OutboundRouter.checkTarget(form, row, null);
            row.scheduleOutbound(Instant.ofEpochMilli(at), hash, end);
            if (OutboundTarget.routing(form)) row.queueRoute(row.getOutboundScheduledAt(), hash, null);
        }
        return rows.size();
    }

    private String scheduleHash(Form form) {
        if (!OutboundTarget.routing(form)) return outboundWebhookService.targetHash(form);
        if (!OutboundTarget.active(form)) throw new InvalidSubmissionException("순차 분배가 꺼져 있습니다.");
        return OutboundTarget.routingHash(form);
    }

    private Lead lockOwnedLead(Long ownerId, Long leadId) {
        Lead lead = leadRepository.lockForOutbound(leadId)
                .orElseThrow(() -> new NotFoundException("리드를 찾을 수 없습니다."));
        formService.get(ownerId, lead.getFormId());
        return lead;
    }

    @Transactional
    public LeadResponse scheduleOutbound(Long ownerId, Long leadId, Instant at) {
        Lead lead = lockOwnedLead(ownerId, leadId);
        if (lead.getDeletedAt() != null || "PENDING".equals(lead.getOutboundWebhookStatus())) {
            throw new InvalidSubmissionException("휴지통에 있거나 전송 중인 리드는 예약할 수 없습니다.");
        }
        if (at == null) {
            if (lead.getOutboundScheduledAt() == null) throw new InvalidSubmissionException("취소할 예약이 없습니다.");
            lead.scheduleOutbound(null, null);
        } else {
            if (!at.isAfter(Instant.now()) || at.getEpochSecond() > 253402300799L) throw new InvalidSubmissionException("현재보다 이후 시각을 선택해주세요.");
            Form form = formService.getEntity(lead.getFormId());
            OutboundRouter.checkTarget(form, lead, null);
            String hash = scheduleHash(form);
            lead.scheduleOutbound(at, hash);
            if (OutboundTarget.routing(form)) lead.queueRoute(at, hash, null);
        }
        return LeadResponse.from(lead);
    }

    /**
     * 아웃바운드 웹훅 재시도(본인 리드폼만) — 그 자리에서 다시 호출하고 결과를 반영해 즉시 돌려준다.
     * 연동이 꺼져 있으면 {@link com.leadpot.common.error.InvalidSubmissionException}(400).
     */
    @Transactional
    public LeadResponse retryOutboundWebhook(Long ownerId, Long leadId) {
        return retryOutboundWebhook(ownerId, leadId, null);
    }

    @Transactional
    public LeadResponse retryOutboundWebhook(Long ownerId, Long leadId, String targetId) {
        Lead lead = lockOwnedLead(ownerId, leadId);
        if (lead.getOutboundScheduledAt() != null) {
            throw new InvalidSubmissionException("예약이 있습니다. 즉시 전송하려면 먼저 예약을 취소해주세요.");
        }
        Form form = formService.getEntity(lead.getFormId());
        OutboundRouter.checkTarget(form, lead, targetId);
        if (OutboundTarget.routing(form)) {
            if (lead.getDeletedAt() != null) throw new InvalidSubmissionException("휴지통의 리드는 전송할 수 없습니다.");
            // 마감된 업체에 재전송을 눌러도 기존 성공 기록을 대기/실패로 덮지 않는다. 실제 선점 때도 다시 검사한다.
            String destination = targetId != null ? targetId : lead.getOutboundTargetId();
            if ("SUCCESS".equals(lead.getOutboundWebhookStatus()) &&
                    outboundRouter.progress(ownerId, form.getId()).targets().stream().noneMatch(t ->
                            t.id().equals(destination) && "ACTIVE".equals(t.state()))) {
                throw new InvalidSubmissionException("전송할 업체의 한도와 재개 상태를 확인해주세요.");
            }
            lead.queueRoute(Instant.now(), OutboundTarget.routingHash(form), targetId);
            return LeadResponse.from(lead);
        }
        com.leadpot.integration.OutboundWebhookService.Result r = outboundWebhookService.retry(form, lead);
        if (r.blocked()) throw new InvalidSubmissionException(r.body());
        lead.setOutboundWebhookResult(r.success() ? "SUCCESS" : "FAILED", r.code(), r.body(), java.time.Instant.now());
        return LeadResponse.from(lead);
    }

    /** 전달 실패·보류 확인 여부만 변경한다. 재전송과 동시에 처리되면 최신 상태를 검사한다. */
    @Transactional
    public LeadResponse ackOutboundWebhook(Long ownerId, Long leadId, boolean ack) {
        Lead lead = lockOwnedLead(ownerId, leadId);
        if (!lead.canAcknowledgeOutbound()) {
            throw new InvalidSubmissionException("전달 실패 또는 분배 보류 건만 확인 처리할 수 있습니다.");
        }
        if (ack != (lead.getOutboundWebhookAckedAt() != null)) {
            lead.setOutboundWebhookAckedAt(ack ? Instant.now() : null);
        }
        return LeadResponse.from(lead);
    }

    /** 성공 결과는 유지하고 확인이 필요한지 여부만 변경한다. */
    @Transactional
    public LeadResponse reviewOutboundWebhook(Long ownerId, Long leadId, boolean review) {
        Lead lead = requireOwnedLead(ownerId, leadId);
        if (!"SUCCESS".equals(lead.getOutboundWebhookStatus())) {
            throw new com.leadpot.common.error.InvalidSubmissionException("전달 성공 건만 미확인으로 처리할 수 있습니다.");
        }
        if (review != (lead.getOutboundWebhookReviewAt() != null)) {
            lead.setOutboundWebhookReviewAt(review ? java.time.Instant.now() : null);
        }
        return LeadResponse.from(lead);
    }

    /** 미전송 일괄 전송 한 번에 큐에 넣는 최대 건수 — 넘으면 남은 건수를 알려 주고 다시 누르게 한다. */
    static final int OUTBOUND_BULK_MAX = 1000;

    /** 외부 API 전달 '미전송' 리드 수(본인 리드폼만). from/to 는 KST 날짜(yyyy-MM-dd), 비우면 제한 없음. */
    @Transactional(readOnly = true)
    public com.leadpot.lead.dto.OutboundUnsentResponse countOutboundUnsent(Long ownerId, Long formId, String from, String to) {
        formService.get(ownerId, formId); // 소유권 확인(아니면 404)
        Instant[] range = unsentRange(from, to);
        long n = leadRepository.countOutboundUnsent(formId, range[0], range[1]);
        return new com.leadpot.lead.dto.OutboundUnsentResponse(n, 0, n);
    }

    /**
     * 외부 API 전달 연동을 켜기 전에 들어온(한 번도 전송 안 된) 리드를 지금 일괄 전송한다(본인 리드폼만).
     * 실제 호출은 커밋 후 비동기로 한 건씩 — 응답은 큐에 넣은 건수와 남은 미전송 건수다.
     */
    @Transactional
    public com.leadpot.lead.dto.OutboundUnsentResponse sendOutboundUnsent(Long ownerId, Long formId, String from, String to) {
        formService.get(ownerId, formId); // 소유권 확인(아니면 404)
        Form form = formService.getEntity(formId);
        Instant[] range = unsentRange(from, to);
        List<Lead> targets = leadRepository.findOutboundUnsent(formId, range[0], range[1],
                org.springframework.data.domain.PageRequest.of(0, OUTBOUND_BULK_MAX));
        int queued;
        if (OutboundTarget.routing(form)) {
            String hash = scheduleHash(form);
            Instant when = Instant.now();
            for (Lead row : targets) {
                OutboundRouter.checkEligible(form, row);
                row.queueRoute(when, hash, null);
                when = when.plusNanos(1000);
            }
            queued = targets.size();
        } else {
            queued = outboundWebhookService.dispatchBulk(form, targets);
        }
        long total = leadRepository.countOutboundUnsent(formId, range[0], range[1]); // flush 후 PENDING 은 빠진다
        return new com.leadpot.lead.dto.OutboundUnsentResponse(queued + total, queued, total);
    }

    private static Instant[] unsentRange(String from, String to) {
        Instant f;
        Instant t;
        try {
            f = startOfDay(from);
            t = endOfDay(to);
        } catch (java.time.format.DateTimeParseException e) {
            throw new com.leadpot.common.error.InvalidSubmissionException("날짜 형식이 올바르지 않습니다.");
        }
        if (f == null) {
            f = Instant.EPOCH;
        }
        if (t == null) {
            t = Instant.parse("9999-01-01T00:00:00Z");
        }
        if (!f.isBefore(t)) {
            throw new com.leadpot.common.error.InvalidSubmissionException("시작일이 종료일보다 늦습니다.");
        }
        return new Instant[] {f, t};
    }

    /** 리드 메모/이력 목록(오래된 순). 작성자 역할(마케터/광고주)을 함께 내려 화면이 표기한다. */
    @Transactional(readOnly = true)
    public List<LeadNoteResponse> listNotes(Long ownerId, Long leadId) {
        requireOwnedLead(ownerId, leadId);
        List<LeadNote> notes = leadNoteRepository.findByLeadIdOrderByCreatedAtAsc(leadId);
        Map<Long, String> roles = authorRoles(notes);
        return notes.stream()
                .map(n -> LeadNoteResponse.from(n, n.getOwnerId() == null ? null : roles.get(n.getOwnerId())))
                .toList();
    }

    /** 작성자 id → 역할 일괄 조회(메모마다 왕복하지 않는다 — DB 가 원격). */
    private Map<Long, String> authorRoles(List<LeadNote> notes) {
        java.util.Set<Long> ids = new java.util.HashSet<>();
        for (LeadNote n : notes) {
            if (n.getOwnerId() != null) {
                ids.add(n.getOwnerId());
            }
        }
        Map<Long, String> out = new LinkedHashMap<>();
        if (!ids.isEmpty()) {
            userRepository.findAllById(ids).forEach(u -> out.put(u.getId(),
                    u.getRole() == com.leadpot.auth.Role.ADVERTISER ? "ADVERTISER" : "MARKETER"));
        }
        return out;
    }

    /**
     * 사용자 메모 추가. {@code shared}=true 면 <b>광고주메모</b>(광고주와 공유·양쪽 작성 가능),
     * false 면 <b>마케터메모</b>(마케터만 열람) — 2026-08-08 사용자 확정 구분.
     */
    @Transactional
    public LeadNoteResponse addNote(Long ownerId, Long leadId, String body, boolean shared) {
        requireOwnedLead(ownerId, leadId);
        String text = body == null ? "" : body.trim();
        if (text.isEmpty()) {
            throw new InvalidSubmissionException("메모 내용을 입력해주세요.");
        }
        LeadNote note = leadNoteRepository.save(new LeadNote(leadId, ownerId, LeadNote.KIND_MEMO, text,
                shared ? LeadNote.VISIBILITY_ALL : LeadNote.VISIBILITY_MARKETER_ONLY));
        return LeadNoteResponse.from(note, "MARKETER");
    }

    /** 메모 삭제(사용자 메모만 삭제 가능, 자동 이력(SYSTEM)은 보존). */
    @Transactional
    public void deleteNote(Long ownerId, Long leadId, Long noteId) {
        requireOwnedLead(ownerId, leadId);
        LeadNote note = leadNoteRepository.findById(noteId)
                .orElseThrow(() -> new NotFoundException("메모를 찾을 수 없습니다."));
        if (!leadId.equals(note.getLeadId()) || !ownerId.equals(note.getOwnerId())) {
            throw new NotFoundException("메모를 찾을 수 없습니다.");
        }
        if (LeadNote.KIND_SYSTEM.equals(note.getKind())) {
            throw new InvalidSubmissionException("자동 이력은 삭제할 수 없습니다.");
        }
        leadNoteRepository.delete(note);
    }

    /** 리드 태그 교체(공백 제거·중복 제거, 최대 20개·각 40자). */
    @Transactional
    public LeadResponse updateTags(Long ownerId, Long leadId, List<String> tags) {
        Lead lead = requireOwnedLead(ownerId, leadId);
        List<String> cleaned = new java.util.ArrayList<>();
        if (tags != null) {
            for (String t : tags) {
                String v = t == null ? "" : t.trim();
                if (!v.isEmpty() && !cleaned.contains(v)) {
                    cleaned.add(cut(v, 40));
                }
                if (cleaned.size() >= 20) {
                    break;
                }
            }
        }
        lead.setTags(cleaned.isEmpty() ? null : cleaned);
        return LeadResponse.from(lead);
    }

    // 방문자정보 등 고정 컬럼(답변 컬럼은 이 사이에 리드폼 순서대로 들어감).
    private static final List<String> META_HEAD = List.of("접수일시", "상태");
    private static final List<String> META_TAIL = List.of("기기", "OS", "브라우저", "IP", "유입경로", "UTM");

    /** 내보내기 가능한 전체 컬럼(순서: 접수일시·상태 → 답변항목 → 방문자정보). 컬럼 선택 UI용. */
    @Transactional(readOnly = true)
    public List<String> exportColumns(Long ownerId, Long formId) {
        FormResponse form = formService.get(ownerId, formId); // 소유권 확인
        return concat(META_HEAD, exportColumnLabels(form), META_TAIL);
    }

    /**
     * 리드 내보내기용 표(0행=헤더). selected 가 비면 전체 컬럼, 아니면 그 컬럼만(원 순서 유지).
     * ids 가 비면 전체 리드, 아니면 그 리드만(본인 리드폼 범위 내 · 화면 필터 반영).
     */
    @Transactional(readOnly = true)
    public List<List<String>> exportMatrix(Long ownerId, Long formId, List<String> selected, List<Long> ids) {
        FormResponse form = formService.get(ownerId, formId); // 소유권 확인
        List<String> answerCols = exportColumnLabels(form);
        List<String> all = concat(META_HEAD, answerCols, META_TAIL);
        List<String> cols = (selected == null || selected.isEmpty())
                ? all
                : all.stream().filter(selected::contains).toList(); // 선택된 것만, 원래 순서 유지
        if (cols.isEmpty()) {
            cols = all; // 유효 컬럼이 하나도 없으면 전체로 폴백
        }
        Set<Long> idSet = (ids == null || ids.isEmpty()) ? null : new java.util.HashSet<>(ids);

        List<List<String>> matrix = new java.util.ArrayList<>();
        matrix.add(new java.util.ArrayList<>(cols)); // 헤더
        for (Lead l : leadRepository.findByFormIdAndDeletedAtIsNullOrderByCreatedAtDesc(formId)) {
            if (idSet != null && !idSet.contains(l.getId())) {
                continue; // 선택된 리드만
            }
            Map<String, String> vals = leadValues(l, answerCols, customNameOf(l));
            List<String> cells = new java.util.ArrayList<>(cols.size());
            for (String col : cols) {
                cells.add(vals.getOrDefault(col, ""));
            }
            matrix.add(cells);
        }
        return matrix;
    }

    /** 리드의 커스텀 상태 이름(없으면 null). CSV 상태 컬럼용. */
    private String customNameOf(Lead l) {
        if (!LeadStatuses.CUSTOM.equals(l.getStatus()) || l.getCustomStatusId() == null) {
            return null;
        }
        return customStatusRepository.findById(l.getCustomStatusId())
                .map(CustomLeadStatus::getName).orElse(null);
    }

    /** 한 리드의 전체 컬럼값 맵(컬럼명 → 값). */
    private static Map<String, String> leadValues(Lead l, List<String> answerCols, String customName) {
        Map<String, String> ans = new LinkedHashMap<>();
        if (l.getAnswers() != null) {
            for (Map<String, Object> a : l.getAnswers()) {
                ans.put(str(a.get("label")), str(a.get("value")));
            }
        }
        Map<String, String> m = new LinkedHashMap<>();
        m.put("접수일시", l.getCreatedAt() != null ? DT.format(l.getCreatedAt()) : "");
        m.put("상태", LeadStatuses.label(l.getStatus(), customName));
        for (String col : answerCols) {
            m.put(col, ans.getOrDefault(col, ""));
        }
        m.put("기기", nn(l.getDevice()));
        m.put("OS", nn(l.getOs()));
        m.put("브라우저", nn(l.getBrowser()));
        m.put("IP", nn(l.getSubmitterIp()));
        m.put("유입경로", nn(l.getReferer()));
        m.put("UTM", utmStr(l.getUtm()));
        return m;
    }

    /** 리드를 CSV 문자열로(선택 컬럼·선택 리드, 생략 시 전체). */
    @Transactional(readOnly = true)
    public String exportCsv(Long ownerId, Long formId, List<String> selected, List<Long> ids) {
        StringBuilder sb = new StringBuilder();
        for (List<String> r : exportMatrix(ownerId, formId, selected, ids)) {
            sb.append(row(r));
        }
        return sb.toString();
    }

    /** 가져오기 양식의 컬럼(라벨) 목록 — 본인 리드폼만. */
    @Transactional(readOnly = true)
    public List<String> templateColumns(Long ownerId, Long formId) {
        return answerColumnLabels(formService.get(ownerId, formId));
    }

    /** FIELD 라벨 / CHOICE 질문을 순서대로(중복 제거). 가져오기 양식도 이걸 쓴다(계산 결과는 제외). */
    private static List<String> answerColumnLabels(FormResponse form) {
        return form.blocks().stream()
                .filter(b -> b.blockType() == com.leadpot.form.BlockType.FIELD
                        || b.blockType() == com.leadpot.form.BlockType.CHOICE)
                .map(LeadService::columnLabel)
                .filter(s -> !s.isBlank())
                .distinct()
                .toList();
    }

    /**
     * 내보내기용 답변 컬럼 = 입력 항목 + <b>계산기 결과</b>.
     *
     * <p>계산기(CALC) 블록은 입력 항목이 아니지만 리드 answers 에 결과를 남긴다
     * (`예상 탕감액` 등, fieldType=calc). 그 항목명은 계산기 정의가 프론트에 있어 서버가 알 수 없으므로
     * 저장 시 블록 content 의 {@code outputLabels} 로 함께 받아 둔다.
     *
     * <p>가져오기(importRows)에는 넣지 않는다 — 계산 결과는 사람이 채워 넣는 값이 아니다.
     */
    private static List<String> exportColumnLabels(FormResponse form) {
        List<String> out = new ArrayList<>(answerColumnLabels(form));
        for (FormBlockDto b : form.blocks()) {
            if (b.blockType() != com.leadpot.form.BlockType.CALC || b.content() == null) {
                continue;
            }
            Object labels = b.content().get("outputLabels");
            if (!(labels instanceof List<?> list)) {
                continue;
            }
            for (Object o : list) {
                String label = str(o);
                if (!label.isBlank() && !out.contains(label)) {
                    out.add(label);
                }
            }
        }
        return out;
    }

    /** 가져오기/수기등록 공용: 리드폼 항목 라벨별 입력형·필수여부·varKey. */
    private record ColumnMeta(List<String> cols, Map<String, String> typeByLabel,
            Map<String, Boolean> requiredByLabel, Map<String, String> varKeyByLabel) {
    }

    private static ColumnMeta columnMeta(FormResponse form) {
        List<String> cols = answerColumnLabels(form);
        Map<String, String> typeByLabel = new LinkedHashMap<>();
        Map<String, Boolean> requiredByLabel = new LinkedHashMap<>();
        Map<String, String> varKeyByLabel = new LinkedHashMap<>();
        for (FormBlockDto b : form.blocks()) {
            String label = columnLabel(b);
            if (label.isBlank()) {
                continue;
            }
            if (b.varKey() != null) {
                varKeyByLabel.putIfAbsent(label, b.varKey());
            }
            if (b.blockType() == com.leadpot.form.BlockType.FIELD) {
                typeByLabel.put(label, b.fieldType() == null ? "text" : b.fieldType());
                requiredByLabel.put(label, Boolean.TRUE.equals(b.required()));
            } else if (b.blockType() == com.leadpot.form.BlockType.CHOICE) {
                Object at = b.content() == null ? null : b.content().get("answerType");
                if (at == null && b.content() != null) {
                    at = b.content().get("selectType");
                }
                typeByLabel.put(label, at == null ? "text" : at.toString());
                requiredByLabel.put(label, b.content() != null && Boolean.TRUE.equals(b.content().get("required")));
            }
        }
        return new ColumnMeta(cols, typeByLabel, requiredByLabel, varKeyByLabel);
    }

    /** 한 행(라벨→값)을 answers 목록으로 변환. 필수·형식 위반이면 {@link InvalidSubmissionException}. */
    private List<Map<String, Object>> buildAnswers(ColumnMeta meta, Map<String, String> row) {
        List<Map<String, Object>> answers = new java.util.ArrayList<>();
        for (String c : meta.cols()) {
            String v = str(row.get(c)).trim();
            if (Boolean.TRUE.equals(meta.requiredByLabel().get(c)) && v.isBlank()) {
                throw new InvalidSubmissionException("'" + c + "' 필수 항목이 비어 있습니다.");
            }
            checkFormat(meta.typeByLabel().getOrDefault(c, "text"), v, c);
            Map<String, Object> a = new LinkedHashMap<>();
            a.put("label", c);
            a.put("fieldType", meta.typeByLabel().getOrDefault(c, "text"));
            a.put("value", v);
            if (meta.varKeyByLabel().get(c) != null) {
                a.put("varKey", meta.varKeyByLabel().get(c));
            }
            answers.add(a);
        }
        return answers;
    }

    /** 엑셀/CSV 행 목록을 리드로 일괄 등록(본인 리드폼만 K5). 행별 검증 실패는 건너뛰고 사유 수집. */
    @Transactional
    public ImportResult importRows(Long ownerId, Long formId, List<Map<String, String>> rows) {
        FormResponse form = formService.get(ownerId, formId); // 소유권 확인(아니면 404)
        ColumnMeta meta = columnMeta(form);

        int created = 0;
        List<String> errors = new java.util.ArrayList<>();
        int rownum = 1; // 헤더가 1행, 데이터는 2행부터
        for (Map<String, String> row : rows) {
            rownum++;
            boolean allEmpty = meta.cols().stream().allMatch(c -> str(row.get(c)).isBlank());
            if (allEmpty) {
                continue;
            }
            try {
                List<Map<String, Object>> answers = buildAnswers(meta, row);
                Lead lead = new Lead();
                lead.setFormId(formId);
                lead.setAnswers(answers);
                // 상태는 엔티티 기본값(NEW)
                lead.setPhoneVerified(false);
                lead.setCategory(form.category()); // 분야 도장(V35) — 접수와 같은 규칙
                lead.setLeadValue(com.leadpot.form.LeadValues.of(form.settingsConfig())); // 가치 도장(V44)
                lead.setGroupTag("import");
                leadRepository.save(lead);
                created++;
            } catch (InvalidSubmissionException e) {
                errors.add("행 " + rownum + ": " + e.getMessage());
            }
        }
        return new ImportResult(created, errors.size(), errors);
    }

    /**
     * 수기 등록(K7) — 마케터가 리드 조회 화면에서 항목을 직접 입력해 리드 1건을 추가한다.
     * 실제 접수({@link #submit})와 달리 <b>알림(마케터·광고주)을 보내지 않는다</b> — 사용자 요구사항.
     */
    @Transactional
    public LeadResponse manualCreate(Long ownerId, Long formId, Map<String, String> answersByLabel,
            ManualLeadRequest.SystemValues systemValues) {
        FormResponse form = formService.get(ownerId, formId); // 소유권 확인(아니면 404)
        ColumnMeta meta = columnMeta(form);
        List<Map<String, Object>> answers = buildAnswers(meta, answersByLabel == null ? Map.of() : answersByLabel);
        Lead lead = new Lead();
        lead.setFormId(formId);
        lead.setAnswers(answers);
        lead.setPhoneVerified(false);
        lead.setCategory(form.category()); // 분야 도장(V35) — 접수와 같은 규칙
        lead.setLeadValue(com.leadpot.form.LeadValues.of(form.settingsConfig())); // 가치 도장(V44)
        lead.setGroupTag("manual");
        if (systemValues != null) applyManualSystemValues(lead, systemValues);
        leadRepository.save(lead);
        return LeadResponse.from(lead);
    }

    private static void applyUserAgent(Lead lead, String ua) {
        lead.setUserAgent(cut(ua, 1024));
        lead.setDevice(UserAgentParser.device(ua));
        lead.setOs(UserAgentParser.os(ua));
        lead.setBrowser(UserAgentParser.browser(ua));
    }

    private static void applyManualSystemValues(Lead lead, ManualLeadRequest.SystemValues values) {
        String ip = str(values.ip()).strip();
        if (!ip.isEmpty()) {
            // 차단 설정과 달리 단일 주소만 허용한다. IPv4 축약 표기도 제외한다.
            if (ip.length() > 64 || (!ip.contains(":") && !ip.matches("[0-9]{1,3}([.][0-9]{1,3}){3}"))
                    || ip.contains("/") || !IpMatcher.isValid(ip)) {
                throw new InvalidSubmissionException("접속 IP는 IPv4 또는 IPv6 주소로 입력해주세요.");
            }
            lead.setSubmitterIp(ip);
        }
        String submittedAt = str(values.submittedAt()).strip();
        if (!submittedAt.isEmpty()) {
            try {
                LocalDateTime time = LocalDateTime.parse(submittedAt);
                if (time.getYear() < 1 || time.getYear() > 9999) {
                    throw new InvalidSubmissionException("접수 연도를 확인해주세요.");
                }
                lead.setManualSubmittedAt(time.atZone(KST).toInstant());
            } catch (DateTimeParseException e) {
                throw new InvalidSubmissionException("접수 시각을 한국 시간으로 입력해주세요.");
            }
        }
        String ua = str(values.userAgent()).strip();
        if (!ua.isEmpty()) {
            if (ua.length() > 1024 || ua.chars().anyMatch(Character::isISOControl)) {
                throw new InvalidSubmissionException("User-Agent는 1,024자 이내의 한 줄로 입력해주세요.");
            }
            applyUserAgent(lead, ua);
        }
        String referer = str(values.referer()).strip();
        if (!referer.isEmpty()) {
            if (referer.length() > 1024 || !isHttpReferer(referer)) {
                throw new InvalidSubmissionException("유입 경로는 http:// 또는 https://로 시작하는 1,024자 이내의 주소를 입력해주세요.");
            }
            lead.setReferer(referer);
        }
    }

    // 리드 상세에서 유입 경로가 클릭 가능한 링크로 표시된다.
    private static boolean isHttpReferer(String value) {
        try {
            URI url = URI.create(value);
            return url.getHost() != null && ("https".equalsIgnoreCase(url.getScheme())
                    || "http".equalsIgnoreCase(url.getScheme()));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    /**
     * 리드 답변 수정(2026-12-08, 사용자 요청) — 마케터가 리드 상세에서 이름·연락처·선택 항목 등을 고친다.
     * body 는 라벨→값(수기 등록과 같은 모양). 본인 리드폼만.
     *
     * <ul>
     * <li>지금 리드폼에 있는 항목은 수기 등록과 같은 규칙(필수·형식)으로 검사한다.
     * <li>접수 뒤 폼에서 지워진 항목도 리드에 남아 있으면 고칠 수 있다(형식 검사 없이 글자 그대로).
     * <li>계산기 결과(fieldType=calc)는 사람이 고치는 값이 아니므로 바꾸지 않는다.
     * <li>접수 뒤 폼에 새로 생긴 항목은 값을 넣었을 때만 덧붙인다.
     * <li>바뀐 내용은 마케터 전용 자동 이력(SYSTEM)에 '항목: 전 → 후'로 남긴다.
     * <li>연락처(tel) 값이 바뀌면 '휴대폰 인증' 표시를 끈다 — 인증은 접수 때 번호에 대한 것이다.
     * <li>구글시트·외부 API 로는 다시 보내지 않는다(사용자 결정).
     * </ul>
     */
    @Transactional
    public LeadResponse updateAnswers(Long ownerId, Long leadId, Map<String, String> valuesByLabel) {
        Lead lead = requireOwnedLead(ownerId, leadId);
        if (lead.getDeletedAt() != null) {
            throw new InvalidSubmissionException("휴지통에 있는 리드는 수정할 수 없습니다. 먼저 복원해주세요.");
        }
        Map<String, String> in = valuesByLabel == null ? Map.of() : valuesByLabel;
        ColumnMeta meta = columnMeta(formService.get(ownerId, lead.getFormId()));

        List<Map<String, Object>> next = new ArrayList<>();
        List<String> changes = new ArrayList<>();
        java.util.Set<String> seen = new java.util.HashSet<>();
        boolean telChanged = false;
        for (Map<String, Object> a : lead.getAnswers() == null ? List.<Map<String, Object>>of() : lead.getAnswers()) {
            String label = str(a.get("label"));
            Map<String, Object> copy = new LinkedHashMap<>(a);
            next.add(copy);
            if (label.isBlank() || !seen.add(label) || "calc".equals(str(a.get("fieldType")))
                    || !in.containsKey(label)) {
                continue;
            }
            String type = meta.cols().contains(label)
                    ? meta.typeByLabel().getOrDefault(label, "text")
                    : str(a.get("fieldType"));
            String v = validatedEdit(meta, label, type, in.get(label));
            String before = str(a.get("value"));
            if (!v.equals(before)) {
                copy.put("value", v);
                // 접수 때 값에서 떼어 둔 조각(주소·상세주소·주소 조각·라디오 묶음 답)은 고친 값과 어긋나므로 지운다 —
                // 외부 API 재전송은 이 키가 없으면 value 로 대신한다(옛 리드와 같은 경로).
                copy.keySet().removeAll(DERIVED_ANSWER_KEYS);
                changes.add(label + ": " + shown(before) + " → " + shown(v));
                telChanged |= "tel".equals(type);
            }
        }
        // 접수 뒤 폼에 추가된 항목 — 값을 넣었을 때만 덧붙인다(폼 순서대로).
        for (String c : meta.cols()) {
            if (seen.contains(c)) {
                continue;
            }
            String type = meta.typeByLabel().getOrDefault(c, "text");
            String v = validatedEdit(meta, c, type, in.get(c));
            if (v.isBlank()) {
                continue;
            }
            Map<String, Object> a = new LinkedHashMap<>();
            a.put("label", c);
            a.put("fieldType", type);
            a.put("value", v);
            if (meta.varKeyByLabel().get(c) != null) {
                a.put("varKey", meta.varKeyByLabel().get(c));
            }
            next.add(a);
            changes.add(c + ": " + shown("") + " → " + shown(v));
            telChanged |= "tel".equals(type);
        }

        if (changes.isEmpty()) {
            return LeadResponse.from(lead);
        }
        lead.setAnswers(next);
        if (telChanged) {
            lead.setPhoneVerified(false);
        }
        leadNoteRepository.save(new LeadNote(lead.getId(), ownerId, LeadNote.KIND_SYSTEM,
                "리드 수정\n" + String.join("\n", changes)));
        return LeadResponse.from(lead);
    }

    /** 답변 값에서 파생된 키 — 값을 고치면 함께 지운다. */
    private static final java.util.Set<String> DERIVED_ANSWER_KEYS =
            java.util.Set.of("address", "addressDetail", "addressParts", "groupAnswers");

    /** 수정값 검사 — 지금 폼에 있는 항목만 필수 검사, 형식은 입력형 기준. 앞뒤 공백은 지운다. */
    private String validatedEdit(ColumnMeta meta, String label, String type, String raw) {
        String v = str(raw).trim();
        if (meta.cols().contains(label) && Boolean.TRUE.equals(meta.requiredByLabel().get(label)) && v.isBlank()) {
            throw new InvalidSubmissionException("'" + label + "' 필수 항목이 비어 있습니다.");
        }
        checkFormat(type, v, label);
        return v;
    }

    private static String shown(String v) {
        return v == null || v.isBlank() ? "(없음)" : v;
    }

    private static String columnLabel(FormBlockDto b) {
        if (b.blockType() == com.leadpot.form.BlockType.CHOICE) {
            Object q = b.content() == null ? null : b.content().get("question");
            return q == null ? "" : q.toString();
        }
        return b.label() == null ? "" : b.label();
    }

    private static String utmStr(Map<String, Object> utm) {
        if (utm == null || utm.isEmpty()) return "";
        StringBuilder s = new StringBuilder();
        utm.forEach((k, v) -> s.append(s.isEmpty() ? "" : " ").append(k).append("=").append(v));
        return s.toString();
    }

    private static <T> List<String> concat(List<String> a, List<String> b, List<String> c) {
        List<String> out = new java.util.ArrayList<>(a);
        out.addAll(b);
        out.addAll(c);
        return out;
    }

    /** CSV 한 행(각 셀 escape + CRLF). */
    private static String row(List<String> cells) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < cells.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append(csv(cells.get(i)));
        }
        return sb.append("\r\n").toString();
    }

    private static String csv(String v) {
        String s = v == null ? "" : v;
        return "\"" + s.replace("\"", "\"\"") + "\"";
    }

    private static String nn(String s) {
        return s == null ? "" : s;
    }

    /** 필수 입력 항목·필수 동의 검증. */
    private void validate(Form form, LeadSubmitRequest req) {
        List<Map<String, Object>> answers = req.answersOrEmpty();

        form.getBlocks().stream()
                .filter(b -> "FIELD".equals(b.getBlockType().name()) && b.isRequired())
                .forEach(b -> {
                    boolean filled = answers.stream().anyMatch(a ->
                            b.getLabel() != null
                                    && b.getLabel().equals(str(a.get("label")))
                                    && !str(a.get("value")).isBlank());
                    if (!filled) {
                        throw new InvalidSubmissionException("'" + b.getLabel() + "' 항목을 입력해주세요.");
                    }
                });

        // STEP 필수 질문(CHOICE, content.required=true) 검증 — 질문(label) 기준
        form.getBlocks().stream()
                .filter(b -> "CHOICE".equals(b.getBlockType().name()) && b.getContent() != null
                        && Boolean.TRUE.equals(b.getContent().get("required")))
                .forEach(b -> {
                    String q = str(b.getContent().get("question"));
                    boolean filled = answers.stream().anyMatch(a ->
                            !q.isBlank() && q.equals(str(a.get("label"))) && !str(a.get("value")).isBlank());
                    if (!filled) {
                        throw new InvalidSubmissionException("'" + q + "' 질문에 응답해주세요.");
                    }
                });

        // 형식 검증(이메일/전화/숫자) — 리드폼 정의의 유형 기준(클라이언트 값 신뢰하지 않음). 값이 있을 때만.
        form.getBlocks().stream()
                .filter(b -> "FIELD".equals(b.getBlockType().name()))
                .forEach(b -> checkFormat(b.getFieldType(), valueByLabel(answers, b.getLabel()), b.getLabel()));
        form.getBlocks().stream()
                .filter(b -> "CHOICE".equals(b.getBlockType().name()) && b.getContent() != null)
                .forEach(b -> {
                    Object at = b.getContent().get("answerType");
                    if (at == null) at = b.getContent().get("selectType");
                    String q = str(b.getContent().get("question"));
                    checkFormat(str(at), valueByLabel(answers, q), q);
                });

        for (Map<String, Object> c : req.consentsOrEmpty()) {
            boolean required = Boolean.TRUE.equals(c.get("required"));
            boolean agreed = Boolean.TRUE.equals(c.get("agreed"));
            if (required && !agreed) {
                throw new InvalidSubmissionException("필수 동의 항목에 동의해주세요.");
            }
        }
    }

    /** IP 차단(K2): 차단된 IP면 제출을 거부하고 시도 로그를 남긴다(별도 트랜잭션). */
    private void checkIpBlocked(Form form, Visitor visitor) {
        String ip = visitor.ip();
        // 계정 전역 접속 차단이 걸린 IP 는 제출도 막는다 —
        // 외부 사이트 임베드는 우리 랜딩을 거치지 않으므로 여기서도 확인해야 실제로 차단된다.
        String siteMatched = siteIpBlockService.blockedPattern(form.getOwnerId(), ip);
        if (siteMatched != null) {
            // 제출 트랜잭션은 롤백되지만 로그는 REQUIRES_NEW 로 남는다.
            siteIpBlockService.recordHit(form.getOwnerId(), ip, siteMatched,
                    SiteIpBlockHit.Source.SUBMIT, visitor.userAgent());
            throw new InvalidSubmissionException("제출이 처리되지 않았습니다. 잠시 후 다시 시도해주세요.");
        }
        String matched = ipBlockService.blockedPattern(form.getId(), ip);
        if (matched != null) {
            // 제출 트랜잭션은 롤백되지만 로그는 REQUIRES_NEW 로 남는다.
            ipBlockService.recordHit(form.getId(), ip, matched, visitor.userAgent(), visitor.referer());
            // 차단 사실을 방문자에게 그대로 알리지 않도록 중립적 메시지 사용.
            throw new InvalidSubmissionException("제출이 처리되지 않았습니다. 잠시 후 다시 시도해주세요.");
        }
    }

    /** 중복 제출 방지(K3): 항목별 중복 불허(기간 내) + 리드폼 레벨 동일 IP 접수 불허. */
    void checkDuplicates(Form form, List<Map<String, Object>> answers, String ip) {
        // 1) 항목별 중복 검사 — options.allowDuplicate == false 인 FIELD
        form.getBlocks().stream()
                .filter(b -> "FIELD".equals(b.getBlockType().name()) && b.getOptions() != null
                        && Boolean.FALSE.equals(b.getOptions().get("allowDuplicate")))
                .forEach(b -> {
                    String label = b.getLabel();
                    String value = answers.stream()
                            .filter(a -> label != null && label.equals(str(a.get("label"))))
                            .map(a -> str(a.get("value"))).findFirst().orElse("");
                    if (value.isBlank()) return;
                    Instant after = windowStart(days(b.getOptions().get("dedupDays")));
                    boolean dup = leadRepository.findByFormIdAndCreatedAtGreaterThanEqualAndDeletedAtIsNull(form.getId(), after)
                            .stream().anyMatch(l -> l.getAnswers() != null && l.getAnswers().stream()
                                    .anyMatch(a -> label.equals(str(a.get("label"))) && value.equals(str(a.get("value")))));
                    if (dup) {
                        throw new InvalidSubmissionException("이미 접수된 " + label + "입니다.");
                    }
                });

        // 2) 동일 IP 접수 불허 — settingsConfig.allowSameIp == false
        Map<String, Object> settings = form.getSettingsConfig();
        if (settings != null && Boolean.FALSE.equals(settings.get("allowSameIp"))
                && ip != null && !ip.isBlank()) {
            Instant after = windowStart(days(settings.get("ipDedupDays")));
            if (leadRepository.existsByFormIdAndSubmitterIpAndCreatedAtGreaterThanEqualAndDeletedAtIsNull(form.getId(), ip, after)) {
                throw new InvalidSubmissionException("이미 접수된 요청입니다. (동일 IP에서 중복 제출)");
            }
        }
    }

    private static int days(Object o) {
        if (o instanceof Number n) return n.intValue();
        try {
            return o == null ? 0 : Integer.parseInt(o.toString());
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private static Instant windowStart(int days) {
        return days > 0 ? Instant.now().minus(days, ChronoUnit.DAYS) : Instant.EPOCH;
    }

    private static String str(Object o) {
        return o == null ? "" : o.toString();
    }

    /** answers 배열에서 label 로 값 찾기(첫 매치). */
    private static String valueByLabel(List<Map<String, Object>> answers, String label) {
        if (label == null || label.isBlank()) return "";
        return answers.stream()
                .filter(a -> label.equals(str(a.get("label"))))
                .map(a -> str(a.get("value")))
                .findFirst().orElse("");
    }

    private static final java.util.regex.Pattern EMAIL_RE =
            java.util.regex.Pattern.compile("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$");
    private static final java.util.regex.Pattern TEL_RE =
            java.util.regex.Pattern.compile("^[0-9+\\-()\\s]+$");
    private static final java.util.regex.Pattern NUMBER_RE =
            java.util.regex.Pattern.compile("^-?\\d+(\\.\\d+)?$");

    /** 유형별 형식 검증(이메일/전화/숫자). 값이 비어 있으면 통과(필수 검증은 별도). */
    static void checkFormat(String fieldType, String value, String label) {
        String v = value == null ? "" : value.trim();
        if (v.isEmpty()) return;
        String type = fieldType == null ? "" : fieldType;
        String name = (label == null || label.isBlank()) ? "이 항목" : label;
        switch (type) {
            case "email" -> {
                if (!EMAIL_RE.matcher(v).matches()) {
                    throw new InvalidSubmissionException("'" + name + "' 이메일 형식이 올바르지 않습니다.");
                }
            }
            case "tel" -> {
                String digits = v.replaceAll("\\D", "");
                if (!TEL_RE.matcher(v).matches() || digits.length() < 9 || digits.length() > 15) {
                    throw new InvalidSubmissionException("'" + name + "' 연락처는 숫자로 올바르게 입력해주세요.");
                }
            }
            case "number" -> {
                if (!NUMBER_RE.matcher(v).matches()) {
                    throw new InvalidSubmissionException("'" + name + "' 는 숫자만 입력할 수 있습니다.");
                }
            }
            default -> {
                // text/textarea/select/date/single/multi 등은 형식 제약 없음
            }
        }
    }

    private static String cut(String s, int max) {
        if (s == null) return null;
        return s.length() > max ? s.substring(0, max) : s;
    }
}
