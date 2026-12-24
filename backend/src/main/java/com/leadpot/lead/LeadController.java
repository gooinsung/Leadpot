package com.leadpot.lead;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import com.leadpot.lead.dto.BulkLeadRequest;
import com.leadpot.lead.dto.ImportResult;
import com.leadpot.lead.dto.InboxResponse;
import com.leadpot.lead.dto.LeadExportRequest;
import com.leadpot.lead.dto.LeadNoteResponse;
import com.leadpot.lead.dto.LeadResponse;
import com.leadpot.lead.dto.LeadTransferRequest;
import com.leadpot.lead.dto.ManualLeadRequest;
import com.leadpot.lead.dto.UtmFacet;

import jakarta.validation.Valid;

/** 리드 조회·관리 API (로그인 필요, 본인 리드폼의 리드만 K5). */
@RestController
@RequestMapping("/api/leads")
public class LeadController {

    private final LeadService leadService;
    private final LeadTransferService transferService;
    private final LeadExcelService excelService;
    private final LeadStatusOptionsService statusOptionsService;
    private final com.leadpot.form.FormService formService;
    private final com.leadpot.advertiser.AdvertiserLeadActivityService advertiserActivityService;

    public LeadController(LeadService leadService, LeadTransferService transferService, LeadExcelService excelService,
            LeadStatusOptionsService statusOptionsService, com.leadpot.form.FormService formService,
            com.leadpot.advertiser.AdvertiserLeadActivityService advertiserActivityService) {
        this.leadService = leadService;
        this.transferService = transferService;
        this.excelService = excelService;
        this.statusOptionsService = statusOptionsService;
        this.formService = formService;
        this.advertiserActivityService = advertiserActivityService;
    }

    @GetMapping
    public List<LeadResponse> list(@AuthenticationPrincipal Jwt jwt, @RequestParam Long formId,
            @RequestParam(required = false) String status,
            @RequestParam(required = false) String q,
            @RequestParam(required = false, defaultValue = "false") boolean trashed) {
        return leadService.list(userId(jwt), formId, status, q, trashed);
    }

    /** 대시보드 카운트. todayNew = 오늘(KST) 접수된 리드 수('신규 리드' 카드). */
    @GetMapping("/count")
    public Map<String, Long> count(@AuthenticationPrincipal Jwt jwt) {
        return Map.of("total", leadService.countByOwner(userId(jwt)),
                "todayNew", leadService.countTodayByOwner(userId(jwt)));
    }

    /** 대시보드 '접수 페이스' — 오늘 지금까지 접수 vs 어제 이시간 · 평상시(최근 7일 평균) 이시간. */
    @GetMapping("/pace")
    public com.leadpot.lead.dto.LeadPaceResponse pace(@AuthenticationPrincipal Jwt jwt) {
        return leadService.pace(userId(jwt));
    }

    /** 대시보드 '리드폼별 오늘 추이' — 리드폼마다 오늘 vs 어제 · 최근 7일(같은 시간대 + 하루 평균). */
    @GetMapping("/pace/forms")
    public com.leadpot.lead.dto.FormPaceResponse formPace(@AuthenticationPrincipal Jwt jwt) {
        return leadService.formPace(userId(jwt));
    }

    /**
     * 통합 인박스(U1): 내 모든 리드폼의 리드를 한 스트림으로. 필터·페이징 + 사이드 rail 카운트.
     * unseen=true 면 미확인(신규 NEW)만.
     */
    @GetMapping("/inbox")
    public InboxResponse inbox(@AuthenticationPrincipal Jwt jwt,
            @RequestParam(required = false) String status,
            @RequestParam(required = false) String q,
            @RequestParam(required = false) Long formId,
            @RequestParam(required = false) String category,
            @RequestParam(required = false) String from,
            @RequestParam(required = false) String to,
            @RequestParam(required = false) String utmKey,
            @RequestParam(required = false) String utmValue,
            @RequestParam(required = false, defaultValue = "false") boolean unseen,
            @RequestParam(required = false, defaultValue = "false") boolean today,
            @RequestParam(required = false, defaultValue = "false") boolean outboundFailed,
            @RequestParam(required = false) String outboundTargetId,
            @RequestParam(required = false, defaultValue = "false") boolean outboundHeld,
            @RequestParam(name = "tag", required = false) List<String> tags,
            @RequestParam(required = false) String tagMode,
            @RequestParam(required = false) Integer page,
            @RequestParam(required = false) Integer size) {
        return leadService.inbox(userId(jwt), status, q, formId, category, from, to, utmKey, utmValue, unseen, today,
                outboundFailed, tags, tagMode, page, size, outboundTargetId, outboundHeld);
    }

    /** 리드 단건 상세(본인 리드폼만). */
    @GetMapping("/{id}")
    public LeadResponse getOne(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        return leadService.getOne(userId(jwt), id);
    }

    /** 다른 리드폼으로 접수. 원본은 보존하고 받는 폼의 항목으로 새 리드를 만든다. */
    @PostMapping("/{id}/transfer")
    public ResponseEntity<LeadResponse> transfer(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id,
            @Valid @RequestBody LeadTransferRequest request) {
        return ResponseEntity.status(201).body(transferService.transfer(userId(jwt), id, request));
    }

    /** 아웃바운드 웹훅(외부 API 전달) 재시도 — 그 자리에서 다시 호출하고 최신 결과를 담아 돌려준다. */
    @PostMapping("/{id}/webhook-out/retry")
    public LeadResponse retryOutboundWebhook(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id,
            @RequestParam(required = false) String targetId) {
        return leadService.retryOutboundWebhook(userId(jwt), id, targetId);
    }

    public record RandomSchedule(List<Long> ids, java.time.Instant start, java.time.Instant end) {}

    @PostMapping("/webhook-out/schedule-random")
    public Map<String, Integer> scheduleRandom(@AuthenticationPrincipal Jwt jwt, @RequestParam Long formId,
            @RequestBody RandomSchedule body) {
        return Map.of("scheduled", leadService.scheduleRandomOutbound(userId(jwt), formId, body.ids(), body.start(), body.end()));
    }

    @PutMapping("/{id}/webhook-out/schedule")
    public LeadResponse scheduleOutbound(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id,
            @RequestParam java.time.Instant at) {
        return leadService.scheduleOutbound(userId(jwt), id, at);
    }

    @DeleteMapping("/{id}/webhook-out/schedule")
    public LeadResponse cancelOutbound(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        return leadService.scheduleOutbound(userId(jwt), id, null);
    }

    @PostMapping("/{id}/webhook-out/review")
    public LeadResponse markOutboundForReview(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        return leadService.reviewOutboundWebhook(userId(jwt), id, true);
    }

    @DeleteMapping("/{id}/webhook-out/review")
    public LeadResponse clearOutboundReview(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        return leadService.reviewOutboundWebhook(userId(jwt), id, false);
    }

    /** 외부 API 전달 실패·보류 확인처리 — 인박스 '전달 실패·미확인' 보기에서 뺀다(결과는 그대로). */
    @PostMapping("/{id}/webhook-out/ack")
    public LeadResponse ackOutboundWebhook(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        return leadService.ackOutboundWebhook(userId(jwt), id, true);
    }

    /** 외부 API 전달 실패·보류 확인처리 취소 — 다시 '전달 실패·미확인' 보기에 보인다. */
    @DeleteMapping("/{id}/webhook-out/ack")
    public LeadResponse unackOutboundWebhook(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        return leadService.ackOutboundWebhook(userId(jwt), id, false);
    }

    /** 외부 API 전달 연동을 켜기 전에 들어온(한 번도 전송 안 된) 리드 수 — 일괄 전송 확인창용. */
    @GetMapping("/webhook-out/unsent")
    public com.leadpot.lead.dto.OutboundUnsentResponse outboundUnsent(@AuthenticationPrincipal Jwt jwt,
            @RequestParam Long formId,
            @RequestParam(required = false) String from,
            @RequestParam(required = false) String to) {
        return leadService.countOutboundUnsent(userId(jwt), formId, from, to);
    }

    /** 미전송 리드를 지금 일괄 전송(비동기, 한 건씩). 큐에 넣은 건수와 남은 건수를 돌려준다. */
    @PostMapping("/webhook-out/send-unsent")
    public com.leadpot.lead.dto.OutboundUnsentResponse sendOutboundUnsent(@AuthenticationPrincipal Jwt jwt,
            @jakarta.validation.Valid @RequestBody com.leadpot.lead.dto.OutboundUnsentRequest req) {
        return leadService.sendOutboundUnsent(userId(jwt), req.formId(), req.from(), req.to());
    }

    /**
     * 이 리드를 <b>광고주가 보기는 했는지</b>(V33). 요약(최초/최근 열람·열람 횟수·행동 여부)과 시간순 이력.
     * 마케터 전용이다 — 광고주 화면에는 확인 여부를 노출하지 않는다.
     */
    @GetMapping("/{id}/advertiser-activity")
    public com.leadpot.advertiser.dto.LeadAdvertiserActivityResponse advertiserActivity(
            @AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        return advertiserActivityService.of(userId(jwt), id);
    }

    /** 리드 메모/이력 목록. */
    @GetMapping("/{id}/notes")
    public List<LeadNoteResponse> notes(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        return leadService.listNotes(userId(jwt), id);
    }

    /**
     * 사용자 메모 추가. body: {"body":"...", "shared":true|false}.
     * shared=true → 광고주메모(광고주와 공유), false(기본) → 마케터메모(마케터만).
     */
    @PostMapping("/{id}/notes")
    public LeadNoteResponse addNote(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id,
            @RequestBody Map<String, Object> body) {
        boolean shared = Boolean.TRUE.equals(body.get("shared"))
                || "true".equalsIgnoreCase(String.valueOf(body.get("shared")));
        return leadService.addNote(userId(jwt), id,
                body.get("body") == null ? null : body.get("body").toString(), shared);
    }

    /** 메모 삭제(사용자 메모만). */
    @DeleteMapping("/{id}/notes/{noteId}")
    public ResponseEntity<Void> deleteNote(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id,
            @PathVariable Long noteId) {
        leadService.deleteNote(userId(jwt), id, noteId);
        return ResponseEntity.noContent().build();
    }

    /**
     * 리드 답변 수정(마케터 전용). body: {"라벨":"값", ...} — 보낸 항목만 바뀐다.
     * 바뀐 내용은 마케터 전용 자동 이력으로 남고, 구글시트·외부 API 로는 다시 보내지 않는다.
     */
    @PutMapping("/{id}/answers")
    public LeadResponse updateAnswers(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id,
            @RequestBody Map<String, String> answers) {
        return leadService.updateAnswers(userId(jwt), id, answers);
    }

    /** 리드 태그 교체. body: {"tags": ["VIP", ...]} */
    @PutMapping("/{id}/tags")
    public LeadResponse updateTags(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id,
            @RequestBody Map<String, List<String>> body) {
        return leadService.updateTags(userId(jwt), id, body.get("tags"));
    }

    /**
     * 리드 상태 변경 — 통합 축 V29 (신규/유효/무효/커스텀 · AS요청은 AS 플로우 전용).
     * body: {"status":"VALID"} 또는 {"status":"CUSTOM","customStatusId":3}
     */
    @PatchMapping("/{id}/status")
    public ResponseEntity<Void> updateStatus(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id,
            @RequestBody Map<String, Object> body) {
        leadService.updateStatus(userId(jwt), id,
                body.get("status") == null ? null : body.get("status").toString(),
                asLong(body.get("customStatusId")));
        return ResponseEntity.noContent().build();
    }

    /** 이 리드의 AS 이력(최신순) — 사유·증빙·처리 결과. */
    @GetMapping("/{id}/as-requests")
    public java.util.List<com.leadpot.lead.dto.LeadAsRequestResponse> asHistory(
            @AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        return leadService.asHistory(userId(jwt), id);
    }

    /**
     * AS 해소(마케터). body: {"accept":true|false, "note":"..."}.
     * 인정 → 리드 무효(차감분 환급) / 거부 → 리드 유효 확정.
     */
    @PostMapping("/{id}/as-resolve")
    public com.leadpot.lead.dto.LeadAsRequestResponse resolveAs(@AuthenticationPrincipal Jwt jwt,
            @PathVariable Long id, @RequestBody Map<String, Object> body) {
        boolean accept = Boolean.TRUE.equals(body.get("accept"))
                || "true".equalsIgnoreCase(String.valueOf(body.get("accept")));
        return leadService.resolveAs(userId(jwt), id, accept,
                body.get("note") == null ? null : body.get("note").toString());
    }

    /** 상태 선택지(고정 4 + 이 폼 광고주의 커스텀). 사이드패널·필터가 쓴다. */
    @GetMapping("/status-options")
    public java.util.List<LeadStatusOptionsService.StatusOption> statusOptions(
            @AuthenticationPrincipal Jwt jwt, @RequestParam Long formId) {
        formService.get(userId(jwt), formId); // 소유권 확인(아니면 404)
        return statusOptionsService.optionsForForm(formId);
    }

    private static Long asLong(Object v) {
        if (v == null) {
            return null;
        }
        try {
            return Long.valueOf(v.toString());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /** 일괄 상태변경(U2). body: {"ids":[...], "status":"..."}. 처리 건수 반환. */
    @PatchMapping("/bulk/status")
    public Map<String, Integer> bulkStatus(@AuthenticationPrincipal Jwt jwt, @RequestBody BulkLeadRequest req) {
        return Map.of("updated",
                leadService.bulkUpdateStatus(userId(jwt), req.ids(), req.status(), req.customStatusId()));
    }

    /**
     * 마케터 열람 표시 일괄 변경(V32). body: {"ids":[...]}. 처리 건수 반환.
     *
     * <p>'미확인'은 리드 상태가 아니라 <b>내가 이 리드를 봤는지</b>다 — 상태는 광고주도 바꾸므로
     * 열람 여부의 근거가 될 수 없다. 상태는 전혀 건드리지 않는다.
     */
    /** 일괄 분야 지정/해제(V35) — category 가 비어 있으면 해제. 과거 리드 소급은 이 경로로만. */
    @PatchMapping("/bulk/category")
    public Map<String, Integer> bulkCategory(@AuthenticationPrincipal Jwt jwt, @RequestBody BulkLeadRequest req) {
        return Map.of("updated", leadService.bulkUpdateCategory(userId(jwt), req.ids(), req.category()));
    }

    @PostMapping("/bulk/seen")
    public Map<String, Integer> bulkSeen(@AuthenticationPrincipal Jwt jwt, @RequestBody BulkLeadRequest req) {
        return Map.of("updated", leadService.markSeen(userId(jwt), req.ids(), true));
    }

    /** 다시 '미확인'으로 되돌리기(나중에 처리하려고 남겨둘 때). body: {"ids":[...]}. */
    @PostMapping("/bulk/unseen")
    public Map<String, Integer> bulkUnseen(@AuthenticationPrincipal Jwt jwt, @RequestBody BulkLeadRequest req) {
        return Map.of("updated", leadService.markSeen(userId(jwt), req.ids(), false));
    }

    /** 일괄 휴지통 이동(U2). body: {"ids":[...]}. 처리 건수 반환. */
    @PostMapping("/bulk/trash")
    public Map<String, Integer> bulkTrash(@AuthenticationPrincipal Jwt jwt, @RequestBody BulkLeadRequest req) {
        return Map.of("trashed", leadService.bulkSoftDelete(userId(jwt), req.ids()));
    }

    /** 일괄 복원(휴지통 전체선택, 2026-08-08). body: {"ids":[...]}. */
    @PostMapping("/bulk/restore")
    public Map<String, Integer> bulkRestore(@AuthenticationPrincipal Jwt jwt, @RequestBody BulkLeadRequest req) {
        return Map.of("restored", leadService.bulkRestore(userId(jwt), req.ids()));
    }

    /** 일괄 영구 삭제(휴지통 전용, 되돌릴 수 없음). body: {"ids":[...]}. */
    @PostMapping("/bulk/permanent")
    public Map<String, Integer> bulkPermanent(@AuthenticationPrincipal Jwt jwt, @RequestBody BulkLeadRequest req) {
        return Map.of("deleted", leadService.bulkPermanentDelete(userId(jwt), req.ids()));
    }

    /** 휴지통으로 이동(soft delete). */
    @DeleteMapping("/{id}")
    public ResponseEntity<Void> softDelete(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        leadService.softDelete(userId(jwt), id);
        return ResponseEntity.noContent().build();
    }

    /** 휴지통에서 복원. */
    @PostMapping("/{id}/restore")
    public ResponseEntity<Void> restore(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        leadService.restore(userId(jwt), id);
        return ResponseEntity.noContent().build();
    }

    /** 영구 삭제(되돌릴 수 없음). */
    @DeleteMapping("/{id}/permanent")
    public ResponseEntity<Void> permanentDelete(@AuthenticationPrincipal Jwt jwt, @PathVariable Long id) {
        leadService.permanentDelete(userId(jwt), id);
        return ResponseEntity.noContent().build();
    }

    /** 내보내기 가능한 컬럼 목록(선택 UI용). */
    @GetMapping("/columns")
    public List<String> exportColumns(@AuthenticationPrincipal Jwt jwt, @RequestParam Long formId) {
        return leadService.exportColumns(userId(jwt), formId);
    }

    /**
     * 유입 파라미터 facet(필터 드롭다운 옵션) — 키별 값·건수. formId 없으면 내 모든 폼.
     * 옵션은 필터와 무관하게 전체 기준이다(값을 고른 뒤에도 다른 값이 드롭다운에 남게).
     */
    @GetMapping("/utm-facets")
    public List<UtmFacet> utmFacets(@AuthenticationPrincipal Jwt jwt,
            @RequestParam(required = false) Long formId) {
        return leadService.utmFacets(userId(jwt), formId);
    }

    /**
     * 리드 내보내기. 본문: format=csv(기본)|xlsx, columns=선택 컬럼(생략 시 전체), ids=선택 리드(생략 시 전체).
     * xlsx 는 모든 셀 텍스트 서식(날짜·번호 자동변환 방지), csv 는 엑셀 호환 UTF-8 BOM.
     * ids 로 현재 화면 필터가 적용된 리드만 내보낼 수 있다(POST 로 긴 목록 전송).
     */
    @PostMapping("/export")
    public ResponseEntity<byte[]> export(@AuthenticationPrincipal Jwt jwt, @RequestParam Long formId,
            @RequestBody(required = false) LeadExportRequest req) {
        Long uid = userId(jwt);
        String format = (req == null || req.format() == null) ? "csv" : req.format();
        List<String> columns = req == null ? null : req.columns();
        List<Long> ids = req == null ? null : req.ids();
        if ("xlsx".equalsIgnoreCase(format)) {
            byte[] body = excelService.dataXlsx("리드", leadService.exportMatrix(uid, formId, columns, ids));
            return ResponseEntity.ok()
                    .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"leads_" + formId + ".xlsx\"")
                    .contentType(MediaType.parseMediaType(
                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
                    .body(body);
        }
        String csv = leadService.exportCsv(uid, formId, columns, ids);
        byte[] bom = new byte[] { (byte) 0xEF, (byte) 0xBB, (byte) 0xBF };
        byte[] body = csv.getBytes(StandardCharsets.UTF_8);
        byte[] out = new byte[bom.length + body.length];
        System.arraycopy(bom, 0, out, 0, bom.length);
        System.arraycopy(body, 0, out, bom.length, body.length);
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"leads_" + formId + ".csv\"")
                .contentType(MediaType.parseMediaType("text/csv; charset=UTF-8"))
                .body(out);
    }

    /** 리드폼 기본 양식 다운로드(format=xlsx|csv). 헤더=리드폼 항목 라벨. */
    @GetMapping("/template")
    public ResponseEntity<byte[]> template(@AuthenticationPrincipal Jwt jwt, @RequestParam Long formId,
            @RequestParam(required = false, defaultValue = "xlsx") String format) {
        List<String> cols = leadService.templateColumns(userId(jwt), formId);
        boolean csv = "csv".equalsIgnoreCase(format);
        byte[] body = csv ? excelService.templateCsv(cols) : excelService.templateXlsx(cols);
        String ext = csv ? "csv" : "xlsx";
        String contentType = csv
                ? "text/csv; charset=UTF-8"
                : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"lead_template_" + formId + "." + ext + "\"")
                .contentType(MediaType.parseMediaType(contentType))
                .body(body);
    }

    /** 엑셀/CSV 파일로 리드 일괄 등록. 결과 요약(등록/실패/사유) 반환. */
    @PostMapping("/import")
    public ImportResult importLeads(@AuthenticationPrincipal Jwt jwt, @RequestParam Long formId,
            @RequestParam("file") MultipartFile file) throws IOException {
        List<Map<String, String>> rows = excelService.parse(file.getOriginalFilename(), file.getBytes());
        return leadService.importRows(userId(jwt), formId, rows);
    }

    /**
     * 수기 등록(K7): 리드 조회 화면에서 항목을 직접 입력해 리드 1건 추가. body: {"라벨":"값", ...}.
     * 실제 폼 제출과 달리 마케터·광고주에게 알림이 가지 않는다.
     */
    @PostMapping("/manual")
    public LeadResponse manualCreate(@AuthenticationPrincipal Jwt jwt, @RequestParam Long formId,
            @RequestBody Map<String, String> answers) {
        return leadService.manualCreate(userId(jwt), formId, answers, null);
    }

    /** 기존 라벨→값 API와 구분해 시스템 값을 답변으로 오인하지 않게 한다. */
    @PostMapping("/manual/with-system-values")
    public LeadResponse manualCreateWithSystemValues(@AuthenticationPrincipal Jwt jwt, @RequestParam Long formId,
            @RequestBody ManualLeadRequest request) {
        return leadService.manualCreate(userId(jwt), formId, request.answers(), request.systemValues());
    }

    private Long userId(Jwt jwt) {
        return Long.valueOf(jwt.getSubject());
    }
}
