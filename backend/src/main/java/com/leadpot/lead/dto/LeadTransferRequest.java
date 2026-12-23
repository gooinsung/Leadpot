package com.leadpot.lead.dto;

import java.time.Instant;
import java.util.Map;

import jakarta.validation.constraints.NotNull;

/** 받는 폼의 블록 ID별 최종 답변. 원본의 동의나 인증 여부는 요청으로 받지 않는다. */
public record LeadTransferRequest(
        @NotNull Long targetFormId,
        @NotNull Instant targetUpdatedAt,
        @NotNull Map<String, String> answers,
        Map<String, Integer> sourceIndices,
        Boolean sendOutbound) {
}
