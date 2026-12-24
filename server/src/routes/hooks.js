// Public webhooks: Meta Lead Ads and Google Ads lead forms. No session, no CSRF header (callers are Meta / Google),
// so every request is authenticated by its provider signature or key, and rate-limited.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { tx, query } from '../db.js';
import { intakeLead, logHook, parseMap } from '../lib/leadIntake.js';

const safeEq = (a, b) => {
  const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
};

export function metaSignatureOk(rawBody, header, appSecret) {
  if (!appSecret || !header || !Buffer.isBuffer(rawBody)) return false;
  const expected = 'sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return safeEq(header, expected);
}

/** Meta field_data [{name, values:[..]}] → { name: 'value' } */
export function metaAnswers(fieldData = []) {
  const out = {};
  for (const f of fieldData) if (f?.name) out[String(f.name).toLowerCase()] = (f.values || []).join(', ');
  return out;
}

/** Google user_column_data [{column_id, column_name, string_value}] → { full_name: 'value', ... } */
export function googleAnswers(cols = []) {
  const out = {};
  for (const c of cols) {
    const key = String(c.column_id || c.column_name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    if (key) out[key] = c.string_value ?? '';
  }
  return out;
}

/** META_SYSTEM_TOKENS (comma-separated, one per portfolio) plus the older single META_SYSTEM_TOKEN. */
export function metaTokens(cfg) {
  return [...String(cfg.META_SYSTEM_TOKENS || '').split(','), cfg.META_SYSTEM_TOKEN].map((x) => (x || '').trim()).filter(Boolean);
}

export function hooksRoutes({ cfg, logger, fetchFn = fetch, db = { tx, query } }) {
  const r = express.Router();
  r.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false }));
  const graph = (path) => `https://graph.facebook.com/${cfg.META_GRAPH_VERSION}/${path}`;
  const pageTokens = new Map(); // page_id → { token, at }

  // One system-user token per Meta business portfolio (Pages sit in 5 portfolios); try each until one can see the Page.
  const sysTokens = () => metaTokens(cfg);
  async function pageToken(pageId) {
    const hit = pageTokens.get(pageId);
    if (hit && Date.now() - hit.at < 3_600_000) return hit.token;
    let lastErr = 'no META_SYSTEM_TOKENS set';
    for (const t of sysTokens()) {
      const res = await fetchFn(graph(`${encodeURIComponent(pageId)}?fields=access_token`), { headers: { Authorization: `Bearer ${t}` } });
      const body = await res.json();
      if (res.ok && body.access_token) { pageTokens.set(pageId, { token: body.access_token, at: Date.now() }); return body.access_token; }
      lastErr = body?.error?.message || `HTTP ${res.status}`;
    }
    throw new Error(`page token: ${lastErr}`);
  }

  // ---- Meta: verification handshake ----
  r.get('/meta', (req, res) => {
    if (req.query['hub.mode'] === 'subscribe' && cfg.META_VERIFY_TOKEN && safeEq(req.query['hub.verify_token'], cfg.META_VERIFY_TOKEN)) {
      return res.type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
    }
    res.sendStatus(403);
  });

  // ---- Meta: leadgen events ----
  r.post('/meta', express.raw({ type: '*/*', limit: '200kb' }), async (req, res) => {
    if (!metaSignatureOk(req.body, req.get('X-Hub-Signature-256'), cfg.META_APP_SECRET)) return res.sendStatus(401);
    let payload;
    try { payload = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
    const pageMap = parseMap(cfg.META_PAGE_MAP);
    const formMap = parseMap(cfg.META_FORM_MAP);
    let failed = false;
    for (const entry of payload.entry || []) {
      for (const ch of entry.changes || []) {
        if (ch.field !== 'leadgen') continue;
        const v = ch.value || {};
        const entityCode = formMap.get(String(v.form_id)) || pageMap.get(String(v.page_id));
        try {
          if (!entityCode) throw new Error(`page ${v.page_id} / form ${v.form_id} is not mapped to an entity`);
          const token = await pageToken(String(v.page_id));
          const fields = 'created_time,field_data,ad_id,ad_name,adset_name,campaign_id,campaign_name,form_id,platform,is_organic';
          const lr = await fetchFn(graph(`${encodeURIComponent(v.leadgen_id)}?fields=${fields}`), { headers: { Authorization: `Bearer ${token}` } });
          const lead = await lr.json();
          if (!lr.ok) throw new Error(`lead fetch: ${lead?.error?.message || lr.status}`);
          const out = await db.tx((exec) => intakeLead(exec, {
            entityCode, source: 'META', externalId: v.leadgen_id, leadSource: 'Meta Ads',
            answers: metaAnswers(lead.field_data),
            meta: { page_id: v.page_id, form_id: lead.form_id ?? v.form_id, ad_id: lead.ad_id ?? v.ad_id, ad_name: lead.ad_name,
              adset_name: lead.adset_name, campaign_id: lead.campaign_id, campaign_name: lead.campaign_name,
              platform: lead.platform, is_organic: lead.is_organic, created_time: lead.created_time },
          }));
          await db.tx((exec) => logHook(exec, { provider: 'META', externalId: v.leadgen_id, entityCode, status: out.created ? 'created' : 'duplicate' }));
          logger?.info({ leadgen: v.leadgen_id, entityCode, leadId: out.id, created: out.created }, 'meta lead');
        } catch (err) {
          failed = true;
          logger?.error({ err: err.message, leadgen: v.leadgen_id }, 'meta lead failed');
          await db.tx((exec) => logHook(exec, { provider: 'META', externalId: v.leadgen_id, entityCode, status: 'error', error: err.message, payload: v })).catch(() => {});
        }
      }
    }
    // 500 makes Meta retry later; duplicates are skipped by (source, external_id), so retries are safe.
    res.sendStatus(failed ? 500 : 200);
  });

  // ---- Google Ads lead form webhook ----
  r.post('/google', express.json({ limit: '100kb' }), async (req, res) => {
    const b = req.body || {};
    if (!cfg.GOOGLE_LEAD_KEY || !safeEq(b.google_key, cfg.GOOGLE_LEAD_KEY)) return res.sendStatus(401);
    const entityCode = parseMap(cfg.GOOGLE_FORM_MAP).get(String(b.form_id)) || parseMap(cfg.GOOGLE_CAMPAIGN_MAP).get(String(b.campaign_id));
    const answers = googleAnswers(b.user_column_data);
    try {
      if (!entityCode) throw new Error(`form ${b.form_id} / campaign ${b.campaign_id} is not mapped to an entity`);
      const out = await db.tx((exec) => intakeLead(exec, {
        entityCode, source: 'GOOGLE', externalId: b.lead_id, leadSource: 'Google Ads', answers, test: !!b.is_test,
        meta: { form_id: b.form_id, campaign_id: b.campaign_id, adgroup_id: b.adgroup_id, creative_id: b.creative_id, gcl_id: b.gcl_id },
      }));
      await db.tx((exec) => logHook(exec, { provider: 'GOOGLE', externalId: b.lead_id, entityCode, status: out.created ? 'created' : 'duplicate' }));
      res.json({});
    } catch (err) {
      logger?.error({ err: err.message, lead: b.lead_id }, 'google lead failed');
      const { google_key: _k, ...safe } = b; // never store the key
      await db.tx((exec) => logHook(exec, { provider: 'GOOGLE', externalId: b.lead_id, entityCode, status: 'error', error: err.message, payload: safe })).catch(() => {});
      // Unmapped forms get 200 so Google does not retry forever; the event is kept in hook_events.
      res.status(entityCode ? 500 : 200).json({});
    }
  });

  return r;
}
