package com.leadpot.lead;

import java.util.List;
import java.util.Map;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.leadpot.common.JsonCopies;
import com.leadpot.common.error.InvalidSubmissionException;
import com.leadpot.common.error.NotFoundException;
import com.leadpot.form.Form;
import com.leadpot.form.FormRepository;
import com.leadpot.form.LeadValues;
import com.leadpot.integration.OutboundTarget;
import com.leadpot.integration.OutboundWebhookService;
import com.leadpot.lead.dto.LeadResponse;
import com.leadpot.lead.dto.LeadTransferRequest;

/** 마케터가 기존 답변을 바탕으로 새 리드를 접수한다. 기존 접수·인증·전송 이력은 이동하지 않는다. */
@Service
public class LeadTransferService {
    private final LeadRepository leads;
    private final FormRepository forms;
    private final LeadTransferRepository transfers;
    private final LeadNoteRepository notes;
    private final LeadService leadService;
    private final OutboundWebhookService outbound;

    LeadTransferService(LeadRepository leads, FormRepository forms, LeadTransferRepository transfers,
            LeadNoteRepository notes, LeadService leadService, OutboundWebhookService outbound) {
        this.leads = leads;
        this.forms = forms;
        this.transfers = transfers;
        this.notes = notes;
        this.leadService = leadService;
        this.outbound = outbound;
    }

    @Transactional
    public LeadResponse transfer(Long ownerId, Long sourceId, LeadTransferRequest request) {
        // 분배 작업과 같은 잠금 순서. 연속 클릭이 서로 다른 요청이어도 원본별로 직렬화한다.
        Lead source = leads.lockForOutbound(sourceId).orElseThrow(LeadTransferService::missing);
        Form from = forms.findByIdAndOwnerId(source.getFormId(), ownerId).orElseThrow(LeadTransferService::missing);
        if (source.getDeletedAt() != null) throw new InvalidSubmissionException("휴지통에 있는 리드는 접수할 수 없습니다.");
        if (from.getId().equals(request.targetFormId())) throw new InvalidSubmissionException("다른 리드폼을 선택해주세요.");

        Form target = forms.lockForRouting(request.targetFormId())
                .filter(f -> ownerId.equals(f.getOwnerId())).orElseThrow(LeadTransferService::missing);
        var existing = transfers.findBySourceLeadIdAndTargetFormId(sourceId, target.getId());
        if (existing.isPresent()) {
            throw new InvalidSubmissionException("선택한 리드폼에 이미 접수된 리드입니다. 새 리드 #" + existing.get().targetLeadId());
        }
        if (!request.targetUpdatedAt().equals(target.getUpdatedAt())) {
            throw new InvalidSubmissionException("받는 리드폼의 설정이 변경됐습니다. 폼을 다시 선택하고 매핑을 확인해주세요.");
        }
        boolean send = Boolean.TRUE.equals(request.sendOutbound());
        boolean single = send && outbound.singleActive(target);
        if (send && !single && !OutboundTarget.active(target)) {
            throw new InvalidSubmissionException("받는 리드폼의 외부 DB 전송이 꺼져 있습니다. 설정을 다시 확인해주세요.");
        }

        var answers = TransferAnswers.build(source, target, request);
        leadService.checkDuplicates(target, answers, source.getSubmitterIp());
        Lead created = newLead(source, target, answers);
        if (single) created.expectSingleResult();
        leads.save(created);
        transfers.save(new LeadTransfer(sourceId, created));

        String delivery = send ? "외부 DB 전송 요청" : "접수 시 외부 DB 전송 안 함";
        notes.save(new LeadNote(sourceId, ownerId, LeadNote.KIND_SYSTEM,
                "다른 리드폼으로 접수 · " + target.getName() + " (폼 #" + target.getId()
                        + ") · 새 리드 #" + created.getId() + " · " + delivery));
        notes.save(new LeadNote(created.getId(), ownerId, LeadNote.KIND_SYSTEM,
                "다른 리드폼에서 접수 · " + from.getName() + " (폼 #" + from.getId()
                        + ") · 원본 리드 #" + sourceId + " · " + delivery));

        // 수기 등록처럼 새 고객 알림·광고 전환은 실행하지 않는다. 외부 전송은 이 요청에서 선택한 경우만.
        if (send) leadService.dispatchOutbound(target, created);
        return LeadResponse.from(created);
    }

    private static Lead newLead(Lead source, Form target, List<Map<String, Object>> answers) {
        Lead lead = new Lead();
        lead.setFormId(target.getId());
        lead.setAnswers(answers);
        lead.setCategory(target.getCategory());
        lead.setLeadValue(LeadValues.of(target.getSettingsConfig()));
        lead.setGroupTag("transfer");
        lead.setPhoneVerified(false);
        lead.setConsents(List.of());
        // 유입 정보는 원본의 실제 방문 기록만 쓴다. 접수 시각은 새 리드 생성 시각이다.
        lead.setLandingPageId(source.getLandingPageId());
        lead.setUtm(JsonCopies.map(source.getUtm()));
        lead.setSubmitterIp(source.getSubmitterIp());
        lead.setUserAgent(source.getUserAgent());
        lead.setDevice(source.getDevice());
        lead.setOs(source.getOs());
        lead.setBrowser(source.getBrowser());
        lead.setLanguage(source.getLanguage());
        lead.setReferer(source.getReferer());
        return lead;
    }

    private static NotFoundException missing() {
        return new NotFoundException("리드 또는 리드폼을 찾을 수 없습니다.");
    }
}
