-- 폼별 통계 알림의 다음 집계 마감. 기존 리드폼은 모두 비활성 상태로 시작한다.
ALTER TABLE forms ADD COLUMN telegram_summary_at TIMESTAMP WITH TIME ZONE;
CREATE INDEX idx_forms_telegram_summary ON forms (telegram_summary_at, id)
    WHERE telegram_summary_at IS NOT NULL;
