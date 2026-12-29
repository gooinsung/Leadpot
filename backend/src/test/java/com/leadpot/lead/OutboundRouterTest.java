package com.leadpot.lead;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;

import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.form.Form;
import com.leadpot.form.FormRepository;
import com.leadpot.form.FormService;
import com.leadpot.form.FormType;
import com.leadpot.form.dto.FormRequest;
import com.leadpot.integration.OutboundTarget;
import com.leadpot.integration.OutboundWebhookService.Result;

/** DB 트랜잭션 안에서 작업을 직접 선점·완료한다. 외부로 요청을 보내지 않는다. */
@SpringBootTest
@Transactional
class OutboundRouterTest {
    private static final Long OWNER = 710L;
    private static final Result OK = new Result(true, 200, "ok");
    private static final Result UNKNOWN = new Result(false, null, "응답 없음");
    private final String a = UUID.randomUUID().toString();
    private final String b = UUID.randomUUID().toString();

    @Autowired FormRepository forms;
    @Autowired LeadRepository leads;
    @Autowired OutboundRouter router;
    @Autowired LeadService service;
    @Autowired FormService editor;
    @Autowired LeadNoteRepository notes;
    @Autowired OutboundBalanceRepository balances;

    private Map<String, Object> settings(boolean enableB) {
        return Map.of("outboundMode", "ROUND_ROBIN", "outboundRoutingEnabled", true,
                "outboundNotifyComplete", false, "outboundTargets", List.of(
                    Map.of("id", a, "name", "A", "method", "POST", "url", "https://a.test", "dailyLimit", 1,
                            "autoResume", false, "totalLimit", 2),
                    Map.of("id", b, "name", "B", "method", "GET", "url", "https://b.test", "dailyLimit", 2,
                            "enabled", enableB)));
    }

    private Form form(Map<String, Object> settings) {
        Form f = new Form(OWNER, "상담", FormType.BASIC);
        f.setSettingsConfig(settings);
        return forms.save(f);
    }

    private Lead lead(Form f) {
        Lead l = new Lead();
        l.setFormId(f.getId());
        l.setAnswers(List.of());
        return leads.save(l);
    }

    private OutboundRouter.Job claim(Form f, Lead l) {
        l.queueRoute(Instant.now(), OutboundTarget.routingHash(f), null);
        return router.claim(l.getId());
    }

    private FormRequest edit(Map<String, Object> settings) {
        return new FormRequest("상담 2", null, FormType.BASIC, false, null, null, null, null, null, settings, null, List.of());
    }

    @Test
    void unrelatedSingleEditPreservesOpaqueSettingsAndScheduleAndSwitchCannotTakeOverReservation() {
        Map<String, Object> original = Map.of("autoApproveEnabled", false,
                "outboundWebhookUrl", "https://legacy.test/leads?source=old", "outboundWebhookMethod", "POST",
                "outboundWebhookEnabled", true, "outboundWebhookParams",
                List.of(Map.of("name", "answer", "source", "answer", "varKey", "f1", "extra", "keep")));
        var f = form(original);
        var l = lead(f);
        Instant at = Instant.now().plusSeconds(3600);
        service.scheduleOutbound(OWNER, l.getId(), at);
        String hash = l.getOutboundTargetHash();
        editor.update(OWNER, f.getId(), edit(original));
        assertThat(f.getSettingsConfig()).isEqualTo(original);
        assertThat(l.routeAt()).isNull();
        assertThat(l.getOutboundScheduledAt()).isEqualTo(at);
        assertThat(l.getOutboundTargetHash()).isEqualTo(hash);
        assertThatThrownBy(() -> editor.update(OWNER, f.getId(), edit(settings(true))))
                .isInstanceOf(InvalidSubmissionException.class).hasMessageContaining("예약");
        assertThat(f.getSettingsConfig()).isEqualTo(original);
    }

    @Test
    void switchingModesWaitsForSingleResultsWithoutChangingSingleStatus() {
        var f = form(Map.of("outboundWebhookUrl", "https://old.test", "outboundWebhookEnabled", true));
        var l = lead(f);
        l.expectSingleResult();
        assertThat(l.getOutboundWebhookStatus()).isNull();
        assertThat(leads.hasOpenOutbound(f.getId())).isTrue();
        l.setOutboundWebhookResult("SUCCESS", 200, "ok", Instant.now());
        assertThat(leads.hasOpenOutbound(f.getId())).isFalse();
        editor.update(OWNER, f.getId(), edit(settings(true)));
        assertThatThrownBy(() -> OutboundRouter.checkEligible(f, l)).isInstanceOf(InvalidSubmissionException.class);
    }

    @Test
    void copyStartsOffAndDoesNotShareIdsOrChangeOriginal() {
        var f = form(settings(true));
        var copy = editor.duplicate(OWNER, f.getId());
        var duplicate = forms.findById(copy.id()).orElseThrow();
        assertThat(OutboundTarget.active(duplicate)).isFalse();
        assertThat(OutboundTarget.read(duplicate)).extracting(OutboundTarget::id).hasSize(2).doesNotContain(a, b);
        assertThat(f.getSettingsConfig()).isEqualTo(settings(true));
    }

    @Test
    void bulkAndRandomSchedulesShareTheSameLimitsWithoutTakingOverOldResults() {
        var f = form(settings(false));
        var first = lead(f);
        var second = lead(f);
        var scheduled = lead(f);
        var previous = lead(f);
        previous.setOutboundWebhookResult("FAILED", 400, "legacy", Instant.now());
        var start = Instant.now().plusSeconds(60);
        var end = start.plusSeconds(3600);
        service.scheduleRandomOutbound(OWNER, f.getId(), List.of(scheduled.getId()), start, end);
        assertThat(scheduled.routeAt()).isEqualTo(scheduled.getOutboundScheduledAt()).isBetween(start, end);
        assertThat(service.sendOutboundUnsent(OWNER, f.getId(), null, null).queued()).isEqualTo(2);
        assertThat(service.sendOutboundUnsent(OWNER, f.getId(), null, null).queued()).isZero();
        assertThat(previous.getOutboundWebhookStatus()).isEqualTo("FAILED");
        assertThat(previous.routeAt()).isNull();
        var job = router.claim(first.getId());
        router.finish(first.getId(), job.attemptId(), OK);
        assertThat(router.claim(second.getId())).isNull();
        assertThat(second.getOutboundWebhookStatus()).isEqualTo("HELD");
        assertThat(router.claim(scheduled.getId())).isNull();
        var at = Instant.now();
        scheduled.scheduleOutbound(at, scheduled.getOutboundTargetHash(), end);
        scheduled.queueRoute(at, scheduled.getOutboundTargetHash(), null);
        assertThat(router.claim(scheduled.getId())).isNull();
        assertThat(scheduled.getOutboundWebhookStatus()).isEqualTo("HELD");
        assertThat(scheduled.getOutboundScheduledAt()).isNull();
    }

    @Test
    void ambiguousDeliveryReservesCapacityUntilConfirmationAndNoAutomaticRerouting() {
        var f = form(settings(false));
        var first = lead(f);
        var job = claim(f, first);
        assertThat(job.target().id()).isEqualTo(a);
        router.finish(first.getId(), job.attemptId(), UNKNOWN);
        assertThat(first.needsOutboundReview()).isTrue();
        assertThatThrownBy(() -> OutboundRouter.checkEligible(f, first)).isInstanceOf(InvalidSubmissionException.class);
        var held = lead(f);
        assertThat(claim(f, held)).isNull();
        assertThat(held.getOutboundWebhookStatus()).isEqualTo("HELD");
        assertThat(held.routeAt()).isNull();
        router.resolve(OWNER, first.getId(), false);
        assertThat(router.progress(OWNER, f.getId()).nextId()).isEqualTo(a);
        assertThatThrownBy(() -> OutboundRouter.checkTarget(f, first, b)).isInstanceOf(InvalidSubmissionException.class);
        service.retryOutboundWebhook(OWNER, first.getId());
        var retry = router.claim(first.getId());
        assertThat(retry.target().id()).isEqualTo(a);
        router.finish(first.getId(), retry.attemptId(), UNKNOWN);
        router.resolve(OWNER, first.getId(), true);
        router.finish(first.getId(), retry.attemptId(), OK);
        var stats = router.progress(OWNER, f.getId()).targets().getFirst();
        assertThat(stats.today()).isEqualTo(1);
        assertThat(stats.pending()).isZero();
        assertThat(stats.state()).isEqualTo("DAILY");
        assertThat(router.history(OWNER, first.getId())).extracting(OutboundRouter.History::status)
                .containsExactly("SUCCESS", "FAILED");
        assertThatThrownBy(() -> OutboundRouter.checkEligible(f, first)).isInstanceOf(InvalidSubmissionException.class);
        assertThatThrownBy(() -> router.resolve(OWNER, first.getId(), true)).isInstanceOf(InvalidSubmissionException.class);
    }

    @Test
    void pinnedDeliveryDoesNotMoveCursorAndRejectedRequestsReleaseCapacity() {
        var f = form(settings(true));
        var l = lead(f);
        service.retryOutboundWebhook(OWNER, l.getId(), a);
        var job = router.claim(l.getId());
        assertThat(job.target().id()).isEqualTo(a);
        assertThat(router.progress(OWNER, f.getId()).nextId()).isEqualTo(b);
        router.finish(l.getId(), job.attemptId(), new Result(false, 400, "거절"));
        assertThat(router.progress(OWNER, f.getId()).nextId()).isEqualTo(a);
        assertThat(l.getOutboundWebhookStatus()).isEqualTo("FAILED");
        assertThatThrownBy(() -> service.retryOutboundWebhook(OWNER, l.getId(), b))
                .isInstanceOf(InvalidSubmissionException.class).hasMessageContaining("기존 업체");
    }

    @Test
    void scheduledTimeAppliesAfterConfirmationOnlyAndCancelledOrChangedDestinationsDoNotSend() {
        var f = form(settings(true));
        var l = lead(f);
        var initial = l.getCreatedAt();
        var later = Instant.now().plusSeconds(600);
        service.scheduleOutbound(OWNER, l.getId(), later);
        assertThat(l.routeAt()).isEqualTo(later);
        service.scheduleOutbound(OWNER, l.getId(), null);
        assertThat(l.routeAt()).isNull();
        var at = Instant.now();
        l.scheduleOutbound(at, OutboundTarget.routingHash(f));
        var job = claim(f, l);
        router.finish(l.getId(), job.attemptId(), UNKNOWN);
        assertThat(l.getCreatedAt()).isEqualTo(initial);
        router.resolve(OWNER, l.getId(), true);
        assertThat(l.getCreatedAt()).isEqualTo(at);
        assertThat(l.getOutboundScheduledAt()).isNull();
        assertThat(notes.findByLeadIdOrderByCreatedAtAsc(l.getId())).extracting(LeadNote::getBody)
                .anyMatch(s -> s.contains("원래 접수 시간"));
        var another = lead(f);
        another.queueRoute(Instant.now(), OutboundTarget.routingHash(f), null);
        f.setSettingsConfig(settings(false));
        assertThat(router.claim(another.getId())).isNull();
        assertThat(another.getOutboundWebhookStatus()).isEqualTo("HELD");
        assertThat(router.history(OWNER, another.getId())).isEmpty();
    }

    @Test
    void midnightResetsDailyCursorOnlyAndManualPauseSurvivesUntilResume() {
        var f = form(settings(true));
        var targets = OutboundTarget.read(f);
        LocalDate today = OutboundRouter.date(Instant.now());
        LocalDate yesterday = today.minusDays(1);
        var row = balances.save(new OutboundBalance(f.getId(), a, yesterday));
        row.reserve(1);
        assertThat(row.settle(targets.getFirst(), yesterday, true)).isTrue();
        var other = balances.save(new OutboundBalance(f.getId(), b, yesterday));
        other.reserve(2);
        other.reserve(3);
        other.settle(targets.getLast(), yesterday, true);
        other.settle(targets.getLast(), yesterday, true);
        var p = router.progress(OWNER, f.getId());
        assertThat(p.targets()).extracting(OutboundProgress.Stats::state).containsExactly("PAUSED", "ACTIVE");
        assertThat(p.nextId()).isEqualTo(b);
        assertThat(router.resume(OWNER, f.getId(), a).nextId()).isEqualTo(a);
        var l = lead(f);
        var job = claim(f, l);
        router.finish(l.getId(), job.attemptId(), OK);
        assertThat(row.today).isEqualTo(1);
        assertThat(row.total).isEqualTo(2);
        assertThat(row.stats(targets.getFirst(), today.plusDays(1)).state()).isEqualTo("TOTAL");
    }

    @Test
    void fillFirstUsesRemainingDailyAndTotalCapacityInOrder() {
        var cfg = new java.util.HashMap<>(settings(true));
        cfg.put("outboundTargets", List.of(
                Map.of("id", a, "name", "A", "method", "POST", "url", "https://a.test", "dailyLimit", 7),
                Map.of("id", b, "name", "B", "method", "POST", "url", "https://b.test", "totalLimit", 3)));
        var f = form(cfg);
        var oldHash = OutboundTarget.routingHash(f);
        var initial = claim(f, lead(f));
        router.finish(initial.lead().getId(), initial.attemptId(), OK);
        assertThat(router.progress(OWNER, f.getId()).nextId()).isEqualTo(b);
        cfg = new java.util.HashMap<>(cfg);
        cfg.put("outboundStrategy", "FILL_FIRST");
        editor.update(OWNER, f.getId(), edit(cfg));
        assertThat(OutboundTarget.routingHash(f)).isNotEqualTo(oldHash);
        for (String expected : List.of(a, a, a, a, a, a, b, b, b)) {
            assertThat(router.progress(OWNER, f.getId()).nextId()).isEqualTo(expected);
            var job = claim(f, lead(f));
            assertThat(job.target().id()).isEqualTo(expected);
            router.finish(job.lead().getId(), job.attemptId(), OK);
        }
        var excess = lead(f);
        assertThat(claim(f, excess)).isNull();
        assertThat(excess.getOutboundWebhookStatus()).isEqualTo("HELD");
    }

    @Test
    void fillFirstWaitsForLastSlotAndReusesFailedCapacity() {
        var cfg = new java.util.HashMap<>(settings(true));
        cfg.put("outboundStrategy", "FILL_FIRST");
        var f = form(cfg);
        var first = claim(f, lead(f));
        var queued = lead(f);
        assertThat(claim(f, queued)).isNull();
        assertThat(queued.routeAt()).isNotNull();
        assertThat(router.progress(OWNER, f.getId()).nextId()).isNull();
        router.finish(first.lead().getId(), first.attemptId(), new Result(false, 400, "거절"));
        var retry = router.claim(queued.getId());
        assertThat(retry.target().id()).isEqualTo(a);
        router.finish(queued.getId(), retry.attemptId(), UNKNOWN);
        var held = lead(f);
        assertThat(claim(f, held)).isNull();
        assertThat(held.getOutboundWebhookStatus()).isEqualTo("HELD");
        router.resolve(OWNER, queued.getId(), true);
        assertThat(claim(f, lead(f)).target().id()).isEqualTo(b);
    }

    @Test
    void legacyHashMatchesExplicitRoundRobinAndInvalidStrategyIsRejected() {
        var cfg = new java.util.HashMap<>(settings(true));
        var f = form(cfg);
        var oldHash = OutboundTarget.routingHash(f);
        cfg.put("outboundStrategy", "ROUND_ROBIN");
        assertThat(OutboundTarget.routingHash(f)).isEqualTo(oldHash);
        cfg.put("outboundStrategy", "OTHER");
        assertThatThrownBy(() -> OutboundTarget.validate(cfg)).isInstanceOf(InvalidSubmissionException.class);
    }

    @Test
    void completedLeadDefaultsToOriginalTargetWithinQuota() {
        var f = form(settings(true));
        var row = lead(f);
        service.retryOutboundWebhook(OWNER, row.getId(), b);
        var first = router.claim(row.getId());
        router.finish(row.getId(), first.attemptId(), OK);
        assertThatThrownBy(() -> service.retryOutboundWebhook(OWNER, row.getId(), UUID.randomUUID().toString()))
                .isInstanceOf(InvalidSubmissionException.class).hasMessageContaining("사용 가능한");
        service.retryOutboundWebhook(OWNER, row.getId());
        assertThatThrownBy(() -> service.retryOutboundWebhook(OWNER, row.getId()))
                .isInstanceOf(InvalidSubmissionException.class);
        var second = router.claim(row.getId());
        assertThat(second.target().id()).isEqualTo(b);
        router.finish(row.getId(), second.attemptId(), OK);
        assertThat(router.history(OWNER, row.getId())).extracting(OutboundRouter.History::status)
                .containsExactly("SUCCESS", "SUCCESS");
        assertThat(router.progress(OWNER, f.getId()).targets().get(1).today()).isEqualTo(2);
        assertThatThrownBy(() -> service.retryOutboundWebhook(OWNER, row.getId()))
                .isInstanceOf(InvalidSubmissionException.class).hasMessageContaining("한도");
        assertThat(row.getOutboundWebhookStatus()).isEqualTo("SUCCESS");
        assertThat(row.routeAt()).isNull();
        service.scheduleOutbound(OWNER, row.getId(), Instant.now().plusSeconds(86400));
        assertThat(row.routeAt()).isNotNull();
        assertThat(row.getOutboundTargetId()).isEqualTo(b);
    }

    @Test
    void completedLeadCanGoToSelectedTargetEvenWhenOriginalIsFull() {
        var f = form(settings(true));
        var row = lead(f);
        var first = claim(f, row);
        router.finish(row.getId(), first.attemptId(), OK);
        assertThat(first.target().id()).isEqualTo(a);
        assertThatThrownBy(() -> service.retryOutboundWebhook(OWNER, row.getId(), a))
                .isInstanceOf(InvalidSubmissionException.class).hasMessageContaining("한도");
        service.retryOutboundWebhook(OWNER, row.getId(), b);
        assertThatThrownBy(() -> service.retryOutboundWebhook(OWNER, row.getId(), b))
                .isInstanceOf(InvalidSubmissionException.class);
        var second = router.claim(row.getId());
        assertThat(second.target().url()).isEqualTo("https://b.test");
        router.finish(row.getId(), second.attemptId(), OK);
        assertThat(row.getOutboundTargetId()).isEqualTo(b);
        assertThat(router.history(OWNER, row.getId())).extracting(OutboundRouter.History::targetId)
                .containsExactly(b, a);
        assertThat(router.progress(OWNER, f.getId()).targets()).extracting(OutboundProgress.Stats::today)
                .containsExactly(1L, 1L);
        assertThatThrownBy(() -> service.retryOutboundWebhook(OWNER, row.getId(), a))
                .isInstanceOf(InvalidSubmissionException.class).hasMessageContaining("한도");
        assertThat(row.routeAt()).isNull();
        assertThat(row.getOutboundWebhookStatus()).isEqualTo("SUCCESS");
    }
}
