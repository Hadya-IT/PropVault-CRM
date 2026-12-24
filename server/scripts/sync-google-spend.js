// Nightly: Google Ads spend per campaign → ad_spend per entity and month (channel "Google Ads").
//   node scripts/sync-google-spend.js [--months 13] [--dry]
// .env: GOOGLE_ADS_DEVELOPER_TOKEN, GOOGLE_ADS_CUSTOMERS ("1234567890:JS|GRV"), GOOGLE_ADS_LOGIN_CUSTOMER_ID (manager account, optional),
//       GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REFRESH_TOKEN, CAMPAIGN_RULES, FX_TO_SAR, GOOGLE_ADS_API_VERSION
import 'dotenv/config';
import { loadConfig } from '../src/config.js';
import { initPool, closePool, tx } from '../src/db.js';
import { parseAccounts, parseRules, entityFor, syncRange, parseFx, sumByEntityMonth, upsertSpend, clearSpend, googleAccessToken } from '../src/lib/adSync.js';

const env = process.env;
const months = Number(process.argv[process.argv.indexOf('--months') + 1]) || 13;
const dry = process.argv.includes('--dry');
const ver = env.GOOGLE_ADS_API_VERSION || 'v21';
const customers = parseAccounts(env.GOOGLE_ADS_CUSTOMERS);
const rules = parseRules(env.CAMPAIGN_RULES);
const fx = parseFx(env.FX_TO_SAR);
if (!customers.size || !env.GOOGLE_ADS_DEVELOPER_TOKEN) { console.error('Set GOOGLE_ADS_CUSTOMERS and GOOGLE_ADS_DEVELOPER_TOKEN in .env'); process.exit(1); }

const token = await googleAccessToken(env);
const { since, until } = syncRange(months);
const rows = [];
const okCodes = new Set(); // entities whose accounts answered
let failed = 0;
for (const [cidRaw, codes] of customers) {
  const cid = cidRaw.replace(/-/g, '');
  try {
    const res = await fetch(`https://googleads.googleapis.com/${ver}/customers/${cid}/googleAds:searchStream`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'developer-token': env.GOOGLE_ADS_DEVELOPER_TOKEN, 'Content-Type': 'application/json',
        ...(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID ? { 'login-customer-id': env.GOOGLE_ADS_LOGIN_CUSTOMER_ID.replace(/-/g, '') } : {}) },
      body: JSON.stringify({ query: `SELECT campaign.name, segments.month, metrics.cost_micros, customer.currency_code FROM campaign WHERE segments.date BETWEEN '${since}' AND '${until}'` }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.[0]?.error?.message || body?.error?.message || `HTTP ${res.status}`);
    let n = 0;
    for (const batch of Array.isArray(body) ? body : [body]) {
      for (const r of batch.results || []) {
        const rate = fx[String(r.customer?.currencyCode || 'SAR').toUpperCase()];
        if (!rate) throw new Error(`no FX_TO_SAR rate for ${r.customer?.currencyCode}`);
        rows.push({ entity: entityFor(r.campaign?.name, codes, rules), month: String(r.segments?.month).slice(0, 7), amount: (Number(r.metrics?.costMicros || 0) / 1e6) * rate });
        n++;
      }
    }
    codes.forEach((c) => okCodes.add(c));
    console.log(`OK  ${cid} → ${n} campaign-months`);
  } catch (e) { failed++; console.log(`ERR ${cid}: ${e.message}`); }
}
const totals = sumByEntityMonth(rows);
console.table(totals);
if (!dry && okCodes.size) {
  await initPool(loadConfig());
  await tx(async (exec) => {
    await clearSpend(exec, [...okCodes], since, 'Google Ads', 'GOOGLE_API');
    for (const r of totals) await upsertSpend(exec, r, 'Google Ads', 'GOOGLE_API');
  });
  await closePool();
  console.log(`Saved ${totals.length} rows to ad_spend`);
}
process.exit(failed ? 1 : 0);
