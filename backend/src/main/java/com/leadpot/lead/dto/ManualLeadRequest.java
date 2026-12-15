package com.leadpot.lead.dto;

import java.util.Map;

/** 답변 라벨이 시스템 값 이름과 같아도 서로 덮어쓰지 않게 분리한다. */
public record ManualLeadRequest(Map<String, String> answers, SystemValues systemValues) {
    /** submittedAt은 한국 시간으로 입력한 datetime-local 값이다. */
    public record SystemValues(String ip, String submittedAt, String userAgent, String referer) {}
}
