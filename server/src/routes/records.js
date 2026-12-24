import { Router } from 'express';
import { z } from 'zod';
import { ah, badRequest, conflict, notFound } from '../lib/errors.js';
import { query, tx, oracledb } from '../db.js';
import { requireModule } from '../middleware/auth.js';
import { MODULES, dataModuleFor } from '../modules/registry.js';
import { parseBody, buildList, buildGet, buildInsert, buildUpdate, buildSoftDelete, buildFacet, buildStats, fromRow } from '../modules/sql.js';
import { writeAudit } from '../lib/repo.js';
import { attachLeadExtras } from './leadExtras.js';
import { leadBeforeWrite, leadAfterWrite, closingStage, recordStageChange } from '../lib/leadRules.js';

const REF_TABLES = { contacts: 'contacts', units: 'units', leads: 'leads', deals: 'deals' };

function defFor(req) {
  const code = dataModuleFor(req.entityModule.module_code);
  const def = code && MODULES[code];
  if (!def) throw notFound('This module has no records');
  return def;
}

/** Every referenced id must belong to the same entity — stops cross-entity linking. */
async function checkRefs(exec, def, entityId, data) {
  for (const [name, col] of Object.entries(def.columns)) {
    const v = data[name];
    if (!col.ref || v === null || v === undefined) continue;
    let sql;
    if (col.ref === 'stages') sql = 'SELECT 1 FROM entity_stages WHERE id = :v AND entity_id = :e AND active = 1';
    else if (col.ref === 'users')
      sql = `SELECT 1 FROM app_users u WHERE u.id = :v AND u.active = 1 AND (u.global_role IS NOT NULL
             OR EXISTS (SELECT 1 FROM user_entities ue WHERE ue.user_id = u.id AND ue.entity_id = :e))`;
    else sql = `SELECT 1 FROM ${REF_TABLES[col.ref]} WHERE id = :v AND entity_id = :e AND deleted_at IS NULL`;
    const { rows } = await exec(sql, { v, e: entityId });
    if (!rows.length) throw badRequest('Validation failed', [{ field: name, message: 'Not found in this entity' }]);
  }
}

/** Module-specific business rules that run inside the write transaction. */
async function beforeWrite(exec, def, { ctx, entityId, id, data, existing }) {
  if (def.table === 'leads') await leadBeforeWrite(exec, { ctx, entityId, data, existing });
  if (def.table === 'bookings') {
    const unitId = data.unit_id ?? existing?.unit_id;
    const starts = data.starts_at ?? existing?.starts_at;
    const ends = data.ends_at ?? existing?.ends_at;
    const status = data.status ?? existing?.status ?? 'Confirmed';
    if (starts && ends && new Date(ends) <= new Date(starts)) {
      throw badRequest('Validation failed', [{ field: 'ends_at', message: 'End must be after start' }]);
    }
    if (status !== 'Cancelled' && unitId && starts && ends) {
      // Lock the unit row so two people cannot book the same slot at the same moment.
      await exec('SELECT id FROM units WHERE id = :u AND entity_id = :e FOR UPDATE', { u: unitId, e: entityId });
      const { rows } = await exec(
        `SELECT id FROM bookings WHERE unit_id = :u AND entity_id = :e AND deleted_at IS NULL
            AND status <> 'Cancelled' AND (:id IS NULL OR id <> :id)
            AND starts_at < :ends AND ends_at > :starts`,
        { u: unitId, e: entityId, id: id ?? null, starts: new Date(starts), ends: new Date(ends) },
      );
      if (rows.length) throw conflict('This space is already booked for that time');
    }
  }
}

async function afterWrite(exec, def, { entityId, recordId, data, existing, userId }) {
  if (def.table === 'leads') await leadAfterWrite(exec, { entityId, recordId, data, existing, userId });
  if (def.table === 'activities' && data.lead_id) {
    await exec('UPDATE leads SET last_activity_at = SYSTIMESTAMP WHERE id = :l AND entity_id = :e', { l: data.lead_id, e: entityId });
  }
  if (def.table === 'maintenance_requests' && (data.status === 'Resolved' || data.status === 'Closed')) {
    await exec('UPDATE maintenance_requests SET resolved_at = NVL(resolved_at, SYSTIMESTAMP) WHERE id = :id', { id: recordId });
  }
}

const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  q: z.string().max(100).optional(),
  sort: z.string().max(40).regex(/^-?[a-z_]+$/).optional(),
  filter: z.record(z.string().max(100)).optional(),
  facets: z.string().max(80).regex(/^[a-z_,]+$/).optional(),
});

export function recordRoutes() {
  const r = Router({ mergeParams: true });

  r.get('/', requireModule('view'), ah(async (req, res) => {
    const def = defFor(req);
    const p = listQuery.parse(req.query);
    const { sql, binds, page, pageSize } = buildList(def, {
      entityId: req.entity.id, fixed: req.entityModule.filter, filters: p.filter ?? {},
      q: p.q, sort: p.sort, page: p.page, pageSize: p.pageSize,
    });
    const { rows } = await query(sql, binds);
    const total = rows[0]?.total_count ?? 0;
    const facets = {};
    for (const column of (p.facets ? p.facets.split(',').slice(0, 3) : [])) {
      if (!def.columns[column]?.filter) continue;
      const f = buildFacet(def, { entityId: req.entity.id, fixed: req.entityModule.filter, column });
      const r2 = await query(f.sql, f.binds);
      facets[column] = Object.fromEntries(r2.rows.map((x) => [x.val ?? '—', Number(x.cnt)]));
    }
    res.json({ data: rows.map((row) => fromRow(def, row)), page, pageSize, total, facets });
  }));

  // Scalar aggregates (count, money sums, avg score) + status/type breakdowns, for module KPI headers.
  r.get('/stats', requireModule('view'), ah(async (req, res) => {
    const def = defFor(req);
    const fixed = req.entityModule.filter;
    const s = buildStats(def, { entityId: req.entity.id, fixed });
    const { rows } = await query(s.sql, s.binds);
    const row = rows[0] || {};
    const sums = {}; for (const n of s.sums) sums[n] = Number(row[`sum_${n}`] ?? 0);
    const groups = {};
    for (const [name, col] of Object.entries(def.columns)) {
      if (!col.filter || !col.enum) continue;
      const f = buildFacet(def, { entityId: req.entity.id, fixed, column: name });
      const r2 = await query(f.sql, f.binds);
      groups[name] = Object.fromEntries(r2.rows.map((x) => [x.val ?? '—', Number(x.cnt)]));
    }
    res.json({ total: Number(row.cnt ?? 0), sums, avgScore: row.avg_score ?? null, groups });
  }));

  r.get('/:id', requireModule('view'), ah(async (req, res) => {
    const def = defFor(req);
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const { sql, binds } = buildGet(def, { entityId: req.entity.id, id, fixed: req.entityModule.filter });
    const { rows } = await query(sql, binds);
    if (!rows[0]) throw notFound();
    res.json({ data: fromRow(def, rows[0]) });
  }));

  r.post('/', requireModule('create'), ah(async (req, res) => {
    const def = defFor(req);
    // Fixed filters (e.g. category=Office) are forced on create; the client cannot override them.
    const forced = Object.fromEntries(Object.entries(req.entityModule.filter).filter(([k]) => def.columns[k]?.write));
    const data = parseBody(def, 'create', { ...(req.body ?? {}), ...forced });
    const entityId = req.entity.id;

    const created = await tx(async (exec) => {
      await checkRefs(exec, def, entityId, data);
      await beforeWrite(exec, def, { ctx: req.ctx, entityId, data });
      const { sql, binds } = buildInsert(def, { entityId, userId: req.ctx.userId, data });
      binds.out_id = { dir: oracledb.BIND_OUT, type: oracledb.NUMBER };
      const ins = await exec(sql, binds);
      const recordId = ins.outBinds.out_id[0];
      await afterWrite(exec, def, { entityId, recordId, data, userId: req.ctx.userId });
      await writeAudit(exec, { userId: req.ctx.userId, entityId, action: 'create', table: def.table, recordId, after: data, req });
      return recordId;
    });
    res.status(201).json({ id: created });
  }));

  r.patch('/:id', requireModule('edit'), ah(async (req, res) => {
    const def = defFor(req);
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const data = parseBody(def, 'update', req.body);
    for (const k of Object.keys(req.entityModule.filter)) delete data[k]; // cannot move a record out of its module
    const entityId = req.entity.id;

    await tx(async (exec) => {
      const get = buildGet(def, { entityId, id, fixed: req.entityModule.filter });
      const { rows } = await exec(get.sql + ' FOR UPDATE', get.binds);
      if (!rows[0]) throw notFound();
      const before = fromRow(def, rows[0]);
      await checkRefs(exec, def, entityId, data);
      await beforeWrite(exec, def, { ctx: req.ctx, entityId, id, data, existing: before });
      const { sql, binds } = buildUpdate(def, { entityId, id, userId: req.ctx.userId, data });
      const upd = await exec(sql, binds);
      if (upd.rowsAffected !== 1) throw conflict('Someone else changed this record. Reload and try again.');
      await afterWrite(exec, def, { entityId, recordId: id, data, existing: before, userId: req.ctx.userId });
      await writeAudit(exec, { userId: req.ctx.userId, entityId, action: 'update', table: def.table, recordId: id, before, after: data, req });
    });
    res.json({ ok: true });
  }));

  // ---------- Lead outcomes (approved workflow step 4) ----------

  /** Loads a lead for a close action, locked, and checks the version the user saw. */
  async function lockLead(exec, req, id, rowVersion) {
    const def = defFor(req);
    if (def.table !== 'leads') throw notFound('Only leads can be closed');
    const get = buildGet(def, { entityId: req.entity.id, id, fixed: req.entityModule.filter });
    const { rows } = await exec(get.sql + ' FOR UPDATE', get.binds);
    if (!rows[0]) throw notFound();
    const lead = fromRow(def, rows[0]);
    if (lead.row_version !== rowVersion) throw conflict('Someone else changed this lead. Reload and try again.');
    return { def, lead };
  }

  const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
  const wonBody = z.object({
    row_version: z.number().int().positive(),
    amount: z.number().finite().min(0),
    unit_id: z.number().int().positive().nullable().optional(),
    deal_type: z.enum(['Lease', 'Sale', 'Service', 'MOU', 'NDA', 'Renewal', 'Other']).default('Lease'),
    start_date: dateStr.nullable().optional(),
    end_date: dateStr.nullable().optional(),
    notes: z.string().trim().max(4000).nullable().optional(),
  }).strict().refine((b) => !b.start_date || !b.end_date || b.end_date > b.start_date, { message: 'End must be after start', path: ['end_date'] });

  // Contract signed: lead moves to the won stage and a Won deal (the contract record) is created.
  r.post('/:id/close-won', requireModule('edit'), ah(async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const b = wonBody.parse(req.body);
    const entityId = req.entity.id;
    const dealId = await tx(async (exec) => {
      const { lead } = await lockLead(exec, req, id, b.row_version);
      const wonId = await closingStage(exec, entityId, lead.stage_id, 'won');
      if (!wonId) throw badRequest('This pipeline has no "won" stage. Ask an admin to add one.');
      if (b.unit_id) {
        const u = await exec('SELECT 1 FROM units WHERE id = :u AND entity_id = :e AND deleted_at IS NULL', { u: b.unit_id, e: entityId });
        if (!u.rows.length) throw badRequest('Validation failed', [{ field: 'unit_id', message: 'Not found in this entity' }]);
      }
      await exec(
        `UPDATE leads SET stage_id = :s, value_amount = :amt, unit_id = NVL(:u, unit_id), closed_at = SYSTIMESTAMP,
                stage_changed_at = SYSTIMESTAMP, updated_by = :usr, updated_at = SYSTIMESTAMP, row_version = row_version + 1
          WHERE id = :id AND entity_id = :e`,
        { s: wonId, amt: b.amount, u: b.unit_id ?? null, usr: req.ctx.userId, id, e: entityId },
      );
      await recordStageChange(exec, { entityId, leadId: id, fromStageId: lead.stage_id, toStageId: wonId, userId: req.ctx.userId });
      const ins = await exec(
        `INSERT INTO deals (entity_id, lead_id, contact_id, unit_id, name, deal_type, status, amount, start_date, end_date, close_date, owner_id, notes, created_by)
         VALUES (:e, :l, :c, :u, :n, :t, 'Won', :amt, TO_DATE(:sd,'YYYY-MM-DD'), TO_DATE(:ed,'YYYY-MM-DD'), TRUNC(SYSDATE), :o, :notes, :usr)
         RETURNING id INTO :out_id`,
        {
          e: entityId, l: id, c: lead.contact_id ?? null, u: b.unit_id ?? lead.unit_id ?? null,
          n: (lead.company || lead.name).slice(0, 200), t: b.deal_type, amt: b.amount,
          sd: b.start_date ?? null, ed: b.end_date ?? null, o: lead.assignee_id ?? req.ctx.userId,
          notes: b.notes ?? null, usr: req.ctx.userId, out_id: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER },
        },
      );
      const newDealId = ins.outBinds.out_id[0];
      const unitId = b.unit_id ?? lead.unit_id;
      if (unitId && b.deal_type === 'Lease') {
        await exec(
          `UPDATE units SET status = 'Leased', lease_start = NVL(TO_DATE(:sd,'YYYY-MM-DD'), lease_start),
                  lease_end = NVL(TO_DATE(:ed,'YYYY-MM-DD'), lease_end), tenant_contact_id = NVL(:c, tenant_contact_id),
                  updated_at = SYSTIMESTAMP, row_version = row_version + 1
            WHERE id = :u AND entity_id = :e`,
          { sd: b.start_date ?? null, ed: b.end_date ?? null, c: lead.contact_id ?? null, u: unitId, e: entityId },
        );
      }
      await writeAudit(exec, { userId: req.ctx.userId, entityId, action: 'update', table: 'leads', recordId: id, before: lead, after: { outcome: 'won', stage_id: wonId, deal_id: newDealId, ...b }, req });
      return newDealId;
    });
    res.json({ ok: true, dealId });
  }));

  const lostBody = z.object({
    row_version: z.number().int().positive(),
    lost_reason_id: z.number().int().positive(),
    note: z.string().trim().max(1000).nullable().optional(),
    follow_up_at: z.string().datetime({ offset: true }).nullable().optional(),
  }).strict();

  // Closed (opportunity lost): reason is required; optional follow-up task for a later re-try.
  r.post('/:id/close-lost', requireModule('edit'), ah(async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const b = lostBody.parse(req.body);
    const entityId = req.entity.id;
    await tx(async (exec) => {
      const { lead } = await lockLead(exec, req, id, b.row_version);
      const reason = await exec('SELECT 1 FROM lost_reasons WHERE id = :r AND active = 1', { r: b.lost_reason_id });
      if (!reason.rows.length) throw badRequest('Validation failed', [{ field: 'lost_reason_id', message: 'Pick a reason' }]);
      const lostId = await closingStage(exec, entityId, lead.stage_id, 'lost');
      if (!lostId) throw badRequest('This pipeline has no "lost" stage. Ask an admin to add one.');
      await exec(
        `UPDATE leads SET stage_id = :s, lost_reason_id = :r, lost_note = :n, closed_at = SYSTIMESTAMP,
                stage_changed_at = SYSTIMESTAMP, updated_by = :usr, updated_at = SYSTIMESTAMP, row_version = row_version + 1
          WHERE id = :id AND entity_id = :e`,
        { s: lostId, r: b.lost_reason_id, n: b.note ?? null, usr: req.ctx.userId, id, e: entityId },
      );
      await recordStageChange(exec, { entityId, leadId: id, fromStageId: lead.stage_id, toStageId: lostId, userId: req.ctx.userId });
      if (b.follow_up_at) {
        await exec(
          `INSERT INTO activities (entity_id, lead_id, contact_id, activity_type, subject, note, due_at, done, user_id)
           VALUES (:e, :l, :c, 'task', :subj, :note, TO_TIMESTAMP_TZ(:due,'YYYY-MM-DD"T"HH24:MI:SS.FFTZH:TZM'), 0, :u)`,
          {
            e: entityId, l: id, c: lead.contact_id ?? null, subj: `Follow-up: ${lead.company || lead.name}`.slice(0, 200),
            note: b.note ?? null, due: new Date(b.follow_up_at).toISOString().replace('Z', '+00:00'), u: lead.assignee_id ?? req.ctx.userId,
          },
        );
      }
      await writeAudit(exec, { userId: req.ctx.userId, entityId, action: 'update', table: 'leads', recordId: id, before: lead, after: { outcome: 'lost', stage_id: lostId, ...b }, req });
    });
    res.json({ ok: true });
  }));

  r.delete('/:id', requireModule('delete'), ah(async (req, res) => {
    const def = defFor(req);
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const entityId = req.entity.id;
    await tx(async (exec) => {
      const get = buildGet(def, { entityId, id, fixed: req.entityModule.filter });
      const { rows } = await exec(get.sql, get.binds);
      if (!rows[0]) throw notFound();
      const { sql, binds } = buildSoftDelete(def, { entityId, id });
      await exec(sql, binds);
      await writeAudit(exec, { userId: req.ctx.userId, entityId, action: 'delete', table: def.table, recordId: id, before: fromRow(def, rows[0]), req });
    });
    res.json({ ok: true });
  }));

  attachLeadExtras(r); // files + history on leads

  return r;
}