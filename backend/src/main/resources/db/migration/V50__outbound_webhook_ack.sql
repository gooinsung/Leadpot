-- 외부 API 전달 실패 '확인처리'(2026-12-01 사용자 지시).
-- 중복 접수(409 duplicate_recent)처럼 다시 보내도 소용없는 실패는 마케터가 확인했다고 표시해
-- 인박스 '전달 실패' 보기·숫자에서 뺀다. 결과(status/code/response)는 그대로 남긴다 — 숨김 표시일 뿐이다.
-- 다시 전송(재시도·일괄 전송)해서 새 결과가 기록되면 NULL 로 되돌아간다(새로 실패하면 다시 보인다).
-- NULL = 확인처리 안 함.

ALTER TABLE leads
    ADD COLUMN outbound_webhook_acked_at TIMESTAMP;
