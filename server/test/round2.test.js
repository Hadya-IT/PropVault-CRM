import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAccounts, parseRules, entityFor, syncRange, parseFx, sumByEntityMonth, combineRatings } from '../src/lib/adSync.js';
import { checkFile, mergeHistory } from '../src/routes/leadExtras.js';
import { paymentSummary } from '../src/routes/overview.js';
import { metaTokens } from '../src/routes/hooks.js';

test('ad accounts, campaign rules and entity split', () => {
  const acc = parseAccounts('act_235536988439629:JS|GRV, 1717755392942789:hgr|mvp,bad');
  assert.deepEqual(acc.get('235536988439629'), ['JS', 'GRV']);
  assert.deepEqual(acc.get('1717755392942789'), ['HGR', 'MVP']);
  const rules = parseRules('moven:MVP, gourmet:HGR, gravita:GRV');
  assert.equal(entityFor('Movenpick Dec Groups', ['HGR', 'MVP'], rules), 'MVP');
  assert.equal(entityFor('Catering Ramadan', ['HGR', 'MVP'], rules), 'HGR'); // no word → first entity
  assert.equal(entityFor('Gravita hot desk', ['JS', 'GRV'], rules), 'GRV');
  assert.equal(entityFor('Movenpick', ['JS', 'GRV'], rules), 'JS'); // rule entity not on this account
  assert.equal(entityFor('anything', ['HMC'], rules), 'HMC');
});

test('sync range, FX and monthly sums', () => {
  assert.deepEqual(syncRange(13, new Date('2026-12-24T10:00:00Z')), { since: '2025-12-01', until: '2026-12-24' });
  assert.deepEqual(parseFx('USD:3.75, bad, AED:0'), { SAR: 1, USD: 3.75 });
  const s = sumByEntityMonth([{ entity: 'HGR', month: '2026-12', amount: 10.005 }, { entity: 'HGR', month: '2026-12', amount: 5 }, { entity: 'MVP', month: '2026-12', amount: 1 }]);
  assert.deepEqual(s.find((x) => x.entity === 'HGR'), { entity: 'HGR', month: '2026-12', amount: 15.01 });
  assert.equal(s.length, 2);
});

test('reviews combine as a weighted average', () => {
  assert.deepEqual(combineRatings([{ rating: 4, count: 10 }, { rating: 5, count: 30 }]), { rating: 4.75, count: 40 });
  assert.deepEqual(combineRatings([{ rating: 4.2, count: 0 }]), { rating: 4.2, count: 0 });
});

test('attachments: only documents and pictures, names cleaned', () => {
  assert.deepEqual(checkFile(encodeURIComponent('Quotation v2.PDF')), { name: 'Quotation v2.PDF', mime: 'application/pdf' });
  assert.equal(checkFile('setup.exe'), null);
  assert.equal(checkFile('page.html'), null);
  assert.equal(checkFile(''), null);
  assert.equal(checkFile('..%2F..%2Fetc%2Fpasswd.txt').name.includes('/'), false);
});

test('history merges newest first with readable text', () => {
  const h = mergeHistory(
    [{ at: '2026-12-01T10:00:00Z', from_name: null, to_name: 'New Inquiry', who: null }, { at: '2026-12-05T10:00:00Z', from_name: 'New Inquiry', to_name: 'Tour', who: 'Rakan' }],
    [{ at: '2026-12-03T10:00:00Z', kind: 'call', subject: 'Intro', done: 1, who: 'Rakan' }],
    [{ at: '2026-12-06T10:00:00Z', action: 'update', after_data: '{"file_added":"Offer.pdf"}', who: 'Rakan' }],
  );
  assert.deepEqual(h.map((x) => x.text), ['File added: Offer.pdf', 'New Inquiry → Tour', 'call: Intro (done)', 'Started in New Inquiry']);
  assert.equal(h[0].kind, 'file');
});

test('payment summary', () => {
  const p = paymentSummary([{ label: 'Paid', count: 2, value: 1000, paid: 0 }, { label: 'Partially paid', count: 1, value: 800, paid: 300 }, { label: 'Pending', count: 1, value: 500, paid: 0 }]);
  assert.deepEqual({ received: p.received, pending: p.pending, leads: p.leads }, { received: 1300, pending: 1000, leads: 4 });
});

test('meta tokens: list plus the old single token, no blanks', () => {
  assert.deepEqual(metaTokens({ META_SYSTEM_TOKENS: 'a, b,,', META_SYSTEM_TOKEN: 'c' }), ['a', 'b', 'c']);
  assert.deepEqual(metaTokens({}), []);
});
