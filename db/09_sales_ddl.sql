-- Hadya CRM — sales pipeline structure for the approved workflows (Dec 2026).
-- RUN ONCE, before 10_approved_workflows.sql:
--   node scripts/run-sql.js ../db/09_sales_ddl.sql
-- Re-running errors on "column/table already exists", which is harmless.

-- Lead fields from the approved workflow maps
ALTER TABLE leads ADD (company VARCHAR2(200));
ALTER TABLE leads ADD (grade VARCHAR2(1) CHECK (grade IN ('A','B','C')));
ALTER TABLE leads ADD (service_type VARCHAR2(60));
ALTER TABLE leads ADD (move_in_date DATE);
ALTER TABLE leads ADD (lease_term VARCHAR2(40));
ALTER TABLE leads ADD (expected_close_date DATE);
ALTER TABLE leads ADD (lost_reason_id NUMBER REFERENCES lost_reasons(id));
ALTER TABLE leads ADD (lost_note VARCHAR2(1000));
ALTER TABLE leads ADD (stage_changed_at TIMESTAMP WITH TIME ZONE);
ALTER TABLE leads ADD (closed_at TIMESTAMP WITH TIME ZONE);

-- Fixed SAR value per stage (shown under each stage in the approved maps)
ALTER TABLE entity_stages ADD (stage_value NUMBER(14,2));

-- Every stage change. Drives "signed this period", trend, funnel and "vs last period".
CREATE TABLE lead_stage_history (
  id            NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity_id     NUMBER NOT NULL REFERENCES entities(id),
  lead_id       NUMBER NOT NULL REFERENCES leads(id),
  from_stage_id NUMBER REFERENCES entity_stages(id),
  to_stage_id   NUMBER NOT NULL REFERENCES entity_stages(id),
  changed_by    NUMBER REFERENCES app_users(id),
  changed_at    TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL
);
CREATE INDEX ix_lsh_lead   ON lead_stage_history (lead_id, changed_at);
CREATE INDEX ix_lsh_entity ON lead_stage_history (entity_id, changed_at, to_stage_id);

-- Per-entity pick lists (lead sources, service types, menu types ...). Admin-editable, no code change.
CREATE TABLE entity_options (
  id          NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity_id   NUMBER        NOT NULL REFERENCES entities(id),
  list_code   VARCHAR2(40)  NOT NULL,
  value       VARCHAR2(80)  NOT NULL,
  sort_order  NUMBER(5)     DEFAULT 0 NOT NULL,
  active      NUMBER(1)     DEFAULT 1 NOT NULL CHECK (active IN (0,1)),
  CONSTRAINT uq_entity_options UNIQUE (entity_id, list_code, value)
);

-- Marketing spend per entity, channel and month. Filled by hand now, by Meta/Google API later.
CREATE TABLE ad_spend (
  id          NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity_id   NUMBER        NOT NULL REFERENCES entities(id),
  channel     VARCHAR2(40)  NOT NULL,
  spend_month DATE          NOT NULL,
  amount      NUMBER(14,2)  DEFAULT 0 NOT NULL,
  source      VARCHAR2(20)  DEFAULT 'MANUAL' NOT NULL,
  updated_at  TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
  CONSTRAINT uq_ad_spend UNIQUE (entity_id, channel, spend_month)
);

CREATE INDEX ix_leads_created ON leads (entity_id, created_at);
CREATE INDEX ix_leads_close   ON leads (entity_id, expected_close_date);