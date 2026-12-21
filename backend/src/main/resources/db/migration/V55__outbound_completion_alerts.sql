-- 일일 목표는 한국 날짜별, 누적 목표는 전체 기간에 한 번만 알림 대상을 선점한다.
CREATE TABLE outbound_completion_alerts (
    form_id BIGINT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    target_id VARCHAR(36) NOT NULL,
    period_key VARCHAR(10) NOT NULL,
    PRIMARY KEY (form_id, target_id, period_key)
);
