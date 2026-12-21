package com.leadpot.lead;

import java.time.LocalDate;

import com.leadpot.integration.OutboundTarget;

import jakarta.persistence.*;

/** 업체별 성공 수와 미확정 수를 분리한다. 재시도와 자정 이후 결과 확인도 최초 전송일에 귀속한다. */
@Entity
@Table(name = "outbound_balances", uniqueConstraints = @UniqueConstraint(columnNames = {"form_id", "target_id"}))
class OutboundBalance {
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    @Column(name = "form_id", nullable = false)
    private Long formId;
    @Column(name = "target_id", nullable = false, length = 36)
    String targetId;
    @Column(name = "quota_day", nullable = false)
    LocalDate day;
    long today;
    long total;
    long pendingToday;
    long pendingTotal;
    long lastTurn;
    LocalDate pausedOn;

    protected OutboundBalance() {}

    OutboundBalance(Long formId, String targetId, LocalDate day) {
        this.formId = formId;
        this.targetId = targetId;
        this.day = day;
    }

    void roll(LocalDate date) {
        if (date.isAfter(day)) {
            day = date;
            today = pendingToday = lastTurn = 0;
        }
    }

    void reserve(long turn) {
        pendingToday++;
        pendingTotal++;
        if (turn > 0) lastTurn = turn;
    }

    boolean settle(OutboundTarget t, LocalDate sentOn, boolean success) {
        pendingTotal--;
        boolean sameDay = day.equals(sentOn);
        if (sameDay) pendingToday--;
        if (!success) return false;
        total++;
        if (sameDay) today++;
        if (t == null) return false;
        boolean daily = sameDay && t.dailyLimit() != null && today == t.dailyLimit();
        if (daily && !t.autoResume()) pausedOn = day;
        return daily || (t.totalLimit() != null && total == t.totalLimit());
    }

    OutboundProgress.Stats stats(OutboundTarget t, LocalDate date) {
        long done = date.equals(day) ? today : 0;
        long held = date.equals(day) ? pendingToday : 0;
        String state;
        if (!t.enabled()) state = "DISABLED";
        else if (t.totalLimit() != null && total >= t.totalLimit()) state = "TOTAL";
        else if (t.dailyLimit() != null && done >= t.dailyLimit()) state = "DAILY";
        else if (!t.autoResume() && t.dailyLimit() != null && pausedOn != null && pausedOn.isBefore(date)) state = "PAUSED";
        else if ((t.totalLimit() != null && total + pendingTotal >= t.totalLimit())
                || (t.dailyLimit() != null && done + held >= t.dailyLimit())) state = "BUSY";
        else state = "ACTIVE";
        return new OutboundProgress.Stats(targetId, t.name(), done, total, pendingTotal,
                t.dailyLimit(), t.totalLimit(), state);
    }
}
