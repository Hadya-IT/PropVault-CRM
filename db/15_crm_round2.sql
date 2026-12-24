-- Hadya CRM — round 2 (24 Dec 2026): attachments, Google reviews, H-Gourmet payments, Capsule labels, deals backfill.
--   node scripts/run-sql.js ../db/15_crm_round2.sql      (run once; steps 4-6 are safe to re-run)

-- 1. Files on a lead (quotations, contracts, IDs). Kept in the DB so backups cover them; 10 MB limit in the API.
CREATE TABLE lead_attachments (
  id           NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity_id    NUMBER         NOT NULL REFERENCES entities(id),
  lead_id      NUMBER         NOT NULL REFERENCES leads(id),
  file_name    VARCHAR2(200)  NOT NULL,
  mime_type    VARCHAR2(100)  NOT NULL,
  size_bytes   NUMBER         NOT NULL,
  content      BLOB           NOT NULL,
  uploaded_by  NUMBER REFERENCES app_users(id),
  created_at   TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
  deleted_at   TIMESTAMP WITH TIME ZONE
);
CREATE INDEX ix_lead_attach ON lead_attachments (lead_id, deleted_at);

-- 2. Google rating per entity, written by scripts/sync-google-reviews.js
CREATE TABLE entity_reviews (
  entity_id    NUMBER         NOT NULL REFERENCES entities(id),
  source       VARCHAR2(20)   DEFAULT 'GOOGLE' NOT NULL,
  rating       NUMBER(3,2),
  review_count NUMBER         DEFAULT 0 NOT NULL,
  fetched_at   TIMESTAMP WITH TIME ZONE DEFAULT SYSTIMESTAMP NOT NULL,
  CONSTRAINT pk_entity_reviews PRIMARY KEY (entity_id, source)
);

-- 3. Ad spend rows carry where they came from (MANUAL | META_API | GOOGLE_API)
CREATE INDEX ix_ad_spend_src ON ad_spend (source, spend_month);

-- 4. H-Gourmet payment status and amount paid (drives the Payment Status card)
MERGE INTO field_definitions t USING (SELECT em.id emid FROM entity_modules em JOIN entities e ON e.id=em.entity_id WHERE e.code='HGR' AND em.module_code='leads') s ON (t.entity_module_id=s.emid AND t.field_key='payment_status') WHEN MATCHED THEN UPDATE SET t.label='Payment status', t.field_type='select', t.options='["Not invoiced", "Pending", "Partially paid", "Paid"]', t.show_in_list=1, t.sort_order=70 WHEN NOT MATCHED THEN INSERT (entity_module_id,field_key,label,field_type,options,required,show_in_list,sort_order) VALUES (s.emid,'payment_status','Payment status','select','["Not invoiced", "Pending", "Partially paid", "Paid"]',0,1,70);
MERGE INTO field_definitions t USING (SELECT em.id emid FROM entity_modules em JOIN entities e ON e.id=em.entity_id WHERE e.code='HGR' AND em.module_code='leads') s ON (t.entity_module_id=s.emid AND t.field_key='amount_paid') WHEN MATCHED THEN UPDATE SET t.label='Amount paid (SAR)', t.field_type='number', t.options=NULL, t.sort_order=71 WHEN NOT MATCHED THEN INSERT (entity_module_id,field_key,label,field_type,options,required,show_in_list,sort_order) VALUES (s.emid,'amount_paid','Amount paid (SAR)','number',NULL,0,0,71);

-- 5. Old Capsule source labels (JS - Office, Other, DH ...) are not marketing channels: show them as one bucket,
--    keep the original value in attrs.capsule_source.
UPDATE leads l
   SET l.attrs = JSON_MERGEPATCH(NVL(l.attrs, '{}'), JSON_OBJECT('capsule_source' VALUE l.lead_source) RETURNING CLOB),
       l.lead_source = 'Capsule (old)'
 WHERE l.source = 'CAPSULE' AND l.lead_source IS NOT NULL AND l.lead_source <> 'Capsule (old)'
   AND NOT EXISTS (SELECT 1 FROM entity_options o WHERE o.entity_id = l.entity_id AND o.list_code = 'lead_source' AND o.value = l.lead_source);

-- 6. A deal for every won lead that has none (Capsule wins had no deal row, so Deals showed Won 0 against 141 signed)
INSERT INTO deals (entity_id, lead_id, contact_id, unit_id, name, deal_type, status, amount, close_date, source, external_id)
SELECT l.entity_id, l.id, l.contact_id, l.unit_id, SUBSTR(l.name, 1, 200),
       CASE e.code WHEN 'HMC' THEN 'Service' WHEN 'HGR' THEN 'Service' WHEN 'MVP' THEN 'Other' ELSE 'Lease' END, 'Won', l.value_amount,
       TRUNC(CAST(NVL(l.closed_at, l.updated_at) AS DATE)), 'BACKFILL', 'lead:' || l.id
  FROM leads l JOIN entity_stages s ON s.id = l.stage_id JOIN entities e ON e.id = l.entity_id
 WHERE s.is_won = 1 AND l.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM deals d WHERE d.lead_id = l.id AND d.deleted_at IS NULL);

COMMIT;
