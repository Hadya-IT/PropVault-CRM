// Shared pieces of the nightly marketing syncs (Meta spend, Google Ads spend, Google reviews).
// Pure helpers are exported for tests; the scripts in scripts/ do the network calls.

/** "235536988439629:JS|GRV,1717755392942789:HGR|MVP" → Map { id => ['JS','GRV'] } */
export function parseAccounts(s) {
  const m = new Map();
  for (const part of String(s || '').split(',')) {
    const i = part.lastIndexOf(':');
    if (i < 1) continue;
    const id = part.slice(0, i).trim().replace(/^act_/, '');
    const codes = part.slice(i + 1).split('|').map((x) => x.trim().toUpperCase()).filter(Boolean);
    if (id && codes.length) m.set(id, codes);
  }
  return m;
}

/** "moven:MVP,gourmet:HGR" → [['moven','MVP'], ...] (lower-case match words, checked in order). */
export function parseRules(s) {
  return String(s || '').split(',').map((p) => p.split(':').map((x) => x.trim())).filter(([w, c]) => w && c).map(([w, c]) => [w.toLowerCase(), c.toUpperCase()]);
}

/**
 * Which entity a campaign's spend belongs to. An account that serves one entity always wins; a shared account
 * (H-Gourmet + Movenpick, JS + Gravita) is split by words in the campaign name, else falls to its first entity.
 */
export function entityFor(campaignName, accountCodes, rules) {
  if (accountCodes.length === 1) return accountCodes[0];
  const name = String(campaignName || '').toLowerCase();
  for (const [word, code] of rules) if (name.includes(word) && accountCodes.includes(code)) return code;
  return accountCodes[0];
}

/** First day of the month n-1 months ago … today, as YYYY-MM-DD (Riyadh has no DST, UTC dates are fine here). */
export function syncRange(months = 13, today = new Date()) {
  const y = today.getUTCFullYear(), m = today.getUTCMonth();
  const since = new Date(Date.UTC(y, m - (months - 1), 1));
  const iso = (d) => d.toISOString().slice(0, 10);
  return { since: iso(since), until: iso(today) };
}

/** "USD:3.75,AED:1.02" → { SAR: 1, USD: 3.75, AED: 1.02 } */
export function parseFx(s) {
  const fx = { SAR: 1 };
  for (const part of String(s || '').split(',')) {
    const [c, r] = part.split(':').map((x) => x?.trim());
    if (c && Number(r) > 0) fx[c.toUpperCase()] = Number(r);
  }
  return fx;
}

/** rows: [{ entity, month: 'YYYY-MM', amount }] → summed per entity+month, rounded to halalas. */
export function sumByEntityMonth(rows) {
  const out = new Map();
  for (const r of rows) {
    const k = `${r.entity}|${r.month}`;
    out.set(k, (out.get(k) || 0) + Number(r.amount || 0));
  }
  return [...out].map(([k, v]) => { const [entity, month] = k.split('|'); return { entity, month, amount: Math.round(v * 100) / 100 }; });
}

/** Weighted average rating across an entity's locations. */
export function combineRatings(list) {
  const count = list.reduce((a, x) => a + (x.count || 0), 0);
  if (!count) return { rating: list.find((x) => x.rating != null)?.rating ?? null, count: 0 };
  return { rating: Math.round((list.reduce((a, x) => a + (x.rating || 0) * (x.count || 0), 0) / count) * 100) / 100, count };
}

/** Writes one month of spend; MANUAL rows for the same entity/channel/month are replaced by the API figure. */
export async function upsertSpend(exec, { entity, month, amount }, channel, source) {
  await exec(
    `MERGE INTO ad_spend t
     USING (SELECT e.id eid, TO_DATE(:mon || '-01', 'YYYY-MM-DD') mon FROM entities e WHERE e.code = :code) s
        ON (t.entity_id = s.eid AND t.channel = :ch AND t.spend_month = s.mon)
     WHEN MATCHED THEN UPDATE SET t.amount = :amt, t.source = :src, t.updated_at = SYSTIMESTAMP
     WHEN NOT MATCHED THEN INSERT (entity_id, channel, spend_month, amount, source) VALUES (s.eid, :ch, s.mon, :amt, :src)`,
    { mon: month, code: entity, ch: channel, amt: amount, src: source },
  );
}

/**
 * Before writing a fresh sync, remove this source's rows for the entities it just read, from `since` on.
 * Without this, a campaign moved to another entity (CAMPAIGN_RULES) would leave its old row and be counted twice.
 * Only entities of accounts that answered are cleared, so a failed account keeps its last good figures.
 */
export async function clearSpend(exec, entityCodes, sinceDate, channel, source) {
  for (const code of entityCodes) {
    await exec(
      `DELETE FROM ad_spend WHERE source = :src AND channel = :ch AND spend_month >= TRUNC(TO_DATE(:since, 'YYYY-MM-DD'), 'MM')
          AND entity_id = (SELECT id FROM entities WHERE code = :code)`,
      { src: source, ch: channel, since: sinceDate, code },
    );
  }
}

/** Google OAuth: refresh token → short-lived access token (Google Ads and Business Profile share it). */
export async function googleAccessToken(env, fetchFn = fetch) {
  const res = await fetchFn('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_OAUTH_CLIENT_ID || '', client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET || '',
      refresh_token: env.GOOGLE_OAUTH_REFRESH_TOKEN || '', grant_type: 'refresh_token' }).toString(),
  });
  const body = await res.json();
  if (!res.ok || !body.access_token) throw new Error(`Google sign-in: ${body.error_description || body.error || res.status}`);
  return body.access_token;
}
