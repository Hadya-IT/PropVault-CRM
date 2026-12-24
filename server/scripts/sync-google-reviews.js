// Nightly: Google Business Profile rating and review count per entity → entity_reviews.
//   node scripts/sync-google-reviews.js [--dry]
// .env: GBP_LOCATIONS ("accounts/111/locations/222:JS,accounts/111/locations/333:GRV"), GOOGLE_OAUTH_CLIENT_ID / _SECRET / _REFRESH_TOKEN
// The refresh token needs the business.manage scope, and the Google Cloud project must be approved for the Business Profile APIs.
import 'dotenv/config';
import { loadConfig } from '../src/config.js';
import { initPool, closePool, tx } from '../src/db.js';
import { combineRatings, googleAccessToken } from '../src/lib/adSync.js';

const env = process.env;
const dry = process.argv.includes('--dry');
const locs = String(env.GBP_LOCATIONS || '').split(',').map((p) => { const i = p.lastIndexOf(':'); return [p.slice(0, i).trim(), p.slice(i + 1).trim().toUpperCase()]; }).filter(([l, c]) => /^accounts\/\d+\/locations\/\d+$/.test(l) && c);
if (!locs.length) { console.error('Set GBP_LOCATIONS in .env, e.g. accounts/111/locations/222:JS'); process.exit(1); }

const token = await googleAccessToken(env);
const byEntity = new Map();
let failed = 0;
for (const [loc, code] of locs) {
  try {
    const res = await fetch(`https://mybusiness.googleapis.com/v4/${loc}/reviews?pageSize=1`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error?.message || `HTTP ${res.status}`);
    const item = { rating: body.averageRating ?? null, count: Number(body.totalReviewCount || 0) };
    byEntity.set(code, [...(byEntity.get(code) || []), item]);
    console.log(`OK  ${code} ${loc}: ${item.rating ?? '—'} ★ (${item.count})`);
  } catch (e) { failed++; console.log(`ERR ${code} ${loc}: ${e.message}`); }
}
if (!dry && byEntity.size) {
  await initPool(loadConfig());
  await tx(async (exec) => {
    for (const [code, list] of byEntity) {
      const { rating, count } = combineRatings(list);
      await exec(`MERGE INTO entity_reviews t USING (SELECT id eid FROM entities WHERE code = :code) s
                   ON (t.entity_id = s.eid AND t.source = 'GOOGLE')
                  WHEN MATCHED THEN UPDATE SET t.rating = :rt, t.review_count = :cnt, t.fetched_at = SYSTIMESTAMP
                  WHEN NOT MATCHED THEN INSERT (entity_id, source, rating, review_count) VALUES (s.eid, 'GOOGLE', :rt, :cnt)`,
        { code, rt: rating, cnt: count });
    }
  });
  await closePool();
  console.log(`Saved ${byEntity.size} entities`);
}
process.exit(failed ? 1 : 0);
