// Per-lead files and history. Mounted inside the records router: /e/:entityCode/m/:slug/records/:id/...
import express from 'express';
import { z } from 'zod';
import { ah, badRequest, notFound } from '../lib/errors.js';
import { query, tx, oracledb } from '../db.js';
import { requireModule } from '../middleware/auth.js';
import { MODULES, dataModuleFor } from '../modules/registry.js';
import { buildGet } from '../modules/sql.js';
import { writeAudit } from '../lib/repo.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
// Documents and pictures only; nothing a browser or Windows would run.
const ALLOWED = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain', csv: 'text/csv',
};

/** Clean file name + the MIME type we will serve it with, or null when the type is not allowed. */
export function checkFile(rawName) {
  let name = '';
  try { name = decodeURIComponent(String(rawName || '')); } catch { name = String(rawName || ''); }
  name = name.replace(/[\\/]/g, '_').replace(/[\u0000-\u001f"<>|:*?]/g, '').trim().slice(0, 200);
  const ext = (name.match(/\.([a-z0-9]{1,5})$/i)?.[1] || '').toLowerCase();
  if (!name || !ALLOWED[ext]) return null;
  return { name, mime: ALLOWED[ext] };
}

const idParam = z.coerce.number().int().positive();

/** The lead must exist in this entity and this module's fixed filter (same rule as GET /:id). */
async function leadOr404(req) {
  const code = dataModuleFor(req.entityModule.module_code);
  const def = code && MODULES[code];
  if (!def || def.table !== 'leads') throw notFound('Only leads have files and history');
  const id = idParam.parse(req.params.id);
  const { sql, binds } = buildGet(def, { entityId: req.entity.id, id, fixed: req.entityModule.filter });
  const { rows } = await query(sql, binds);
  if (!rows[0]) throw notFound();
  return id;
}

export function attachLeadExtras(r) {
  r.get('/:id/files', requireModule('view'), ah(async (req, res) => {
    const leadId = await leadOr404(req);
    const { rows } = await query(
      `SELECT a.id, a.file_name, a.mime_type, a.size_bytes, a.created_at, u.display_name uploaded_by
         FROM lead_attachments a LEFT JOIN app_users u ON u.id = a.uploaded_by
        WHERE a.lead_id = :l AND a.entity_id = :e AND a.deleted_at IS NULL ORDER BY a.created_at DESC`,
      { l: leadId, e: req.entity.id });
    res.json({ data: rows.map((x) => ({ id: x.id, name: x.file_name, mime: x.mime_type, size: Number(x.size_bytes), at: x.created_at, by: x.uploaded_by })) });
  }));

  r.post('/:id/files', requireModule('edit'), express.raw({ type: 'application/octet-stream', limit: MAX_FILE_BYTES }), ah(async (req, res) => {
    const leadId = await leadOr404(req);
    const f = checkFile(req.get('X-File-Name'));
    if (!f) throw badRequest('Only PDF, Word, Excel, PowerPoint, images, TXT or CSV files can be attached');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('The file is empty');
    const out = await tx(async (exec) => {
      const ins = await exec(
        `INSERT INTO lead_attachments (entity_id, lead_id, file_name, mime_type, size_bytes, content, uploaded_by)
         VALUES (:e, :l, :n, :m, :sz, :c, :usr) RETURNING id INTO :out_id`,
        { e: req.entity.id, l: leadId, n: f.name, m: f.mime, sz: req.body.length, c: { val: req.body, type: oracledb.BLOB },
          usr: req.ctx.userId, out_id: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } });
      const fileId = ins.outBinds.out_id[0];
      await writeAudit(exec, { userId: req.ctx.userId, entityId: req.entity.id, action: 'update', table: 'leads', recordId: leadId,
        after: { file_added: f.name }, req });
      return fileId;
    });
    res.status(201).json({ id: out, name: f.name });
  }));

  r.get('/:id/files/:fid', requireModule('view'), ah(async (req, res) => {
    const leadId = await leadOr404(req);
    const fid = idParam.parse(req.params.fid);
    const { rows } = await query(
      `SELECT file_name, mime_type, content FROM lead_attachments
        WHERE id = :f AND lead_id = :l AND entity_id = :e AND deleted_at IS NULL`,
      { f: fid, l: leadId, e: req.entity.id }, { fetchInfo: { CONTENT: { type: oracledb.BUFFER } } });
    if (!rows[0]) throw notFound();
    const name = rows[0].file_name;
    res.set('Content-Type', rows[0].mime_type);
    res.set('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, no-store');
    res.send(rows[0].content);
  }));

  r.delete('/:id/files/:fid', requireModule('edit'), ah(async (req, res) => {
    const leadId = await leadOr404(req);
    const fid = idParam.parse(req.params.fid);
    await tx(async (exec) => {
      const up = await exec(
        `UPDATE lead_attachments SET deleted_at = SYSTIMESTAMP
          WHERE id = :f AND lead_id = :l AND entity_id = :e AND deleted_at IS NULL RETURNING file_name INTO :out_n`,
        { f: fid, l: leadId, e: req.entity.id, out_n: { dir: oracledb.BIND_OUT, type: oracledb.STRING, maxSize: 200 } });
      if (!up.rowsAffected) throw notFound();
      await writeAudit(exec, { userId: req.ctx.userId, entityId: req.entity.id, action: 'update', table: 'leads', recordId: leadId,
        after: { file_removed: up.outBinds.out_n[0] }, req });
    });
    res.status(204).end();
  }));

  // Timeline: stage moves, activities, edits and files, newest first.
  r.get('/:id/history', requireModule('view'), ah(async (req, res) => {
    const leadId = await leadOr404(req);
    const b = { l: leadId, e: req.entity.id };
    const [st, act, aud] = await Promise.all([
      query(`SELECT h.changed_at at, fs.name from_name, ts.name to_name, u.display_name who
               FROM lead_stage_history h JOIN entity_stages ts ON ts.id = h.to_stage_id
               LEFT JOIN entity_stages fs ON fs.id = h.from_stage_id LEFT JOIN app_users u ON u.id = h.changed_by
              WHERE h.lead_id = :l AND h.entity_id = :e`, b),
      query(`SELECT a.created_at at, a.activity_type kind, a.subject, a.done, u.display_name who
               FROM activities a LEFT JOIN app_users u ON u.id = a.user_id
              WHERE a.lead_id = :l AND a.entity_id = :e AND a.deleted_at IS NULL`, b),
      query(`SELECT * FROM (SELECT g.at, g.action, g.after_data, u.display_name who
               FROM audit_log g LEFT JOIN app_users u ON u.id = g.user_id
              WHERE g.table_name = 'leads' AND g.record_id = :l AND g.entity_id = :e ORDER BY g.at DESC) WHERE ROWNUM <= 100`, b),
    ]);
    res.json({ data: mergeHistory(st.rows, act.rows, aud.rows) });
  }));
}

/** Pure: turns the three row sets into one newest-first list of { at, kind, text, who }. */
export function mergeHistory(stageRows, activityRows, auditRows) {
  const items = [];
  for (const s of stageRows) items.push({ at: s.at, kind: 'stage', who: s.who || null, text: s.from_name ? `${s.from_name} → ${s.to_name}` : `Started in ${s.to_name}` });
  for (const a of activityRows) items.push({ at: a.at, kind: 'activity', who: a.who || null, text: `${a.kind}${a.subject ? `: ${a.subject}` : ''}${a.done ? ' (done)' : ''}` });
  for (const g of auditRows) {
    let after = {};
    try { after = g.after_data ? JSON.parse(g.after_data) : {}; } catch { after = {}; }
    const text = after.file_added ? `File added: ${after.file_added}` : after.file_removed ? `File removed: ${after.file_removed}`
      : g.action === 'create' ? 'Lead created' : g.action === 'delete' ? 'Lead deleted' : 'Details updated';
    items.push({ at: g.at, kind: after.file_added || after.file_removed ? 'file' : 'edit', who: g.who || null, text });
  }
  return items.sort((x, y) => new Date(y.at) - new Date(x.at)).slice(0, 200);
}
