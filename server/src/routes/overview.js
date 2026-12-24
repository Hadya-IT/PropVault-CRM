import { Router } from 'express';
import { ah, forbidden } from '../lib/errors.js';
import { query } from '../db.js';
import { canAccess, visibleEntityIds } from '../auth/authz.js';
import { requireEntity } from '../middleware/auth.js';

const n = (v) => Number(v || 0);
const OCCUPIED = `('Leased','Occupied')`;
const ANNUAL = `NVL(rent_amount,0) * CASE rent_period WHEN 'month' THEN 12 WHEN 'day' THEN 365 ELSE 1 END`;

/**
 * Dashboard data, computed in the database, limited to entities the user may see
 * and where the overview module is viewable.
 */
export function overviewRoutes() {
  const r = Router();

  // ---------- Group overview ----------
  r.get('/overview', ah(async (req, res) => {
    const ctx = req.ctx;
    const vis = visibleEntityIds(ctx);
    const { rows: ents } = await query(`SELECT id, code, name, industry, color FROM entities WHERE active = 1 ORDER BY sort_order, name`);
    const allowed = ents.filter((e) => (vis === 'all' || vis.includes(e.id)) && canAccess(ctx, e.id, 'overview', 'view'));
    if (!allowed.length) return res.json({ entities: [], sources: [], stages: [], quality: [] });

    const binds = Object.fromEntries(allowed.map((e, i) => [`e${i}`, e.id]));
    const IN = allowed.map((_, i) => `:e${i}`).join(',');

    const [units, leads, members, maint, sources, stages, quality] = await Promise.all([
      query(`SELECT entity_id, category, COUNT(*) total, SUM(CASE WHEN status IN ${OCCUPIED} THEN 1 ELSE 0 END) occupied,
                    SUM(CASE WHEN status IN ${OCCUPIED} THEN ${ANNUAL} ELSE 0 END) annual_rent
               FROM units WHERE deleted_at IS NULL AND entity_id IN (${IN}) GROUP BY entity_id, category`, binds),
      query(`SELECT l.entity_id, COUNT(*) total, SUM(l.value_amount) pipeline, ROUND(AVG(l.score)) avg_score,
                    SUM(CASE WHEN s.is_won = 1 THEN 1 ELSE 0 END) won, SUM(CASE WHEN s.is_won = 1 THEN l.value_amount ELSE 0 END) won_value
               FROM leads l LEFT JOIN entity_stages s ON s.id = l.stage_id
              WHERE l.deleted_at IS NULL AND NVL(s.is_lost,0) = 0 AND l.entity_id IN (${IN}) GROUP BY l.entity_id`, binds),
      query(`SELECT entity_id, SUM(CASE WHEN status = 'Active' THEN 1 ELSE 0 END) active, COUNT(*) total,
                    SUM(CASE WHEN status = 'Active' THEN NVL(mrr_amount,0) ELSE 0 END) mrr, ROUND(AVG(nps),1) nps
               FROM contacts WHERE deleted_at IS NULL AND entity_id IN (${IN}) GROUP BY entity_id`, binds),
      query(`SELECT entity_id, COUNT(*) open FROM maintenance_requests
              WHERE deleted_at IS NULL AND status NOT IN ('Resolved','Closed') AND entity_id IN (${IN}) GROUP BY entity_id`, binds),
      query(`SELECT entity_id, NVL(lead_source,'Other') source, COUNT(*) cnt FROM leads
              WHERE deleted_at IS NULL AND entity_id IN (${IN}) GROUP BY entity_id, NVL(lead_source,'Other')`, binds),
      query(`SELECT s.entity_id, s.name, MIN(s.sort_order) sort_order, MIN(s.color) color, COUNT(l.id) cnt
               FROM entity_stages s LEFT JOIN leads l ON l.stage_id = s.id AND l.deleted_at IS NULL
              WHERE s.active = 1 AND s.is_lost = 0 AND s.entity_id IN (${IN})
              GROUP BY s.entity_id, s.name`, binds),
      query(`SELECT l.entity_id, NVL(l.quality_owner,'Unassigned') owner, COUNT(*) cnt, SUM(l.value_amount) pipeline,
                    SUM(CASE WHEN s.is_won = 1 THEN 1 ELSE 0 END) won
               FROM leads l LEFT JOIN entity_stages s ON s.id = l.stage_id
              WHERE l.deleted_at IS NULL AND l.entity_id IN (${IN}) GROUP BY l.entity_id, NVL(l.quality_owner,'Unassigned')`, binds),
    ]);

    const by = (rows) => Object.fromEntries(rows.rows.map((x) => [x.entity_id, x]));
    const L = by(leads), M = by(members), X = by(maint);
    const entities = allowed.map((e) => {
      const cats = units.rows.filter((u) => u.entity_id === e.id);
      const total = cats.reduce((s, c) => s + n(c.total), 0);
      const occ = cats.reduce((s, c) => s + n(c.occupied), 0);
      const l = L[e.id] || {}, m = M[e.id] || {};
      return {
        id: e.id, code: e.code, name: e.name, industry: e.industry, color: e.color,
        units: total, occupied: occ, occupancy: total ? Math.round((occ / total) * 100) : 0,
        annualRent: cats.reduce((s, c) => s + n(c.annual_rent), 0),
        categories: cats.map((c) => ({ category: c.category, total: n(c.total), occupied: n(c.occupied),
          occupancy: n(c.total) ? Math.round((n(c.occupied) / n(c.total)) * 100) : 0 })),
        leads: n(l.total), pipeline: n(l.pipeline), won: n(l.won), wonValue: n(l.won_value), avgScore: n(l.avg_score),
        activeMembers: n(m.active), members: n(m.total), mrr: n(m.mrr), nps: m.nps == null ? null : Number(m.nps),
        openMaintenance: n((X[e.id] || {}).open),
      };
    });

    res.json({
      entities,
      sources: sources.rows.map((s) => ({ entityId: s.entity_id, source: s.source, count: n(s.cnt) })),
      stages: stages.rows.map((s) => ({ entityId: s.entity_id, name: s.name, order: n(s.sort_order), color: s.color, count: n(s.cnt) })),
      quality: quality.rows.map((q) => ({ entityId: q.entity_id, owner: q.owner, count: n(q.cnt), pipeline: n(q.pipeline), won: n(q.won) })),
    });
  }));

  // ---------- Single entity overview ----------
  r.get('/entities/:entityCode/summary', requireEntity, ah(async (req, res) => {
    const id = req.entity.id;
    if (!canAccess(req.ctx, id, 'overview', 'view')) throw forbidden();
    const b = { id };
    const [byStatus, byFloor, leads, members, bookings, maint, mix, mrrByPlan, deals] = await Promise.all([
      query(`SELECT category, status, COUNT(*) cnt, SUM(${ANNUAL}) rent FROM units WHERE deleted_at IS NULL AND entity_id = :id GROUP BY category, status`, b),
      query(`SELECT * FROM (SELECT NVL(floor,'—') floor, SUM(${ANNUAL}) rent FROM units
              WHERE deleted_at IS NULL AND entity_id = :id AND status IN ${OCCUPIED} GROUP BY NVL(floor,'—') ORDER BY 2 DESC) WHERE ROWNUM <= 8`, b),
      query(`SELECT * FROM (SELECT l.id, l.name, l.category, l.value_amount, l.score, s.name stage, s.color
               FROM leads l LEFT JOIN entity_stages s ON s.id = l.stage_id
              WHERE l.deleted_at IS NULL AND l.entity_id = :id AND NVL(s.is_lost,0) = 0 AND NVL(s.is_won,0) = 0
              ORDER BY l.created_at DESC) WHERE ROWNUM <= 6`, b),
      query(`SELECT * FROM (SELECT id, name, company, plan, mrr_amount, nps, TO_CHAR(renewal_date,'YYYY-MM-DD') renewal_date
               FROM contacts WHERE deleted_at IS NULL AND entity_id = :id AND status = 'Active' ORDER BY NVL(mrr_amount,0) DESC) WHERE ROWNUM <= 6`, b),
      query(`SELECT * FROM (SELECT bk.id, u.name unit_name, c.name contact_name, bk.starts_at, bk.ends_at, bk.total_amount, bk.status
               FROM bookings bk JOIN units u ON u.id = bk.unit_id LEFT JOIN contacts c ON c.id = bk.contact_id
              WHERE bk.deleted_at IS NULL AND bk.entity_id = :id AND bk.ends_at >= SYSTIMESTAMP ORDER BY bk.starts_at) WHERE ROWNUM <= 6`, b),
      query(`SELECT priority, COUNT(*) cnt FROM maintenance_requests WHERE deleted_at IS NULL AND entity_id = :id AND status NOT IN ('Resolved','Closed') GROUP BY priority`, b),
      query(`SELECT NVL(JSON_VALUE(attrs,'$.member_type'), NVL(contact_type,'Other')) mtype, COUNT(*) cnt FROM contacts
              WHERE deleted_at IS NULL AND entity_id = :id AND status = 'Active' GROUP BY NVL(JSON_VALUE(attrs,'$.member_type'), NVL(contact_type,'Other'))`, b),
      query(`SELECT NVL(unit_type,'Other') utype, SUM(${ANNUAL}) rent FROM units WHERE deleted_at IS NULL AND entity_id = :id AND status IN ${OCCUPIED} GROUP BY NVL(unit_type,'Other')`, b),
      query(`SELECT status, COUNT(*) cnt, SUM(amount) amount FROM deals WHERE deleted_at IS NULL AND entity_id = :id GROUP BY status`, b),
    ]);

    res.json({
      entity: req.entity,
      units: byStatus.rows.map((x) => ({ category: x.category, status: x.status, count: n(x.cnt), rent: n(x.rent) })),
      revenueByFloor: byFloor.rows.map((x) => ({ floor: x.floor, rent: n(x.rent) })),
      leads: leads.rows.map((x) => ({ id: x.id, name: x.name, category: x.category, value: n(x.value_amount), score: n(x.score), stage: x.stage, color: x.color })),
      members: members.rows.map((x) => ({ ...x, mrr_amount: n(x.mrr_amount) })),
      bookings: bookings.rows.map((x) => ({ ...x, total_amount: n(x.total_amount) })),
      maintenance: maint.rows.map((x) => ({ priority: x.priority, count: n(x.cnt) })),
      memberMix: mix.rows.map((x) => ({ type: x.mtype, count: n(x.cnt) })),
      rentByType: mrrByPlan.rows.map((x) => ({ type: x.utype, rent: n(x.rent) })),
      deals: deals.rows.map((x) => ({ status: x.status, count: n(x.cnt), amount: n(x.amount) })),
    });
  }));

  // ---------- Sales management dashboard (approved mockups, Dec 2026) ----------
  // Everything is computed from leads, stages and LEAD_STAGE_HISTORY; ad spend from AD_SPEND.
  r.get('/entities/:entityCode/sales', requireEntity, ah(async (req, res) => {
    const id = req.entity.id;
    if (!canAccess(req.ctx, id, 'overview', 'view')) throw forbidden();
    const months = salesMonths(req.query.months);
    const trendMonths = Math.max(6, months);
    const b = { id, m: months };
    const D = `(SELECT ADD_MONTHS(TRUNC(SYSDATE), -:m) f, ADD_MONTHS(TRUNC(SYSDATE), -2 * :m) pf FROM dual) d`;
    const OPEN = 's.is_won = 0 AND s.is_lost = 0';

    const [leadK, outK, openNow, openPrev, sources, stages, reached, forecast, next3, trendL, trendW, svc, grades, spend, spendCh, selectFields] = await Promise.all([
      query(`SELECT SUM(CASE WHEN l.created_at >= d.f THEN 1 ELSE 0 END) cur,
                    SUM(CASE WHEN l.created_at >= d.pf AND l.created_at < d.f THEN 1 ELSE 0 END) prev
               FROM leads l, ${D} WHERE l.entity_id = :id AND l.deleted_at IS NULL`, b),
      query(`SELECT SUM(CASE WHEN s.is_won = 1 AND h.changed_at >= d.f THEN 1 ELSE 0 END) won_cur,
                    SUM(CASE WHEN s.is_won = 1 AND h.changed_at < d.f THEN 1 ELSE 0 END) won_prev,
                    SUM(CASE WHEN s.is_won = 1 AND h.changed_at >= d.f THEN l.value_amount ELSE 0 END) won_value,
                    SUM(CASE WHEN s.is_lost = 1 AND h.changed_at >= d.f THEN 1 ELSE 0 END) lost_cur,
                    SUM(CASE WHEN s.is_lost = 1 AND h.changed_at < d.f THEN 1 ELSE 0 END) lost_prev
               FROM lead_stage_history h JOIN entity_stages s ON s.id = h.to_stage_id
               JOIN leads l ON l.id = h.lead_id AND l.deleted_at IS NULL, ${D}
              WHERE h.entity_id = :id AND h.changed_at >= d.pf`, b),
      query(`SELECT COUNT(*) cnt, NVL(SUM(l.value_amount),0) val FROM leads l JOIN entity_stages s ON s.id = l.stage_id
              WHERE l.entity_id = :id AND l.deleted_at IS NULL AND s.active = 1 AND ${OPEN}`, { id }),
      query(`SELECT COUNT(*) cnt FROM (
               SELECT h.lead_id, h.to_stage_id, ROW_NUMBER() OVER (PARTITION BY h.lead_id ORDER BY h.changed_at DESC, h.id DESC) rn
                 FROM lead_stage_history h, ${D} WHERE h.entity_id = :id AND h.changed_at < d.f) x
               JOIN entity_stages s ON s.id = x.to_stage_id JOIN leads l ON l.id = x.lead_id AND l.deleted_at IS NULL
              WHERE x.rn = 1 AND ${OPEN}`, b),
      query(`SELECT NVL(l.lead_source,'Other') src, COUNT(*) cnt FROM leads l, ${D}
              WHERE l.entity_id = :id AND l.deleted_at IS NULL AND l.created_at >= d.f GROUP BY NVL(l.lead_source,'Other') ORDER BY 2 DESC`, b),
      query(`SELECT s.id, s.name, s.sort_order, s.color, s.stage_value, s.probability, s.is_won, s.is_lost,
                    COUNT(l.id) cnt, NVL(SUM(l.value_amount),0) val
               FROM entity_stages s LEFT JOIN leads l ON l.stage_id = s.id AND l.deleted_at IS NULL
              WHERE s.entity_id = :id AND s.active = 1
              GROUP BY s.id, s.name, s.sort_order, s.color, s.stage_value, s.probability, s.is_won, s.is_lost
              ORDER BY s.sort_order`, { id }),
      // Furthest stage each lead created in the period has reached (lost stage ignored) -> funnel
      query(`SELECT reached, COUNT(*) cnt FROM (
               SELECT h.lead_id, MAX(s.sort_order) reached FROM lead_stage_history h
                 JOIN entity_stages s ON s.id = h.to_stage_id JOIN leads l ON l.id = h.lead_id, ${D}
                WHERE h.entity_id = :id AND l.deleted_at IS NULL AND l.created_at >= d.f AND s.is_lost = 0
                GROUP BY h.lead_id) GROUP BY reached`, b),
      query(`SELECT
               SUM(CASE WHEN l.expected_close_date >= TRUNC(SYSDATE) AND l.expected_close_date < ADD_MONTHS(TRUNC(SYSDATE),3) THEN 1 ELSE 0 END) c3,
               SUM(CASE WHEN l.expected_close_date >= TRUNC(SYSDATE) AND l.expected_close_date < ADD_MONTHS(TRUNC(SYSDATE),3) THEN l.value_amount ELSE 0 END) v3,
               SUM(CASE WHEN l.expected_close_date >= TRUNC(SYSDATE) AND l.expected_close_date < ADD_MONTHS(TRUNC(SYSDATE),6) THEN 1 ELSE 0 END) c6,
               SUM(CASE WHEN l.expected_close_date >= TRUNC(SYSDATE) AND l.expected_close_date < ADD_MONTHS(TRUNC(SYSDATE),6) THEN l.value_amount ELSE 0 END) v6,
               SUM(CASE WHEN l.expected_close_date >= TRUNC(SYSDATE) AND l.expected_close_date < ADD_MONTHS(TRUNC(SYSDATE),9) THEN 1 ELSE 0 END) c9,
               SUM(CASE WHEN l.expected_close_date >= TRUNC(SYSDATE) AND l.expected_close_date < ADD_MONTHS(TRUNC(SYSDATE),9) THEN l.value_amount ELSE 0 END) v9,
               SUM(CASE WHEN l.expected_close_date >= TRUNC(SYSDATE) AND l.expected_close_date < ADD_MONTHS(TRUNC(SYSDATE),12) THEN 1 ELSE 0 END) c12,
               SUM(CASE WHEN l.expected_close_date >= TRUNC(SYSDATE) AND l.expected_close_date < ADD_MONTHS(TRUNC(SYSDATE),12) THEN l.value_amount ELSE 0 END) v12,
               SUM(CASE WHEN l.expected_close_date IS NULL THEN 1 ELSE 0 END) no_date,
               SUM(CASE WHEN l.expected_close_date < TRUNC(SYSDATE) THEN 1 ELSE 0 END) overdue
               FROM leads l JOIN entity_stages s ON s.id = l.stage_id
              WHERE l.entity_id = :id AND l.deleted_at IS NULL AND ${OPEN}`, { id }),
      query(`SELECT TO_CHAR(TRUNC(l.expected_close_date,'MM'),'YYYY-MM') mon, COUNT(*) cnt, NVL(SUM(l.value_amount),0) val
               FROM leads l JOIN entity_stages s ON s.id = l.stage_id
              WHERE l.entity_id = :id AND l.deleted_at IS NULL AND ${OPEN}
                AND l.expected_close_date >= TRUNC(SYSDATE) AND l.expected_close_date < ADD_MONTHS(TRUNC(SYSDATE,'MM'),3)
              GROUP BY TO_CHAR(TRUNC(l.expected_close_date,'MM'),'YYYY-MM')`, { id }),
      query(`SELECT TO_CHAR(TRUNC(CAST(l.created_at AS DATE),'MM'),'YYYY-MM') mon, COUNT(*) cnt FROM leads l
              WHERE l.entity_id = :id AND l.deleted_at IS NULL AND l.created_at >= ADD_MONTHS(TRUNC(SYSDATE,'MM'), 1 - :tm)
              GROUP BY TO_CHAR(TRUNC(CAST(l.created_at AS DATE),'MM'),'YYYY-MM')`, { id, tm: trendMonths }),
      query(`SELECT TO_CHAR(TRUNC(CAST(h.changed_at AS DATE),'MM'),'YYYY-MM') mon, COUNT(*) cnt, NVL(SUM(l.value_amount),0) val
               FROM lead_stage_history h JOIN entity_stages s ON s.id = h.to_stage_id AND s.is_won = 1
               JOIN leads l ON l.id = h.lead_id AND l.deleted_at IS NULL
              WHERE h.entity_id = :id AND h.changed_at >= ADD_MONTHS(TRUNC(SYSDATE,'MM'), 1 - :tm)
              GROUP BY TO_CHAR(TRUNC(CAST(h.changed_at AS DATE),'MM'),'YYYY-MM')`, { id, tm: trendMonths }),
      query(`SELECT NVL(l.service_type,'Not set') v, COUNT(*) cnt, NVL(SUM(l.value_amount),0) val
               FROM leads l JOIN entity_stages s ON s.id = l.stage_id
              WHERE l.entity_id = :id AND l.deleted_at IS NULL AND ${OPEN} GROUP BY NVL(l.service_type,'Not set') ORDER BY 2 DESC`, { id }),
      query(`SELECT NVL(l.grade,'-') v, COUNT(*) cnt FROM leads l JOIN entity_stages s ON s.id = l.stage_id
              WHERE l.entity_id = :id AND l.deleted_at IS NULL AND ${OPEN} GROUP BY NVL(l.grade,'-')`, { id }),
      query(`SELECT SUM(CASE WHEN a.spend_month >= TRUNC(d.f,'MM') THEN a.amount ELSE 0 END) cur,
                    SUM(CASE WHEN a.spend_month < TRUNC(d.f,'MM') THEN a.amount ELSE 0 END) prev,
                    COUNT(*) n
               FROM ad_spend a, ${D} WHERE a.entity_id = :id AND a.spend_month >= TRUNC(d.pf,'MM')`, b),
      query(`SELECT a.channel, SUM(a.amount) amt FROM ad_spend a, ${D}
              WHERE a.entity_id = :id AND a.spend_month >= TRUNC(d.f,'MM') GROUP BY a.channel ORDER BY 2 DESC`, b),
      query(`SELECT DISTINCT fd.field_key, fd.label, fd.field_type FROM field_definitions fd
               JOIN entity_modules em ON em.id = fd.entity_module_id
              WHERE em.entity_id = :id AND em.module_code = 'leads' AND fd.field_type IN ('select','date')`, { id }),
    ]);

    // Distributions of entity-specific pick lists (menu type, client type ...) and upcoming dated items.
    const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/; // keys come from FIELD_DEFINITIONS; checked before use in a JSON path
    const attrDist = [];
    let upcoming = null;
    for (const f of selectFields.rows.filter((x) => KEY_RE.test(x.field_key))) {
      if (f.field_type === 'select') {
        const r2 = await query(`SELECT NVL(JSON_VALUE(l.attrs, '$.${f.field_key}'),'Not set') v, COUNT(*) cnt
                                  FROM leads l JOIN entity_stages s ON s.id = l.stage_id
                                 WHERE l.entity_id = :id AND l.deleted_at IS NULL AND ${OPEN}
                                 GROUP BY NVL(JSON_VALUE(l.attrs, '$.${f.field_key}'),'Not set') ORDER BY 2 DESC`, { id });
        attrDist.push({ key: f.field_key, label: f.label, items: r2.rows.map((x) => ({ label: x.v, count: n(x.cnt) })) });
      } else if (!upcoming && ['event_date', 'start_date'].includes(f.field_key)) {
        const r3 = await query(`SELECT COUNT(*) cnt FROM leads l JOIN entity_stages s ON s.id = l.stage_id
                                 WHERE l.entity_id = :id AND l.deleted_at IS NULL AND s.is_lost = 0
                                   AND JSON_VALUE(l.attrs, '$.${f.field_key}') BETWEEN TO_CHAR(SYSDATE,'YYYY-MM-DD') AND TO_CHAR(SYSDATE + 30,'YYYY-MM-DD')`, { id });
        upcoming = { label: f.label, count: n(r3.rows[0]?.cnt) };
      }
    }

    // H-Gourmet style payment tracking: only when the entity has a payment_status field on its leads.
    let payments = null;
    if (selectFields.rows.some((f) => f.field_key === 'payment_status')) {
      const pr = await query(`SELECT NVL(JSON_VALUE(l.attrs, '$.payment_status'),'Not set') st, COUNT(*) cnt,
                                     NVL(SUM(l.value_amount),0) val,
                                     NVL(SUM(JSON_VALUE(l.attrs, '$.amount_paid' RETURNING NUMBER NULL ON ERROR)),0) paid
                                FROM leads l JOIN entity_stages s ON s.id = l.stage_id
                               WHERE l.entity_id = :id AND l.deleted_at IS NULL AND s.is_lost = 0
                                 AND JSON_VALUE(l.attrs, '$.payment_status') IS NOT NULL
                               GROUP BY NVL(JSON_VALUE(l.attrs, '$.payment_status'),'Not set') ORDER BY 2 DESC`, { id });
      const rows = pr.rows.map((x) => ({ label: x.st, count: n(x.cnt), value: n(x.val), paid: n(x.paid) }));
      payments = paymentSummary(rows);
    }
    const cm = await query(`SELECT COUNT(*) cnt FROM lead_stage_history h JOIN entity_stages s ON s.id = h.to_stage_id AND s.is_won = 1
                               JOIN leads l ON l.id = h.lead_id AND l.deleted_at IS NULL
                              WHERE h.entity_id = :id AND h.changed_at >= TRUNC(SYSDATE,'MM')`, { id });
    const rv = await query(`SELECT rating, review_count, fetched_at FROM entity_reviews WHERE entity_id = :id AND source = 'GOOGLE'`, { id });
    const reviews = rv.rows[0] ? { rating: rv.rows[0].rating == null ? null : n(rv.rows[0].rating), count: n(rv.rows[0].review_count), fetchedAt: rv.rows[0].fetched_at } : null;

    const lk = leadK.rows[0] || {}, ok = outK.rows[0] || {};
    const stageRows = stages.rows.map((s) => ({
      id: s.id, name: s.name, order: n(s.sort_order), color: s.color, stageValue: s.stage_value == null ? null : n(s.stage_value),
      probability: n(s.probability), isWon: s.is_won === 1, isLost: s.is_lost === 1, count: n(s.cnt), value: n(s.val),
    }));
    const leadsCur = n(lk.cur), leadsPrev = n(lk.prev);
    const wonCur = n(ok.won_cur), wonPrev = n(ok.won_prev);

    // Funnel: first step = all leads of the period; then leads that reached each stage or beyond.
    const reachedRows = reached.rows.map((x) => ({ reached: n(x.reached), count: n(x.cnt) }));
    const funnel = stageRows.filter((s) => !s.isLost).map((s, i) => ({
      name: s.name,
      count: i === 0 ? leadsCur : reachedRows.filter((x) => x.reached >= s.order).reduce((a, x) => a + x.count, 0),
    }));

    const fc = forecast.rows[0] || {};
    const sp = spend.rows[0] || {};
    const monthKeys = lastMonths(trendMonths);
    const byMon = (rows) => Object.fromEntries(rows.map((x) => [x.mon, x]));
    const tl = byMon(trendL.rows), tw = byMon(trendW.rows), nx = byMon(next3.rows);
    const openStages = stageRows.filter((s) => !s.isWon && !s.isLost);
    const countWhere = (re) => openStages.filter((s) => re.test(s.name)).reduce((a, s) => a + s.count, 0);

    res.json({
      entity: req.entity,
      months,
      kpis: {
        leads: { cur: leadsCur, prev: leadsPrev },
        pipeline: { cur: n(openNow.rows[0]?.cnt), prev: n(openPrev.rows[0]?.cnt), value: n(openNow.rows[0]?.val) },
        signed: { cur: wonCur, prev: wonPrev, value: n(ok.won_value) },
        closed: { cur: n(ok.lost_cur), prev: n(ok.lost_prev) },
        conversion: { cur: pct(wonCur, leadsCur), prev: pct(wonPrev, leadsPrev) },
        adSpend: n(sp.n) ? { cur: n(sp.cur), prev: n(sp.prev) } : null,
      },
      sources: sources.rows.map((x) => ({ label: x.src, count: n(x.cnt) })),
      stages: stageRows,
      funnel,
      proposals: countWhere(/proposal|quotation|offer/i),
      signingPending: countWhere(/signing|agreement|contract|payment/i),
      forecast: [3, 6, 9, 12].map((m) => ({ months: m, count: n(fc[`c${m}`]), value: n(fc[`v${m}`]) })),
      forecastNoDate: n(fc.no_date),
      forecastOverdue: n(fc.overdue),
      next3: lastMonths(3, 0).map((mon) => ({ month: mon, count: n(nx[mon]?.cnt), value: n(nx[mon]?.val) })),
      trend: monthKeys.map((mon) => ({ month: mon, leads: n(tl[mon]?.cnt), signed: n(tw[mon]?.cnt), signedValue: n(tw[mon]?.val) })),
      serviceTypes: svc.rows.map((x) => ({ label: x.v, count: n(x.cnt), value: n(x.val) })),
      grades: grades.rows.map((x) => ({ label: x.v, count: n(x.cnt) })),
      adSpendByChannel: spendCh.rows.map((x) => ({ label: x.channel, amount: n(x.amt) })),
      attrDist,
      upcoming,
      payments,
      wonThisMonth: n(cm.rows[0]?.cnt),
      reviews, // filled by scripts/sync-google-reviews.js
    });
  }));

  return r;
}

/** Received = amounts paid; pending = booked value not yet paid (never below 0). */
export function paymentSummary(rows) {
  const value = rows.reduce((a, r) => a + r.value, 0);
  const received = rows.reduce((a, r) => a + (r.label === 'Paid' && !r.paid ? r.value : r.paid), 0);
  return { leads: rows.reduce((a, r) => a + r.count, 0), received, pending: Math.max(0, value - received), byStatus: rows.map(({ label, count, value: v }) => ({ label, count, value: v })) };
}

/** 3 | 6 | 9 | 12 months; anything else falls back to 3. */
export function salesMonths(v) {
  const m = Number(v);
  return [3, 6, 9, 12].includes(m) ? m : 3;
}

export function pct(part, whole) {
  return whole ? Math.round((part / whole) * 1000) / 10 : 0;
}

/** 'YYYY-MM' keys. count months ending at (now + offset months), oldest first. */
export function lastMonths(count, offsetStart = null, now = new Date()) {
  const out = [];
  const base = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  for (let i = 0; i < count; i++) {
    const d = new Date(base);
    if (offsetStart === null) d.setUTCMonth(base.getUTCMonth() - (count - 1 - i)); // past months up to now
    else d.setUTCMonth(base.getUTCMonth() + offsetStart + i); // future months from now
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}