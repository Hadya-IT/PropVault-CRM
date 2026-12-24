import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertAgentCanEdit, leadBeforeWrite, leadAfterWrite } from '../src/lib/leadRules.js';
import { salesMonths, pct, lastMonths } from '../src/routes/overview.js';
import { parseBody } from '../src/modules/sql.js';
import { MODULES } from '../src/modules/registry.js';

const agent = { globalRole: null, entityRoles: new Map([[1, 'sales-agent']]) };
const manager = { globalRole: null, entityRoles: new Map([[1, 'dept-manager']]) };

// Fake DB: answers the few lookups leadRules makes.
function fakeExec(stages) {
  const calls = [];
  const exec = async (sql, binds) => {
    calls.push({ sql, binds });
    if (/ROWNUM = 1/.test(sql)) return { rows: [{ id: stages.find((s) => !s.is_won && !s.is_lost).id }] };
    if (/FROM entity_stages WHERE id = :s/.test(sql)) return { rows: stages.filter((s) => s.id === binds.s) };
    return { rows: [], rowsAffected: 1 };
  };
  return { exec, calls };
}
const STAGES = [
  { id: 10, name: 'New Inquiry', is_won: 0, is_lost: 0 },
  { id: 11, name: 'Tour', is_won: 0, is_lost: 0 },
  { id: 90, name: 'Contract Signed', is_won: 1, is_lost: 0 },
  { id: 91, name: 'Closed', is_won: 0, is_lost: 1 },
];

test('agent cannot change company details on an existing lead', () => {
  assert.throws(() => assertAgentCanEdit(agent, 1, { company: 'New Co' }, { company: 'Old Co' }), /manager/);
  assert.doesNotThrow(() => assertAgentCanEdit(agent, 1, { notes: 'x', company: 'Same' }, { company: 'Same' }));
  assert.doesNotThrow(() => assertAgentCanEdit(manager, 1, { company: 'New Co' }, { company: 'Old Co' }));
  assert.doesNotThrow(() => assertAgentCanEdit(agent, 1, { company: 'New Co' }, null)); // creating is fine
});

test('new lead without a stage starts in the first open stage', async () => {
  const { exec } = fakeExec(STAGES);
  const data = { name: 'A' };
  await leadBeforeWrite(exec, { ctx: agent, entityId: 1, data });
  assert.equal(data.stage_id, 10);
});

test('won and lost stages cannot be set by a plain edit', async () => {
  const { exec } = fakeExec(STAGES);
  await assert.rejects(leadBeforeWrite(exec, { ctx: manager, entityId: 1, data: { stage_id: 90 }, existing: { stage_id: 11 } }), /Contract signed/);
  await assert.rejects(leadBeforeWrite(exec, { ctx: manager, entityId: 1, data: { stage_id: 91 }, existing: { stage_id: 11 } }), /Close/);
  await leadBeforeWrite(exec, { ctx: manager, entityId: 1, data: { stage_id: 11 }, existing: { stage_id: 10 } });
});

test('stage change writes history; unchanged stage does not', async () => {
  const a = fakeExec(STAGES);
  await leadAfterWrite(a.exec, { entityId: 1, recordId: 5, data: { stage_id: 11 }, existing: { stage_id: 10 }, userId: 3 });
  assert.ok(a.calls.some((c) => /INSERT INTO lead_stage_history/.test(c.sql) && c.binds.f === 10 && c.binds.t === 11));
  const b = fakeExec(STAGES);
  await leadAfterWrite(b.exec, { entityId: 1, recordId: 5, data: { stage_id: 10, notes: 'x' }, existing: { stage_id: 10 }, userId: 3 });
  assert.equal(b.calls.length, 0);
});

test('close fields cannot be written through the generic API', () => {
  assert.throws(() => parseBody(MODULES.leads, 'update', { row_version: 1, lost_reason_id: 2 }));
  assert.throws(() => parseBody(MODULES.leads, 'update', { row_version: 1, grade: 'D' }));
  const ok = parseBody(MODULES.leads, 'create', { name: 'A', grade: 'A', service_type: 'Hot Desk', expected_close_date: '2027-02-01' });
  assert.equal(ok.grade, 'A');
});

test('dashboard helpers', () => {
  assert.equal(salesMonths('6'), 6);
  assert.equal(salesMonths('7'), 3);
  assert.equal(pct(27, 100), 27);
  assert.equal(pct(1, 0), 0);
  const now = new Date(Date.UTC(2026, 11, 23));
  assert.deepEqual(lastMonths(3, null, now), ['2026-10', '2026-11', '2026-12']);
  assert.deepEqual(lastMonths(3, 0, now), ['2026-12', '2027-01', '2027-02']);
});

test('no Oracle reserved words used as bind names (ORA-01745)', async () => {
  const { readFileSync } = await import('node:fs');
  const files = ['src/routes/records.js', 'src/routes/admin.js', 'src/routes/overview.js', 'src/lib/leadRules.js', 'src/lib/repo.js', 'src/lib/leadIntake.js', 'src/routes/hooks.js', 'src/lib/adSync.js', 'src/routes/leadExtras.js'];
  const bad = /:(by|uid|date|level|size|mode|comment|user|order|group|access|file|session|select|table|view|number|rowid|rownum|sysdate)\b/i;
  for (const f of files) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    const sqlish = src.match(/`[^`]*`|'[^'\n]*'/g) || [];
    for (const s of sqlish) assert.ok(!bad.test(s), `${f}: reserved bind name in ${s.slice(0, 80)}`);
  }
});

test('new lead gets a category from its service type', async () => {
  const { exec } = fakeExec(STAGES);
  const d1 = { name: 'A', service_type: 'Retail Showroom' };
  await leadBeforeWrite(exec, { ctx: manager, entityId: 1, data: d1 });
  assert.equal(d1.category, 'Retail');
  const d2 = { name: 'B', service_type: 'Furnished Apartment' };
  await leadBeforeWrite(exec, { ctx: manager, entityId: 1, data: d2 });
  assert.equal(d2.category, 'Apartment');
  const d3 = { name: 'C', service_type: 'Hot Desk' };
  await leadBeforeWrite(exec, { ctx: manager, entityId: 1, data: d3 });
  assert.equal('category' in d3, false);
});
