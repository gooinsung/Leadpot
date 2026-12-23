package com.leadpot.integration;

import java.time.LocalDate;
import java.time.YearMonth;

import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

@Entity
@Table(name = "single_outbound_balances")
class SingleOutboundBalance {
    @Id Long formId;
    LocalDate quotaDay;
    long dailyUsed;
    long monthlyUsed;

    protected SingleOutboundBalance() {}

    SingleOutboundBalance(Long formId, LocalDate day) {
        this.formId = formId;
        this.quotaDay = day;
    }

    void release(LocalDate day) {
        if (quotaDay.equals(day)) dailyUsed--;
        if (YearMonth.from(quotaDay).equals(YearMonth.from(day))) monthlyUsed--;
    }

    String reserve(LocalDate day, Integer daily, Integer monthly) {
        if (!YearMonth.from(quotaDay).equals(YearMonth.from(day))) monthlyUsed = 0;
        if (!quotaDay.equals(day)) dailyUsed = 0;
        quotaDay = day;
        if (monthly != null && monthlyUsed >= monthly) return "월간 전송 한도에 도달해 전송하지 않았습니다.";
        if (daily != null && dailyUsed >= daily) return "일일 전송 한도에 도달해 전송하지 않았습니다.";
        dailyUsed++;
        monthlyUsed++;
        return null;
    }
}
