CREATE TABLE single_outbound_balances (
    form_id BIGINT PRIMARY KEY REFERENCES forms(id) ON DELETE CASCADE,
    quota_day DATE NOT NULL,
    daily_used BIGINT NOT NULL,
    monthly_used BIGINT NOT NULL
);
