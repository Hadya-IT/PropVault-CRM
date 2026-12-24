// Nightly: Meta (Facebook/Instagram) ad spend per campaign → ad_spend per entity and month (channel "Meta Ads").
//   node scripts/sync-meta-spend.js [--months 13] [--dry]
// .env: META_SYSTEM_TOKENS, META_AD_ACCOUNTS ("id:JS|GRV,id:HGR|MVP"), CAMPAIGN_RULES ("moven:MVP,gourmet:HGR"), FX_TO_SAR ("USD:3.75")
import 'dotenv/config';
import { loadConfig } from '../src/config.js';
import { initPool, closePool, tx } from '../src/db.js';
import { parseAccounts, parseRules, entityFor, syncRange, parseFx, sumByEntityMonth, upsertSpend, clearSpend } from '../src/lib/adSync.js';
import { metaTokens } from '../src/routes/hooks.js';

const env = process.env;
const months = Number(process.argv[process.argv.indexOf('--months') + 1]) || 13;
const dry = process.argv.includes('--dry');
const v = env.META_GRAPH_VERSION || 'v23.0';
const accounts = parseAccounts(env.META_AD_ACCOUNTS);
const rules = parseRules(env.CAMPAIGN_RULES);
const fx = parseFx(env.FX_TO_SAR);
const tokens = metaTokens(env);
if (!accounts.size || !tokens.length) { console.error('Set META_AD_ACCOUNTS and META_SYSTEM_TOKENS in .env'); process.exit(1); }

async function get(url, token) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message || `HTTP ${res.status}`);
  return body;
}
async function withAnyToken(fn) {
  let last;
  for (const t of tokens) { try { return await fn(t); } catch (e) { last = e; } }
  throw last;
}

const { since, until } = syncRange(months);
const rows = [];
const okCodes = new Set(); // entities whose accounts answered
let failed = 0;
for (const [id, codes] of accounts) {
  try {
    await withAnyToken(async (t) => {
      const acct = await get(`https://graph.facebook.com/${v}/act_${id}?fields=name,currency`, t);
      const rate = fx[String(acct.currency || 'SAR').toUpperCase()];
      if (!rate) throw new Error(`no FX_TO_SAR rate for ${acct.currency}`);
      const qs = new URLSearchParams({ level: 'campaign', time_increment: 'monthly', fields: 'campaign_name,spend,date_start',
        time_range: JSON.stringify({ since, until }), limit: '500' });
      let url = `https://graph.facebook.com/${v}/act_${id}/insights?${qs}`;
      let n = 0;
      while (url) {
        const page = await get(url, t);
        for (const r of page.data || []) {
          rows.push({ entity: entityFor(r.campaign_name, codes, rules), month: String(r.date_start).slice(0, 7), amount: Number(r.spend || 0) * rate });
          n++;
        }
        url = page.paging?.next || null;
      }
      codes.forEach((c) => okCodes.add(c));
      console.log(`OK  act_${id} ${acct.name} (${acct.currency}) → ${n} campaign-months`);
    });
  } catch (e) { failed++; console.log(`ERR act_${id}: ${e.message}`); }
}

const totals = sumByEntityMonth(rows);
console.table(totals);
if (!dry && okCodes.size) {
  await initPool(loadConfig());
  await tx(async (exec) => {
    await clearSpend(exec, [...okCodes], since, 'Meta Ads', 'META_API');
    for (const r of totals) await upsertSpend(exec, r, 'Meta Ads', 'META_API');
  });
  await closePool();
  console.log(`Saved ${totals.length} rows to ad_spend`);
}
process.exit(failed ? 1 : 0);
