-- 성공한 외부 전송을 마케터가 미확인으로 표시한 시각. 기존 성공 건은 표시하지 않는다.
ALTER TABLE leads ADD COLUMN outbound_webhook_review_at TIMESTAMP;
