import { badRequest, forbidden } from './errors.js';

/**
 * Sales-pipeline rules for leads (approved workflows, Dec 2026).
 * - A new lead with no stage starts in the first open stage.
 * - Won / lost stages are reached only through the close-won / close-lost actions,
 *   so a contract record or a lost reason is always captured.
 * - Sales agents cannot change customer/company details once a lead exists.
 * - Every stage change is written to LEAD_STAGE_HISTORY (drives the dashboards).
 */

export const LOCKED_FOR_AGENTS = ['name', 'company', 'email', 'phone', 'contact_id'];

export async function stageById(exec, entityId, stageId) {
  const { rows } = await exec(
    'SELECT id, pipeline_code, name, sort_order, is_won, is_lost FROM entity_stages WHERE id = :s AND entity_id = :e AND active = 1',
    { s: stageId, e: entityId },
  );
  return rows[0] || null;
}

export async function firstOpenStage(exec, entityId) {
  const { rows } = await exec(
    `SELECT * FROM (SELECT id FROM entity_stages WHERE entity_id = :e AND active = 1 AND is_won = 0 AND is_lost = 0
       ORDER BY sort_order, id) WHERE ROWNUM = 1`,
    { e: entityId },
  );
  return rows[0]?.id ?? null;
}

/** The won or lost stage of the pipeline the lead is in (falls back to any active one in the entity). */
export async function closingStage(exec, entityId, currentStageId, kind) {
  const flag = kind === 'won' ? 'is_won' : 'is_lost';
  const { rows } = await exec(
    `SELECT s.id FROM entity_stages s
      WHERE s.entity_id = :e AND s.active = 1 AND s.${flag} = 1
      ORDER BY CASE WHEN s.pipeline_code = (SELECT c.pipeline_code FROM entity_stages c WHERE c.id = :cur) THEN 0 ELSE 1 END, s.id`,
    { e: entityId, cur: currentStageId ?? null },
  );
  return rows[0]?.id ?? null;
}

export function isAgentOnly(ctx, entityId) {
  return !ctx.globalRole && ctx.entityRoles.get(Number(entityId)) === 'sales-agent';
}

export function assertAgentCanEdit(ctx, entityId, data, existing) {
  if (!existing || !isAgentOnly(ctx, entityId)) return;
  const changed = LOCKED_FOR_AGENTS.filter((k) => k in data && (data[k] ?? null) !== (existing[k] ?? null));
  if (changed.length) throw forbidden('Only the manager can change customer or company details on an existing lead');
}

/** Runs before a lead is inserted or updated through the generic record API. */
export async function leadBeforeWrite(exec, { ctx, entityId, data, existing }) {
  assertAgentCanEdit(ctx, entityId, data, existing);
  if (!existing && !data.category && data.service_type) {
    // Keeps the older Office / Retail / Apartment menus and counts working for new leads
    const t = String(data.service_type);
    data.category = /retail|showroom/i.test(t) ? 'Retail' : /office/i.test(t) ? 'Office' : /apartment/i.test(t) ? 'Apartment' : undefined;
    if (!data.category) delete data.category;
  }
  if (!existing && (data.stage_id === undefined || data.stage_id === null)) {
    const first = await firstOpenStage(exec, entityId);
    if (first) data.stage_id = first;
  }
  if (data.stage_id !== undefined && data.stage_id !== null && data.stage_id !== existing?.stage_id) {
    const s = await stageById(exec, entityId, data.stage_id);
    if (!s) throw badRequest('Validation failed', [{ field: 'stage_id', message: 'Not found in this entity' }]);
    if (s.is_won === 1) throw badRequest('Use "Contract signed" to win a lead, so the contract details are recorded');
    if (s.is_lost === 1) throw badRequest('Use "Close" to lose a lead, so the reason is recorded');
  }
}

export async function recordStageChange(exec, { entityId, leadId, fromStageId, toStageId, userId }) {
  await exec(
    `INSERT INTO lead_stage_history (entity_id, lead_id, from_stage_id, to_stage_id, changed_by)
     VALUES (:e, :l, :f, :t, :u)`,
    { e: entityId, l: leadId, f: fromStageId ?? null, t: toStageId, u: userId ?? null },
  );
}

/** Runs after a generic insert/update: history row when the stage moved; re-opening clears closed_at. */
export async function leadAfterWrite(exec, { entityId, recordId, data, existing, userId }) {
  const to = data.stage_id;
  if (to === undefined || to === null || to === existing?.stage_id) return;
  await recordStageChange(exec, { entityId, leadId: recordId, fromStageId: existing?.stage_id, toStageId: to, userId });
  await exec(
    'UPDATE leads SET stage_changed_at = SYSTIMESTAMP, closed_at = NULL WHERE id = :id AND entity_id = :e',
    { id: recordId, e: entityId },
  );
}