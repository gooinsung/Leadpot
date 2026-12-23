-- 같은 원본을 같은 리드폼에 중복 접수하지 않는다. 기존 리드·웹훅·전송 설정은 변경하지 않는다.
CREATE TABLE lead_transfers (
    target_lead_id BIGINT PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE,
    source_lead_id BIGINT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    target_form_id BIGINT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    UNIQUE (source_lead_id, target_form_id)
);
