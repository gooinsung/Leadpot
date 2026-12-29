package com.leadpot.lead;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.common.error.NotFoundException;
import com.leadpot.form.Form;
import com.leadpot.form.FormRepository;
import com.leadpot.form.WebhookTokens;
import com.leadpot.integration.OutboundCompletionNotifier;
import com.leadpot.integration.OutboundTarget;
import com.leadpot.integration.OutboundWebhookService.Result;
import com.leadpot.lead.dto.LeadResponse;

/**
 * 순차 분배 전용. 리드 → 폼 순서로 잠근 뒤 한도와 순서를 갱신한다.
 * 선점과 결과 반영은 별도 트랜잭션이며 두 트랜잭션 사이에 잠금 없이 HTTP를 호출한다.
 */
@Service
public class OutboundRouter {
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private final LeadRepository leads;
    private final FormRepository forms;
    private final OutboundBalanceRepository balances;
    private final OutboundAttemptRepository attempts;
    private final OutboundCompletionNotifier notifier;
    private final LeadNoteRepository notes;

    OutboundRouter(LeadRepository leads, FormRepository forms, OutboundBalanceRepository balances,
            OutboundAttemptRepository attempts, OutboundCompletionNotifier notifier, LeadNoteRepository notes) {
        this.leads = leads;
        this.forms = forms;
        this.balances = balances;
        this.attempts = attempts;
        this.notifier = notifier;
        this.notes = notes;
    }

    static LocalDate date(Instant at) { return at.atZone(KST).toLocalDate(); }

    static void checkEligible(Form form, Lead l) {
        checkEligible(form, l, false);
    }

    private static void checkEligible(Form form, Lead l, boolean explicit) {
        String status = l.getOutboundWebhookStatus();
        if (!OutboundTarget.routing(form)) {
            if (l.getOutboundTargetId() != null || l.routeAt() != null || "HELD".equals(status)) {
                throw new InvalidSubmissionException("순차 분배 리드는 단일 전송으로 재전송할 수 없습니다.");
            }
            return;
        }
        if (l.awaitingSingleResult()) throw new InvalidSubmissionException("기존 단일 전송의 결과를 기다리고 있습니다.");
        if (!OutboundTarget.active(form)) throw new InvalidSubmissionException("순차 분배가 꺼져 있습니다.");
        if (explicit && "SUCCESS".equals(status) && l.getOutboundTargetId() != null && l.assignedHash() != null) return;
        if (status == null || "HELD".equals(status) || ("FAILED".equals(status) && l.getOutboundTargetId() != null)) return;
        throw new InvalidSubmissionException("이미 전송했거나 전송 중인 건, 결과 미확인 건, 이전 단일 전송 건은 재분배할 수 없습니다.");
    }

    static void checkTarget(Form form, Lead l, String requested) {
        checkEligible(form, l, true);
        if (requested == null && l.getOutboundTargetId() == null) return;
        boolean changing = requested != null && l.getOutboundTargetId() != null && !requested.equals(l.getOutboundTargetId());
        if (changing && !"SUCCESS".equals(l.getOutboundWebhookStatus())) {
            throw new InvalidSubmissionException("기존 업체에만 다시 보낼 수 있습니다.");
        }
        String id = requested == null ? l.getOutboundTargetId() : requested;
        var target = OutboundTarget.read(form).stream().filter(t -> t.id().equals(id) && t.enabled()).findFirst()
                .orElseThrow(() -> new InvalidSubmissionException("사용 가능한 전송 업체를 확인해주세요."));
        if (!changing && l.assignedHash() != null && !l.assignedHash().equals(WebhookTokens.hash(target.url()))) {
            throw new InvalidSubmissionException("기존 전송 주소가 바뀌어 다시 보낼 수 없습니다.");
        }
    }

    private Map<String, OutboundBalance> load(Long formId) {
        var map = new LinkedHashMap<String, OutboundBalance>();
        for (var b : balances.findByFormId(formId)) map.put(b.targetId, b);
        return map;
    }

    private static OutboundProgress snapshot(Form form, List<OutboundTarget> targets, Map<String, OutboundBalance> map, LocalDate day) {
        boolean fillFirst = OutboundTarget.fillFirst(form);
        int start = 0;
        long last = 0;
        var rows = new java.util.ArrayList<OutboundProgress.Stats>();
        for (var t : targets) {
            var b = map.get(t.id());
            if (b == null) b = new OutboundBalance(null, t.id(), day);
            rows.add(b.stats(t, day));
            if (!fillFirst && day.equals(b.day) && b.lastTurn > last) {
                last = b.lastTurn;
                start = rows.size();
            }
        }
        String next = null;
        for (int i = 0; i < rows.size(); i++) {
            var row = rows.get((start + i) % rows.size());
            if (fillFirst && "BUSY".equals(row.state())) break;
            if ("ACTIVE".equals(row.state())) {
                next = row.id();
                break;
            }
        }
        return new OutboundProgress(day.toString(), next, rows);
    }

    @Transactional(readOnly = true)
    public OutboundProgress progress(Long ownerId, Long formId) {
        var form = forms.findByIdAndOwnerId(formId, ownerId).orElseThrow(OutboundRouter::missing);
        var progress = snapshot(form, OutboundTarget.read(form), load(formId), LocalDate.now(KST));
        return OutboundTarget.active(form) ? progress : new OutboundProgress(progress.day(), null, progress.targets());
    }

    @Transactional
    public OutboundProgress resume(Long ownerId, Long formId, String id) {
        var form = forms.lockForRouting(formId).filter(f -> ownerId.equals(f.getOwnerId())).orElseThrow(OutboundRouter::missing);
        var map = load(formId);
        var day = LocalDate.now(KST);
        var targets = OutboundTarget.read(form);
        var t = targets.stream().filter(x -> x.id().equals(id)).findFirst().orElseThrow(OutboundRouter::missing);
        var b = map.get(id);
        if (!OutboundTarget.active(form) || b == null || !"PAUSED".equals(b.stats(t, day).state())) {
            throw new InvalidSubmissionException("이전 날짜에 마감되어 재개 대기 중인 업체만 재개할 수 있습니다.");
        }
        b.pausedOn = null;
        return snapshot(form, targets, map, day);
    }

    public record History(Long id, String targetId, String targetName, String status,
            Instant startedAt, Instant finishedAt, Integer code, Instant resolvedAt) {}

    @Transactional(readOnly = true)
    public List<History> history(Long ownerId, Long leadId) {
        var lead = leads.findById(leadId).orElseThrow(OutboundRouter::missing);
        forms.findByIdAndOwnerId(lead.getFormId(), ownerId).orElseThrow(OutboundRouter::missing);
        return attempts.findByLeadIdOrderByIdDesc(leadId).stream()
                .map(a -> new History(a.id, a.targetId, a.targetName, a.status, a.startedAt, a.finishedAt, a.code, a.resolvedAt))
                .toList();
    }

    private static NotFoundException missing() { return new NotFoundException("리드 또는 리드폼을 찾을 수 없습니다."); }

    record Job(Form form, Lead lead, OutboundTarget target, Long attemptId, LocalDate day) {}

    @Transactional
    public Job claim(Long leadId) {
        Lead l = leads.lockForOutbound(leadId).orElse(null);
        if (l == null || l.getDeletedAt() != null || l.routeAt() == null || l.routeAt().isAfter(Instant.now())) return null;
        var form = forms.lockForRouting(l.getFormId()).orElseThrow(OutboundRouter::missing);
        Instant now = Instant.now();
        LocalDate day = date(now);
        if (!date(l.routeAt()).equals(day) || (l.getOutboundWindowEnd() != null && !now.isBefore(l.getOutboundWindowEnd()))) {
            return hold(l, "전송 날짜 또는 예약 구간이 지나 보류했습니다.");
        }
        if (!OutboundTarget.active(form) || !Objects.equals(l.getOutboundTargetHash(), OutboundTarget.routingHash(form))) {
            return hold(l, "전송 설정이 변경되어 보류했습니다.");
        }
        List<OutboundTarget> targets = OutboundTarget.read(form);
        var map = load(form.getId());
        var progress = snapshot(form, targets, map, day);
        // 명시적으로 지정한 업체를 우선한다. 대기 중 변경된 주소·매핑은 위의 routingHash로 차단한다.
        String pinned = l.requestedId() != null ? l.requestedId() : l.getOutboundTargetId();
        String id = pinned == null ? progress.nextId() : pinned;
        if (id == null && OutboundTarget.fillFirst(form)) {
            // 마지막 자리를 선점한 요청의 결과가 나기 전에 다음 업체로 넘어가지 않는다.
            for (var row : progress.targets()) {
                if (!"BUSY".equals(row.state())) continue;
                if (attempts.existsByFormIdAndTargetIdAndStatus(form.getId(), row.id(), "PENDING")) return null;
                return hold(l, row.name() + " 업체의 수신 여부 확인이 필요해 보류했습니다.");
            }
        }
        if (id == null || progress.targets().stream().noneMatch(t -> t.id().equals(id) && "ACTIVE".equals(t.state()))) {
            return hold(l, "전송 가능한 업체가 없거나 한도가 마감되어 보류했습니다.");
        }
        var t = targets.stream().filter(x -> x.id().equals(id)).findFirst().orElseThrow();
        String hash = WebhookTokens.hash(t.url());
        if (id.equals(l.getOutboundTargetId()) && l.assignedHash() != null && !hash.equals(l.assignedHash())) return hold(l, "기존 업체의 전송 주소가 변경됐습니다.");
        l.assignTarget(t.id(), t.name(), hash, now);
        var attempt = attempts.save(new OutboundAttempt(l, now));
        var b = map.get(id);
        if (b == null) b = balances.save(new OutboundBalance(form.getId(), id, day));
        b.roll(day);
        b.reserve(pinned == null ? attempt.id : 0);
        return new Job(form, l, t, attempt.id, day);
    }

    private static Job hold(Lead l, String reason) {
        l.scheduleOutbound(null, null);
        l.setOutboundWebhookResult(l.getOutboundTargetId() == null ? "HELD" : "FAILED", null, reason, Instant.now());
        return null;
    }

    @Transactional
    public void finish(Long leadId, Long attemptId, Result result) {
        var l = leads.lockForOutbound(leadId).orElse(null);
        if (l == null) return;
        var form = forms.lockForRouting(l.getFormId()).orElse(null);
        var a = attempts.findById(attemptId).orElse(null);
        if (form == null || a == null || !a.leadId.equals(leadId) || !"PENDING".equals(a.status)) return;
        a.code = result.code();
        a.finishedAt = Instant.now();
        if (result.code() == null) {
            a.status = "UNKNOWN";
            l.scheduleOutbound(null, null);
            l.setOutboundWebhookResult("UNKNOWN", null, result.body(), a.finishedAt);
            return;
        }
        settle(l, form, a, result.success(), result.body());
    }

    @Transactional
    public LeadResponse resolve(Long ownerId, Long leadId, boolean success) {
        var l = leads.lockForOutbound(leadId).orElseThrow(OutboundRouter::missing);
        var form = forms.lockForRouting(l.getFormId()).filter(f -> ownerId.equals(f.getOwnerId())).orElseThrow(OutboundRouter::missing);
        var a = attempts.findFirstByLeadIdOrderByIdDesc(leadId).orElseThrow(OutboundRouter::missing);
        if (!"UNKNOWN".equals(a.status) || !"UNKNOWN".equals(l.getOutboundWebhookStatus())) {
            throw new InvalidSubmissionException("전송 결과가 미확정인 경우에만 처리할 수 있습니다.");
        }
        a.resolvedAt = Instant.now();
        String reason = success ? "업체 수신 확인" : "업체 미수신 확인";
        notes.save(new LeadNote(leadId, ownerId, LeadNote.KIND_SYSTEM, a.targetName + " · " + reason));
        settle(l, form, a, success, reason);
        return LeadResponse.from(l);
    }

    private void settle(Lead l, Form form, OutboundAttempt a, boolean success, String message) {
        a.status = success ? "SUCCESS" : "FAILED";
        if (success && a.scheduledAt != null) {
            l.scheduleOutbound(a.scheduledAt, null);
            OutboundScheduleRunner.applySuccess(l, form.getOwnerId(), notes);
        }
        l.scheduleOutbound(null, null);
        l.setOutboundWebhookResult(a.status, a.code, message, a.finishedAt);
        var map = load(form.getId());
        var b = map.get(a.targetId);
        var targets = OutboundTarget.read(form);
        var t = targets.stream().filter(x -> x.id().equals(a.targetId)).findFirst().orElse(null);
        if (b.settle(t, date(a.startedAt), success)) {
            var progress = snapshot(form, targets, map, b.day);
            boolean allClosed = progress.targets().stream().filter(x -> !"DISABLED".equals(x.state()))
                    .allMatch(x -> "DAILY".equals(x.state()) || "TOTAL".equals(x.state()));
            notifier.completed(form, t, progress, allClosed);
        }
    }
}
