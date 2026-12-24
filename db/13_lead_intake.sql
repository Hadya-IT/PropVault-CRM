-- Hadya CRM — lead webhooks (Meta Lead Ads, Google Ads lead forms), 24 Dec 2026. Run once.
--   node scripts/run-sql.js ../db/13_lead_intake.sql
-- 1. One CRM lead per Meta / Google lead id (webhook retries never create duplicates)
CREATE UNIQUE INDEX ux_leads_intake ON leads (CASE WHEN source IN ('META','GOOGLE') THEN source || ':' || external_id END);

-- 2. Every webhook call, for troubleshooting ("why did this lead not arrive?"). Rows older than 90 days can be purged.
CREATE TABLE hook_events (
  id          NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider    VARCHAR2(20)  NOT NULL,
  external_id VARCHAR2(100),
  entity_code VARCHAR2(10),
  status      VARCHAR2(20)  NOT NULL,
  error_text  VARCHAR2(1000),
  payload     CLOB CHECK (payload IS JSON),
  created_at  TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
);
CREATE INDEX ix_hook_events_created ON hook_events (created_at);
