-- Hadya CRM — HOMCO gets its Overview (Sales Dashboard) and Pipeline board (24 Dec 2026). Safe to re-run.
--   node scripts/run-sql.js ../db/12_homco_modules.sql
-- Adds only what is missing; never renames or removes HOMCO's existing menu items.
-- If the slug is already taken by another module, the new one gets a "sales-" slug instead.

INSERT INTO entity_modules (entity_id, module_code, slug, label, sort_order, filter_config)
SELECT e.id, 'overview',
       CASE WHEN EXISTS (SELECT 1 FROM entity_modules x WHERE x.entity_id = e.id AND x.slug = 'overview') THEN 'sales-overview' ELSE 'overview' END,
       'HOMCO Overview', 10, NULL
  FROM entities e
 WHERE e.code = 'HMC'
   AND NOT EXISTS (SELECT 1 FROM entity_modules em WHERE em.entity_id = e.id AND em.module_code = 'overview');

INSERT INTO entity_modules (entity_id, module_code, slug, label, sort_order, filter_config)
SELECT e.id, 'pipeline',
       CASE WHEN EXISTS (SELECT 1 FROM entity_modules x WHERE x.entity_id = e.id AND x.slug = 'pipeline') THEN 'sales-pipeline' ELSE 'pipeline' END,
       'Pipeline', 40, NULL
  FROM entities e
 WHERE e.code = 'HMC'
   AND NOT EXISTS (SELECT 1 FROM entity_modules em WHERE em.entity_id = e.id AND em.module_code = 'pipeline');

UPDATE entity_modules SET enabled = 1
 WHERE module_code IN ('overview', 'pipeline')
   AND entity_id = (SELECT id FROM entities WHERE code = 'HMC');

COMMIT;