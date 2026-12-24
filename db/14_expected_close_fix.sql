-- Hadya CRM — expected close date backfill, tolerant version (24 Dec 2026). Safe to re-run; only fills empty dates.
--   node scripts/run-sql.js ../db/14_expected_close_fix.sql
-- 11_capsule_dates_fix.sql used JSON_VALUE ... RETURNING DATE, which silently gives NULL for some Capsule values,
-- so the pipeline card (which falls back to the Capsule value) showed a date the dashboard did not count.
UPDATE leads l
   SET l.expected_close_date = TO_DATE(SUBSTR(JSON_VALUE(l.attrs, '$.capsule.expectedCloseOn'), 1, 10) DEFAULT NULL ON CONVERSION ERROR, 'YYYY-MM-DD')
 WHERE l.expected_close_date IS NULL
   AND JSON_VALUE(l.attrs, '$.capsule.expectedCloseOn') IS NOT NULL;
COMMIT;