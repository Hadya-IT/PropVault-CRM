-- Hadya CRM — data fix after 10_approved_workflows.sql (24 Dec 2026). Safe to re-run.
--   node scripts/run-sql.js ../db/11_capsule_dates_fix.sql
-- 10_approved_workflows.sql dated the history of already-won/lost leads with the Capsule IMPORT date,
-- so every old contract counted as "signed this period" (conversion showed 470% / 6200%).
-- The real dates are in attrs.capsule (closedOn, expectedCloseOn, lostReason); this copies them over.
-- Only touches the history rows the migration created (from_stage_id IS NULL AND changed_by IS NULL).

-- 1. Real close date on the migration's history rows for won / lost leads
UPDATE lead_stage_history h
   SET h.changed_at = (
         SELECT COALESCE(
                  FROM_TZ(CAST(JSON_VALUE(l.attrs, '$.capsule.closedOn' RETURNING DATE NULL ON ERROR) AS TIMESTAMP) + INTERVAL '12' HOUR, '+03:00'),
                  l.last_activity_at,
                  l.created_at)
           FROM leads l WHERE l.id = h.lead_id)
 WHERE h.from_stage_id IS NULL AND h.changed_by IS NULL
   AND EXISTS (SELECT 1 FROM entity_stages s WHERE s.id = h.to_stage_id AND (s.is_won = 1 OR s.is_lost = 1));

-- 2. Same date on the lead itself
UPDATE leads l
   SET (l.closed_at, l.stage_changed_at) = (
         SELECT h.changed_at, h.changed_at FROM lead_stage_history h
          WHERE h.lead_id = l.id AND h.from_stage_id IS NULL AND h.changed_by IS NULL AND ROWNUM = 1)
 WHERE l.closed_at IS NOT NULL
   AND EXISTS (SELECT 1 FROM lead_stage_history h WHERE h.lead_id = l.id AND h.from_stage_id IS NULL AND h.changed_by IS NULL)
   AND NOT EXISTS (SELECT 1 FROM lead_stage_history h WHERE h.lead_id = l.id AND h.changed_by IS NOT NULL);

-- 3. Expected close date from Capsule (drives the forecast panels)
UPDATE leads l
   SET l.expected_close_date = JSON_VALUE(l.attrs, '$.capsule.expectedCloseOn' RETURNING DATE NULL ON ERROR)
 WHERE l.expected_close_date IS NULL
   AND JSON_VALUE(l.attrs, '$.capsule.expectedCloseOn' RETURNING DATE NULL ON ERROR) IS NOT NULL;

-- 4. Lost reason from Capsule, matched by name
UPDATE leads l
   SET l.lost_reason_id = (SELECT r.id FROM lost_reasons r
                            WHERE LOWER(r.name) = LOWER(JSON_VALUE(l.attrs, '$.capsule.lostReason')) AND ROWNUM = 1)
 WHERE l.lost_reason_id IS NULL
   AND JSON_VALUE(l.attrs, '$.capsule.lostReason') IS NOT NULL
   AND EXISTS (SELECT 1 FROM lost_reasons r WHERE LOWER(r.name) = LOWER(JSON_VALUE(l.attrs, '$.capsule.lostReason')));

-- 5. Service type for Jameel Square leads from the old Office / Retail split
UPDATE leads SET service_type = 'Office Leasing'
 WHERE service_type IS NULL AND category = 'Office' AND entity_id = (SELECT id FROM entities WHERE code = 'JS');
UPDATE leads SET service_type = 'Retail Showroom'
 WHERE service_type IS NULL AND category = 'Retail' AND entity_id = (SELECT id FROM entities WHERE code = 'JS');

COMMIT;