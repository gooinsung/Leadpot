package com.leadpot.lead;

import java.util.List;

/** URL, 매핑 등 비밀이 포함될 수 있는 설정은 통계 응답에 포함하지 않는다. */
public record OutboundProgress(String day, String nextId, List<Stats> targets) {
    public record Stats(String id, String name, long today, long total, long pending,
            Integer dailyLimit, Integer totalLimit, String state) {}
}
