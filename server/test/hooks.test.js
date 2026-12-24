import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import { hooksRoutes, metaSignatureOk, metaAnswers, googleAnswers } from '../src/routes/hooks.js';
import { normaliseLead, parseMap, intakeLead } from '../src/lib/leadIntake.js';

const cfg = { META_APP_SECRET: 's3cret', META_VERIFY_TOKEN: 'vt', META_SYSTEM_TOKEN: 'sys', META_PAGE_MAP: '111:HGR', META_FORM_MAP: '222:MVP',
  META_GRAPH_VERSION: 'v23.0', GOOGLE_LEAD_KEY: 'gk', GOOGLE_FORM_MAP: '77:GRV', GOOGLE_CAMPAIGN_MAP: '' };

function fakeDb() {
  const leads = []; const events = [];
  const exec = async (sql, b) => {
    if (/FROM entities/.test(sql)) return { rows: [{ id: { HGR: 6, MVP: 5, GRV: 3 }[b.c] }].filter((r) => r.id) };
    if (/FROM leads WHERE source/.test(sql)) return { rows: leads.filter((l) => l.src === b.s && l.x === b.x).map((l) => ({ id: l.id })) };
    if (/field_definitions/.test(sql)) return { rows: [{ field_key: 'event_date' }, { field_key: 'attendees' }] };
    if (/ROWNUM = 1/.test(sql)) return { rows: [{ id: 500 }] };
    if (/INSERT INTO leads/.test(sql)) { const id = leads.length + 1; leads.push({ id, ...b }); return { outBinds: { out_id: [id] } }; }
    if (/INSERT INTO hook_events/.test(sql)) { events.push(b); return {}; }
    return { rows: [] };
  };
  return { db: { tx: (fn) => fn(exec) }, leads, events, exec };
}
async function serve(db, fetchFn) {
  const app = express(); app.use('/api/hooks', hooksRoutes({ cfg, db, fetchFn }));
  const srv = app.listen(0); await new Promise((r) => srv.once('listening', r));
  return { url: `http://127.0.0.1:${srv.address().port}/api/hooks`, close: () => srv.close() };
}
const graphFake = (calls) => async (url) => {
  calls.push(url);
  if (url.includes('fields=access_token')) return { ok: true, json: async () => ({ access_token: 'pagetok' }) };
  return { ok: true, json: async () => ({ form_id: '999', campaign_name: 'HG Dec', field_data: [
    { name: 'full_name', values: ['Sara Ali'] }, { name: 'email', values: ['sara@example.com'] },
    { name: 'phone_number', values: ['+966500000000'] }, { name: 'event_date', values: ['2027-01-15'] }, { name: 'budget', values: ['50k'] }] }) };
};

test('parseMap and normaliseLead', () => {
  assert.deepEqual([...parseMap(' 1:hgr , 2:JS,bad ')], [['1', 'HGR'], ['2', 'JS']]);
  const n = normaliseLead({ first_name: 'A', last_name: 'B', email: 'a@b.c', event_date: 'x', budget: '5' }, new Set(['event_date']));
  assert.equal(n.name, 'A B'); assert.deepEqual(n.extra, { event_date: 'x' }); assert.deepEqual(n.other, { budget: '5' });
  assert.equal(normaliseLead({ phone_number: '+966' }).name, '+966');
  assert.deepEqual(metaAnswers([{ name: 'Email', values: ['x'] }]), { email: 'x' });
  assert.deepEqual(googleAnswers([{ column_id: 'FULL_NAME', string_value: 'Z' }]), { full_name: 'Z' });
});

test('meta signature check', () => {
  const raw = Buffer.from('{"a":1}');
  const sig = 'sha256=' + createHmac('sha256', 's3cret').update(raw).digest('hex');
  assert.equal(metaSignatureOk(raw, sig, 's3cret'), true);
  assert.equal(metaSignatureOk(raw, sig, 'other'), false);
  assert.equal(metaSignatureOk(raw, undefined, 's3cret'), false);
});

test('meta verify handshake', async () => {
  const s = await serve(fakeDb().db, async () => ({}));
  try {
    const ok = await fetch(`${s.url}/meta?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=123`);
    assert.equal(await ok.text(), '123');
    assert.equal((await fetch(`${s.url}/meta?hub.mode=subscribe&hub.verify_token=no&hub.challenge=1`)).status, 403);
  } finally { s.close(); }
});

test('meta lead creates once, routes by form, rejects bad signature', async () => {
  const f = fakeDb(); const calls = [];
  const s = await serve(f.db, graphFake(calls));
  const send = (body, secret = 's3cret') => {
    const raw = JSON.stringify(body);
    return fetch(`${s.url}/meta`, { method: 'POST', body: raw, headers: { 'Content-Type': 'application/json',
      'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex') } });
  };
  const ev = (id, form) => ({ object: 'page', entry: [{ changes: [{ field: 'leadgen', value: { leadgen_id: id, page_id: '111', form_id: form } }] }] });
  try {
    assert.equal((await send(ev('L1', '999'), 'wrong')).status, 401);
    assert.equal((await send(ev('L1', '999'))).status, 200);
    assert.equal((await send(ev('L1', '999'))).status, 200); // retry → duplicate, no second lead
    assert.equal(f.leads.length, 1);
    const l = f.leads[0];
    assert.equal(l.e, 6); assert.equal(l.nm, 'Sara Ali'); assert.equal(l.ls, 'Meta Ads'); assert.equal(l.st, 500);
    const attrs = JSON.parse(l.atr);
    assert.equal(attrs.event_date, '2027-01-15'); assert.equal(attrs.intake.answers.budget, '50k'); assert.equal(attrs.intake.campaign_name, 'HG Dec');
    assert.deepEqual(f.events.map((e) => e.s), ['created', 'duplicate']);
    await send(ev('L2', '222')); // form mapped to Movenpick overrides the page
    assert.equal(f.leads[1].e, 5);
    assert.ok(calls.every((u) => !u.includes('sys') && !u.includes('pagetok')), 'tokens go in headers, not URLs');
  } finally { s.close(); }
});

test('meta: unmapped page is logged and retried (500)', async () => {
  const f = fakeDb(); const s = await serve(f.db, graphFake([]));
  const raw = JSON.stringify({ entry: [{ changes: [{ field: 'leadgen', value: { leadgen_id: 'L9', page_id: '000', form_id: '1' } }] }] });
  try {
    const r = await fetch(`${s.url}/meta`, { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': 'sha256=' + createHmac('sha256', 's3cret').update(raw).digest('hex') } });
    assert.equal(r.status, 500); assert.equal(f.leads.length, 0); assert.equal(f.events[0].s, 'error');
  } finally { s.close(); }
});

test('google lead form: key check, mapping, test flag, key never stored', async () => {
  const f = fakeDb(); const s = await serve(f.db, async () => ({}));
  const post = (b) => fetch(`${s.url}/google`, { method: 'POST', body: JSON.stringify(b), headers: { 'Content-Type': 'application/json' } });
  try {
    assert.equal((await post({ google_key: 'bad', lead_id: 'G1', form_id: 77 })).status, 401);
    const r = await post({ google_key: 'gk', lead_id: 'G1', form_id: 77, is_test: true, user_column_data: [{ column_id: 'FULL_NAME', string_value: 'Test User' }, { column_id: 'EMAIL', string_value: 't@x.com' }] });
    assert.equal(r.status, 200); assert.equal(f.leads[0].e, 3); assert.equal(f.leads[0].ls, 'Google Ads'); assert.match(f.leads[0].nt, /Test lead/);
    const un = await post({ google_key: 'gk', lead_id: 'G2', form_id: 5 });
    assert.equal(un.status, 200); assert.equal(f.leads.length, 1);
    assert.ok(!JSON.stringify(f.events).includes('"gk"'));
  } finally { s.close(); }
});

test('intakeLead refuses unknown entity', async () => {
  const { exec } = fakeDb();
  await assert.rejects(() => intakeLead(exec, { entityCode: 'XX', source: 'META', externalId: '1', answers: {} }), /Unknown entity/);
});
