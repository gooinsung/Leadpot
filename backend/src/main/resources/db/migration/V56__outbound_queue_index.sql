-- 기존 접수 쓰기를 막지 않도록 컬럼 추가 트랜잭션과 분리한다.
CREATE INDEX CONCURRENTLY idx_leads_route_queue ON leads (outbound_route_at, form_id, id) WHERE outbound_route_at IS NOT NULL;
