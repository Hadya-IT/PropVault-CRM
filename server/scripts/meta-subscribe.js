// Subscribes each Page in META_PAGE_MAP to this app's "leadgen" webhook, then prints the subscription.
//   node scripts/meta-subscribe.js          (subscribe + show)
//   node scripts/meta-subscribe.js --check  (show only)
// Uses META_SYSTEM_TOKEN from .env. Never prints a token.
import 'dotenv/config';
import { parseMap } from '../src/lib/leadIntake.js';

const v = process.env.META_GRAPH_VERSION || 'v23.0';
const toks = [...String(process.env.META_SYSTEM_TOKENS || '').split(','), process.env.META_SYSTEM_TOKEN].map((x) => (x || '').trim()).filter(Boolean);
if (!toks.length) { console.error('META_SYSTEM_TOKENS is not set in .env'); process.exit(1); }
const pages = [...parseMap(process.env.META_PAGE_MAP).entries()];
if (!pages.length) { console.error('META_PAGE_MAP is empty, e.g. META_PAGE_MAP=986581167866011:HGR'); process.exit(1); }
const g = async (path, opts = {}, token) => {
  const res = await fetch(`https://graph.facebook.com/${v}/${path}`, { ...opts, headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error?.message || `HTTP ${res.status}`);
  return body;
};
let bad = 0;
for (const [pageId, entity] of pages) {
  try {
    let pt, name, err;
    for (const t of toks) { try { ({ access_token: pt, name } = await g(`${pageId}?fields=access_token,name`, {}, t)); if (pt) break; } catch (e) { err = e; } }
    if (!pt) throw err || new Error('no token can see this Page');
    if (!process.argv.includes('--check')) await g(`${pageId}/subscribed_apps?subscribed_fields=leadgen`, { method: 'POST' }, pt);
    const subs = await g(`${pageId}/subscribed_apps`, {}, pt);
    const apps = (subs.data || []).map((a) => `${a.name} [${(a.subscribed_fields || []).join(',')}]`);
    console.log(`OK  ${entity}  ${name} (${pageId})  apps: ${apps.join('; ') || 'none'}`);
  } catch (e) { bad++; console.log(`ERR ${entity}  page ${pageId}: ${e.message}`); }
}
process.exit(bad ? 1 : 0);
