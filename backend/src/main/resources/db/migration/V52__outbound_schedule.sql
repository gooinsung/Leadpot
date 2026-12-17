-- 한 리드당 대기 중인 예약은 하나. 이전 전송 결과는 예약 실행 시까지 보존한다.
ALTER TABLE leads ADD COLUMN outbound_scheduled_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE leads ADD COLUMN outbound_target_hash VARCHAR(64);
CREATE INDEX idx_leads_outbound_due ON leads (outbound_scheduled_at, id)
    WHERE outbound_scheduled_at IS NOT NULL;
ALTER TABLE leads ADD COLUMN outbound_window_end TIMESTAMP WITH TIME ZONE;
