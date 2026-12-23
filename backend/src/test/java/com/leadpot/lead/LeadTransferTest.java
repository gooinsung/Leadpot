package com.leadpot.lead;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

import com.leadpot.adautomation.AdAutomationTrigger;
import com.leadpot.auth.User;
import com.leadpot.auth.UserRepository;
import com.leadpot.common.security.JwtService;
import com.leadpot.form.BlockType;
import com.leadpot.form.Form;
import com.leadpot.form.FormRepository;
import com.leadpot.form.FormType;
import com.leadpot.form.dto.FormBlockDto;
import com.leadpot.integration.NotificationService;
import com.leadpot.integration.OutboundTarget;
import com.leadpot.integration.OutboundWebhookService;

/** 다른 리드폼으로 접수할 때 원본 보존, 답변 재구성, 소유권과 외부 전송 선택을 함께 검증한다. */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:lead_transfer;DB_CLOSE_DELAY=-1;MODE=PostgreSQL")
@AutoConfigureMockMvc
@Transactional
class LeadTransferTest {
    @Autowired MockMvc mvc;
    @Autowired JwtService jwt;
    @Autowired UserRepository users;
    @Autowired FormRepository forms;
    @Autowired LeadRepository leads;
    @Autowired LeadNoteRepository notes;
    @Autowired EntityManager em;
    @MockitoBean OutboundWebhookService outbound;
    @MockitoBean NotificationService notifications;
    @MockitoBean AdAutomationTrigger ads;

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final Map<String, Object> SINGLE = Map.of(
            "outboundWebhookEnabled", true, "outboundWebhookUrl", "https://example.invalid/receive", "leadValue", 2000);
    private User owner;
    private Form original;
    private Form target;
    private Lead source;

    @BeforeEach
    void setUp() {
        when(outbound.singleActive(any())).thenCallRealMethod();
        owner = user("transfer-owner");
        original = new Form(owner.getId(), "원본 폼", FormType.BASIC);
        original.addBlocks(List.of(new FormBlockDto(null, null, 0, BlockType.FIELD, "text", "f1",
                "신청인", true, false, null, null, null).toEntity()));
        forms.save(original);
        target = destination(owner, SINGLE);

        var old = Instant.parse("2025-01-01T01:00:00Z");
        source = new Lead();
        source.setFormId(original.getId());
        source.setLandingPageId(321L);
        source.setAnswers(List.of(Map.of("label", "신청인", "varKey", "f1", "fieldType", "text", "value", "원본 이름")));
        source.setConsents(List.of(Map.of("label", "원본 동의", "agreed", true)));
        source.setPhoneVerified(true);
        source.changeStatus(LeadStatuses.VALID, null, old);
        source.setCategory("기존 분야");
        source.setLeadValue(1000L);
        source.markSeen(old);
        source.markAdvertiserSeen(old);
        source.setManualSubmittedAt(old);
        source.setExternalId("original-id");
        source.setGroupTag("manual");
        source.setSubmitterIp("192.0.2.7");
        source.setUserAgent("Mozilla/5.0 (Android) Chrome/120.0");
        source.setDevice("MOBILE");
        source.setOs("Android");
        source.setBrowser("Chrome");
        source.setLanguage("ko-KR");
        source.setReferer("https://example.org/start");
        source.setUtm(Map.of("utm_source", "campaign"));
        source.setOutboundWebhookResult("FAILED", 502, "retry", old);
        source.scheduleOutbound(Instant.now().plusSeconds(3600), "original-hash");
        leads.saveAndFlush(source);
        em.clear();
        // DB 정밀도로 읽은 사본을 분리해 원본이 조금이라도 바뀌는지 비교한다.
        source = leads.findById(source.getId()).orElseThrow();
        em.detach(source);
    }

    @AfterEach
    void neverRunsPublicSubmissionHooks() {
        verifyNoInteractions(notifications, ads);
    }

    @Test
    void createsFreshLeadWithTargetFieldsAndPrivateHistoryWithoutChangingOriginal() throws Exception {
        Instant before = Instant.now().minusSeconds(1);
        transfer(owner, target, answers(target), false)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").isNumber())
                .andExpect(jsonPath("$.formId").value(target.getId()))
                .andExpect(jsonPath("$.status").value(LeadStatuses.NEW));
        Lead copy = saved();
        assertThat(copy.getId()).isNotEqualTo(source.getId());
        assertThat(copy.getAnswers()).hasSize(3);
        assertThat(copy.getAnswers().get(0)).containsEntry("label", "고객명").containsEntry("fieldType", "text")
                .containsEntry("varKey", "f7").containsEntry("value", "새 이름");
        assertThat(copy.getAnswers().get(1)).containsEntry("label", "연락처").containsEntry("fieldType", "tel")
                .containsEntry("varKey", "f8").containsEntry("value", "01012345678");
        assertThat(copy.getAnswers().get(2)).containsEntry("label", "희망 상담").containsEntry("fieldType", "single")
                .containsEntry("varKey", "f9").containsEntry("value", "전화");
        assertThat(copy.getCreatedAt()).isBetween(before, Instant.now());
        assertThat(copy.getCategory()).isEqualTo("신규 분야");
        assertThat(copy.getLeadValue()).isEqualTo(2000L);
        assertThat(copy.getGroupTag()).isEqualTo("transfer");
        assertThat(copy.getStatus()).isEqualTo(LeadStatuses.NEW);
        assertThat(copy.getSeenAt()).isNull();
        assertThat(copy.getAdvertiserSeenAt()).isNull();
        assertThat(copy.isPhoneVerified()).isFalse();
        assertThat(copy.getConsents()).isNullOrEmpty();
        assertThat(copy.getExternalId()).isNotEqualTo(source.getExternalId());
        assertThat(copy).usingRecursiveComparison().comparingOnlyFields("landingPageId", "submitterIp", "userAgent", "device",
                "os", "browser", "language", "referer", "utm").isEqualTo(source);
        assertThat(copy.getOutboundScheduledAt()).isNull();
        assertThat(copy.getOutboundWebhookStatus()).isNull();
        assertThat(copy.getOutboundWebhookSentAt()).isNull();
        assertThat(copy.getOutboundWebhookResponse()).isNull();
        assertThat(copy.getOutboundTargetHash()).isNull();
        assertThat(copy.awaitingSingleResult()).isFalse();
        assertThat(copy.routeAt()).isNull();
        verify(outbound, never()).dispatchOnLead(any(), any());
        assertThat(leads.findById(source.getId()).orElseThrow()).usingRecursiveComparison().isEqualTo(source);
        for (Long id : List.of(source.getId(), copy.getId())) {
            assertThat(notes.findByLeadIdOrderByCreatedAtAsc(id)).singleElement().satisfies(note -> {
                assertThat(note.getKind()).isEqualTo(LeadNote.KIND_SYSTEM);
                assertThat(note.getVisibility()).isEqualTo(LeadNote.VISIBILITY_MARKETER_ONLY);
                assertThat(note.getOwnerId()).isEqualTo(owner.getId());
                assertThat(note.getBody()).contains(id.equals(source.getId())
                        ? "새 리드 #" + copy.getId() : "원본 리드 #" + source.getId());
            });
        }
    }

    @Test
    void omittedOptInDoesNotSendAndRepeatedPairCannotTriggerDispatch() throws Exception {
        transfer(owner, target, answers(target), null).andExpect(status().isCreated());
        assertThat(saved().awaitingSingleResult()).isFalse();
        transfer(owner, target, answers(target), true).andExpect(status().isBadRequest());
        assertThat(leads.countByFormId(target.getId())).isOne();
        assertThat(notes.findByLeadIdOrderByCreatedAtAsc(source.getId())).hasSize(1);
        verify(outbound, never()).dispatchOnLead(any(), any());
    }

    @Test
    void requiresOwnershipOfBothSourceAndTarget() throws Exception {
        User other = user("transfer-other");
        Form theirs = destination(other, SINGLE);
        transfer(owner, theirs, answers(theirs), true).andExpect(status().isNotFound());
        transfer(other, theirs, answers(theirs), true).andExpect(status().isNotFound());
        assertThat(leads.countByFormId(theirs.getId())).isZero();
        verify(outbound, never()).dispatchOnLead(any(), any());
    }

    @Test
    void rejectsSameFormEvenWithValidAnswers() throws Exception {
        transfer(owner, original, Map.of(key(original, 0), "수정"), false).andExpect(status().isBadRequest());
        assertThat(leads.countByFormId(original.getId())).isOne();
    }

    @Test
    void rejectsTrashedSource() throws Exception {
        leads.findById(source.getId()).orElseThrow().setDeletedAt(Instant.now());
        em.flush();
        transfer(owner, target, answers(target), true).andExpect(status().isBadRequest());
        assertThat(leads.countByFormId(target.getId())).isZero();
    }

    @ParameterizedTest
    @ValueSource(strings = {"missing", "blank", "tel", "choice", "unknown", "stale"})
    void rejectsInvalidTargetAnswersOrStaleForm(String problem) throws Exception {
        Map<String, String> input = new LinkedHashMap<>(answers(target));
        switch (problem) {
            case "missing" -> input.remove(key(target, 2));
            case "blank" -> input.put(key(target, 0), "  ");
            case "tel" -> input.put(key(target, 1), "abc");
            case "choice" -> input.put(key(target, 2), "전화 상담"); // 표시명 대신 저장값 '전화'만 허용
            case "unknown" -> input.put(key(original, 0), "원본 문항");
            case "stale" -> {
                forms.findById(target.getId()).orElseThrow().setName("수정된 폼");
                em.flush();
            }
        }
        transfer(owner, target, input, true).andExpect(status().isBadRequest());
        assertThat(leads.countByFormId(target.getId())).isZero();
        assertThat(notes.findByLeadIdOrderByCreatedAtAsc(source.getId())).isEmpty();
        verify(outbound, never()).dispatchOnLead(any(), any());
    }

    @Test
    void rejectsDispatchWhenTargetIntegrationIsDisabled() throws Exception {
        target = destination(owner, Map.of());
        transfer(owner, target, answers(target), true).andExpect(status().isBadRequest());
        assertThat(leads.countByFormId(target.getId())).isZero();
        verify(outbound, never()).dispatchOnLead(any(), any());
    }

    @Test
    void optedInSingleTransferDispatchesNewLeadOnly() throws Exception {
        transfer(owner, target, answers(target), true).andExpect(status().isCreated());
        Lead copy = saved();
        assertThat(copy.awaitingSingleResult()).isTrue();
        verify(outbound).dispatchOnLead(argThat(f -> target.getId().equals(f.getId())),
                argThat(l -> copy.getId().equals(l.getId())));
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void queuesForRoundRobinOnlyWhenRequested(boolean send) throws Exception {
        target = destination(owner, Map.of("outboundMode", "ROUND_ROBIN", "outboundRoutingEnabled", true,
                "outboundNotifyComplete", false, "outboundTargets", List.of(Map.of(
                        "id", UUID.randomUUID().toString(), "name", "A", "method", "POST",
                        "url", "https://example.invalid/a", "dailyLimit", 2, "params", List.of()))));
        transfer(owner, target, answers(target), send).andExpect(status().isCreated());
        Lead copy = saved();
        assertThat(copy.routeAt() != null).isEqualTo(send);
        assertThat(copy.getOutboundWebhookStatus()).isEqualTo(send ? "PENDING" : null);
        assertThat(copy.getOutboundTargetHash()).isEqualTo(send ? OutboundTarget.routingHash(target) : null);
        verify(outbound, never()).dispatchOnLead(any(), any());
    }

    private User user(String name) {
        var u = new User(name + "@test.local", "unused", "마케터", null);
        u.setSubdomain(name);
        return users.save(u);
    }

    private Form destination(User user, Map<String, Object> settings) {
        var form = new Form(user.getId(), "대상 폼", FormType.STEP);
        form.setCategory("신규 분야");
        form.setSettingsConfig(settings);
        form.addBlocks(List.of(
                new FormBlockDto(null, 1, 0, BlockType.FIELD, "text", "f7",
                        "고객명", true, false, null, null, null).toEntity(),
                new FormBlockDto(null, 2, 1, BlockType.FIELD, "tel", "f8",
                        "연락처", true, false, null, null, null).toEntity(),
                new FormBlockDto(null, 3, 2, BlockType.CHOICE, null, "f9", null, false, false, null, null,
                        Map.of("question", "희망 상담", "required", true, "answerType", "single", "options",
                                List.of(Map.of("label", "전화 상담", "saveAs", "전화"), Map.of("label", "방문")))).toEntity()));
        return forms.saveAndFlush(form);
    }

    private String key(Form form, int position) {
        return form.getBlocks().get(position).getId().toString();
    }

    private Map<String, String> answers(Form form) {
        return Map.of(key(form, 2), "전화", key(form, 0), "새 이름", key(form, 1), "01012345678");
    }

    private ResultActions transfer(User actor, Form to, Map<String, String> answers, Boolean send) throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("targetFormId", to.getId());
        body.put("targetUpdatedAt", to.getUpdatedAt().toString());
        body.put("answers", answers);
        if (send != null) body.put("sendOutbound", send);
        return mvc.perform(post("/api/leads/{id}/transfer", source.getId())
                .header("Authorization", "Bearer " + jwt.issueAccessToken(actor))
                .contentType(MediaType.APPLICATION_JSON).content(JSON.writeValueAsString(body)));
    }

    private Lead saved() {
        em.flush();
        em.clear();
        var copies = leads.findByFormIdAndDeletedAtIsNullOrderByCreatedAtDesc(target.getId());
        assertThat(copies).hasSize(1);
        return copies.getFirst();
    }
}
