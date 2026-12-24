// Leads that arrive from outside (Meta Lead Ads, Google Ads lead forms): normalise, de-duplicate, insert.
// One insert path for every provider, so the pipeline, history and dashboards treat them like any other lead.
import oracledb from 'oracledb';
import { firstOpenStage, recordStageChange } from './leadRules.js';

/** "123:HGR,456:MVP" → Map { '123' => 'HGR', '456' => 'MVP' } */
export function parseMap(s) {
  const m = new Map();
  for (const part of String(s || '').split(',')) {
    const [k, v] = part.split(':').map((x) => x?.trim());
    if (k && v) m.set(k, v.toUpperCase());
  }
  return m;
}

const NAME_KEYS = ['full_name', 'name', 'fullname'];
const FIRST_KEYS = ['first_name', 'firstname'];
const LAST_KEYS = ['last_name', 'lastname'];
const EMAIL_KEYS = ['email', 'work_email', 'email_address'];
const PHONE_KEYS = ['phone_number', 'phone', 'work_phone_number', 'mobile', 'mobile_number'];
const COMPANY_KEYS = ['company_name', 'company', 'company_name_'];

const clip = (v, n) => (v == null ? null : String(v).trim().slice(0, n) || null);

/**
 * answers: { question_key: value } (keys lower-cased by the caller)
 * extraKeys: Set of field_definitions keys for this entity's leads module, copied into attrs as-is
 */
export function normaliseLead(answers, extraKeys = new Set()) {
  const pick = (keys) => { for (const k of keys) if (answers[k]) return answers[k]; return null; };
  const first = pick(FIRST_KEYS);
  const last = pick(LAST_KEYS);
  const used = new Set([...NAME_KEYS, ...FIRST_KEYS, ...LAST_KEYS, ...EMAIL_KEYS, ...PHONE_KEYS, ...COMPANY_KEYS]);
  const extra = {};
  const other = {};
  for (const [k, v] of Object.entries(answers)) {
    if (used.has(k)) continue;
    if (extraKeys.has(k)) extra[k] = v; else other[k] = v;
  }
  const email = clip(pick(EMAIL_KEYS), 200);
  const phone = clip(pick(PHONE_KEYS), 40);
  const name = clip(pick(NAME_KEYS) || [first, last].filter(Boolean).join(' '), 200) || email || phone || 'Unknown lead';
  return { name, email, phone, company: clip(pick(COMPANY_KEYS), 200), extra, other };
}

/**
 * Inserts the lead once per (source, externalId). Returns { id, created }.
 * lead: { entityCode, source: 'META'|'GOOGLE', externalId, leadSource, answers, meta, test }
 */
export async function intakeLead(exec, lead) {
  const { rows: ent } = await exec(`SELECT id FROM entities WHERE code = :c AND active = 1`, { c: lead.entityCode });
  if (!ent[0]) throw new Error(`Unknown entity ${lead.entityCode}`);
  const entityId = ent[0].id;

  const { rows: dup } = await exec(
    `SELECT id FROM leads WHERE source = :s AND external_id = :x`, { s: lead.source, x: String(lead.externalId) });
  if (dup[0]) return { id: dup[0].id, created: false, entityId };

  const { rows: defs } = await exec(
    `SELECT fd.field_key FROM field_definitions fd JOIN entity_modules em ON em.id = fd.entity_module_id
      WHERE em.entity_id = :e AND em.module_code = 'leads'`, { e: entityId });
  const n = normaliseLead(lead.answers, new Set(defs.map((d) => d.field_key)));
  const stageId = await firstOpenStage(exec, entityId);
  const attrs = { ...n.extra, intake: { provider: lead.source, ...lead.meta, answers: n.other, test: !!lead.test } };

  const res = await exec(
    `INSERT INTO leads (entity_id, name, email, phone, company, lead_source, stage_id, source, external_id, attrs,
                        notes, stage_changed_at)
     VALUES (:e, :nm, :em, :ph, :co, :ls, :st, :src, :x, :atr, :nt, SYSTIMESTAMP)
     RETURNING id INTO :out_id`,
    {
      e: entityId, nm: n.name, em: n.email, ph: n.phone, co: n.company, ls: lead.leadSource, st: stageId,
      src: lead.source, x: String(lead.externalId), atr: JSON.stringify(attrs),
      nt: lead.test ? `Test lead from ${lead.leadSource}` : null,
      out_id: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
    },
  );
  const id = res.outBinds.out_id[0];
  if (stageId) await recordStageChange(exec, { entityId, leadId: id, fromStageId: null, toStageId: stageId, userId: null });
  return { id, created: true, entityId };
}

/** Audit trail of every webhook call, kept 90 days (see db/13). */
export async function logHook(exec, { provider, externalId, entityCode, status, error, payload }) {
  await exec(
    `INSERT INTO hook_events (provider, external_id, entity_code, status, error_text, payload)
     VALUES (:p, :x, :e, :s, :er, :pl)`,
    { p: provider, x: externalId ? String(externalId).slice(0, 100) : null, e: entityCode || null,
      s: status, er: error ? String(error).slice(0, 1000) : null, pl: payload ? JSON.stringify(payload).slice(0, 30000) : null },
  );
}
