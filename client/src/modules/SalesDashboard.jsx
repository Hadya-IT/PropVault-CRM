import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { color } from '../lib/colors';
import { Bar, Card, Empty, SegTabs, Spinner, cx } from '../components/ui';
import { sar } from '../pages/GroupOverview';

/**
 * Sales management dashboard (approved mockups, Dec 2026).
 * Every number comes from /entities/:code/sales, which reads leads, stages and stage history.
 */

const SERIES = ['sky', 'indigo', 'emerald', 'amber', 'violet', 'rose', 'teal', 'orange', 'pink', 'lime', 'slate'];
const PERIODS = [3, 6, 9, 12];
// Mockup wording per entity; anything not listed keeps the leasing wording.
const LABELS = {
  HGR: { signed: 'Events Completed', svc: 'Event Type Distribution' },
  MVP: { signed: 'Definitive Bookings', svc: 'Booking Type Distribution' },
  HMC: { signed: 'Contracts Won' },
};
const fmtN = (v) => Number(v || 0).toLocaleString('en-US');
const monLabel = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });

function delta(cur, prev) {
  if (!prev) return null;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}

function DeltaKpi({ label, value, cur, prev, goodWhenUp = true, sub }) {
  const d = delta(cur, prev);
  const up = d !== null && d >= 0;
  const good = d === null ? null : up === goodWhenUp;
  return (
    <Card className="p-4">
      <p className="text-[10.5px] font-bold tracking-[.1em] text-pv-text3 uppercase">{label}</p>
      <p className="mt-1.5 font-serif text-[24px] leading-tight font-extrabold text-pv-navy lining-nums">{value}</p>
      <p className="mt-1 text-[11px] font-semibold">
        {d === null
          ? <span className="text-pv-text4">{sub || 'No earlier data'}</span>
          : <span className={good ? 'text-pv-green' : 'text-pv-red'}>{up ? '↑' : '↓'} {Math.abs(d)}% <span className="font-medium text-pv-text4">vs last period</span></span>}
      </p>
    </Card>
  );
}

function Panel({ title, sub, children, className }) {
  return (
    <Card className={cx('p-5', className)}>
      <p className="text-[13px] font-extrabold tracking-[.02em] text-pv-navy uppercase">{title}</p>
      {sub && <p className="text-[11px] text-pv-text3">{sub}</p>}
      <div className="mt-3">{children}</div>
    </Card>
  );
}

/** Donut drawn with SVG attributes only (no inline styles). */
function Donut({ items, total, centre }) {
  const C = 2 * Math.PI * 40;
  const lens = items.map((it) => (total ? (it.count / total) * C : 0));
  const starts = lens.map((_, i) => lens.slice(0, i).reduce((x, y) => x + y, 0));
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row">
      <svg viewBox="0 0 100 100" className="size-36 shrink-0" role="img" aria-label={`${centre}: ${total}`}>
        <g transform="rotate(-90 50 50)">
        <circle cx="50" cy="50" r="40" fill="none" strokeWidth="14" className="stroke-pv-bg5" />
        {items.map((it, i) => (
          <circle key={it.label} cx="50" cy="50" r="40" fill="none" strokeWidth="14" strokeDasharray={`${lens[i]} ${C - lens[i]}`} strokeDashoffset={-starts[i]} className={color(SERIES[i % SERIES.length]).stroke} />
        ))}
        </g>
        <g>
          <text x="50" y="49" textAnchor="middle" className="fill-pv-navy text-[18px] font-extrabold">{fmtN(total)}</text>
          <text x="50" y="62" textAnchor="middle" className="fill-pv-text3 text-[7px]">{centre}</text>
        </g>
      </svg>
      <ul className="w-full space-y-1 text-xs">
        {items.map((it, i) => (
          <li key={it.label} className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2"><span className={cx('size-2.5 shrink-0 rounded-full', color(SERIES[i % SERIES.length]).dot)} /><span className="truncate text-pv-text2">{it.label}</span></span>
            <span className="font-bold text-pv-text">{total ? Math.round((it.count / total) * 100) : 0}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function HBars({ rows, valueOf, labelOf, fmt, tone = 'sky' }) {
  const max = Math.max(1, ...rows.map(valueOf));
  return (
    <div className="space-y-2">
      {rows.map((r) => (
        <div key={labelOf(r)} className="grid grid-cols-[minmax(80px,130px)_1fr_auto] items-center gap-2.5 text-xs">
          <span className="truncate text-pv-text2">{labelOf(r)}</span>
          <Bar pct={(valueOf(r) / max) * 100} className="h-2" fillClass={color(tone).fill} />
          <span className="text-right font-bold text-pv-text">{fmt(valueOf(r), r)}</span>
        </div>
      ))}
    </div>
  );
}

/** Monthly leads (bars) and contracts signed (line), SVG attributes only. */
function Trend({ data }) {
  const W = 320, H = 140, pad = 18;
  const max = Math.max(1, ...data.map((d) => Math.max(d.leads, d.signed)));
  const step = (W - pad * 2) / Math.max(1, data.length);
  const y = (v) => H - pad - (v / max) * (H - pad * 2);
  const pts = data.map((d, i) => `${pad + step * i + step / 2},${y(d.signed)}`).join(' ');
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full" role="img" aria-label="Leads and contracts signed per month">
        <line x1={pad} y1={H - pad} x2={W - pad} y2={H - pad} className="stroke-pv-border" strokeWidth="1" />
        {data.map((d, i) => (
          <g key={d.month}>
            <rect x={pad + step * i + step * 0.2} y={y(d.leads)} width={step * 0.6} height={Math.max(0, H - pad - y(d.leads))} rx="2" className="fill-sky-300" />
            <text x={pad + step * i + step / 2} y={H - 4} textAnchor="middle" className="fill-pv-text3 text-[8px]">{monLabel(d.month)}</text>
            {d.leads > 0 && <text x={pad + step * i + step / 2} y={y(d.leads) - 3} textAnchor="middle" className="fill-pv-text2 text-[7px] font-bold">{d.leads}</text>}
          </g>
        ))}
        <polyline points={pts} fill="none" strokeWidth="2" className="stroke-emerald-500" />
        {data.map((d, i) => <circle key={d.month} cx={pad + step * i + step / 2} cy={y(d.signed)} r="2.5" className="fill-emerald-500" />)}
      </svg>
      <div className="mt-1 flex gap-4 text-[11px] text-pv-text3">
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-sky-300" />Leads</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-emerald-500" />Contracts signed</span>
      </div>
    </div>
  );
}

/** Expected closing per month: lead count as bars, pipeline value as a line (approved mockup). */
function ExpectedChart({ data }) {
  const W = 320, H = 150, pad = 20;
  const maxC = Math.max(1, ...data.map((d) => d.count));
  const maxV = Math.max(1, ...data.map((d) => d.value));
  const step = (W - pad * 2) / Math.max(1, data.length);
  const yc = (v) => H - pad - (v / maxC) * (H - pad * 2.4);
  const yv = (v) => H - pad - (v / maxV) * (H - pad * 2.4);
  const cx0 = (i) => pad + step * i + step / 2;
  const pts = data.map((d, i) => `${cx0(i)},${yv(d.value)}`).join(' ');
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full" role="img" aria-label="Expected closing: leads and value per month">
        <line x1={pad} y1={H - pad} x2={W - pad} y2={H - pad} className="stroke-pv-border" strokeWidth="1" />
        {data.map((d, i) => (
          <g key={d.month}>
            <rect x={pad + step * i + step * 0.25} y={yc(d.count)} width={step * 0.5} height={Math.max(0, H - pad - yc(d.count))} rx="2" className="fill-amber-300" />
            <text x={cx0(i)} y={H - 5} textAnchor="middle" className="fill-pv-text3 text-[9px]">{monLabel(d.month)}</text>
            <text x={cx0(i)} y={Math.min(yc(d.count), yv(d.value)) - 6} textAnchor="middle" className="fill-pv-text2 text-[8px] font-bold">{d.count} · {sar(d.value)}</text>
          </g>
        ))}
        <polyline points={pts} fill="none" strokeWidth="2" className="stroke-pv-navy" />
        {data.map((d, i) => <circle key={d.month} cx={cx0(i)} cy={yv(d.value)} r="2.5" className="fill-pv-navy" />)}
      </svg>
      <div className="mt-1 flex gap-4 text-[11px] text-pv-text3">
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-amber-300" />Leads</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-pv-navy" />Value (SAR)</span>
      </div>
    </div>
  );
}

export default function SalesDashboard({ entity }) {
  const [months, setMonths] = useState(3);
  const [d, setD] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    setD(null); setError(null);
    api.get(`/entities/${entity.code}/sales?months=${months}`).then((r) => alive && setD(r)).catch((e) => alive && setError(e.message));
    return () => { alive = false; };
  }, [entity.code, months]);

  const periodTabs = (
    <div className="sm:w-[440px]">
      <SegTabs value={String(months)} onChange={(v) => setMonths(Number(v))} items={PERIODS.map((p) => ({ value: String(p), label: `${p}M` }))} />
    </div>
  );

  if (error) return <Empty title="Could not load the sales dashboard">{error}</Empty>;
  if (!d) return <div>{periodTabs}<div className="grid place-items-center py-20"><Spinner /></div></div>;

  const k = d.kpis;
  const L = LABELS[entity.code] || {};
  const openStages = d.stages.filter((s) => !s.isWon && !s.isLost);
  const sourceTotal = d.sources.reduce((a, s) => a + s.count, 0);
  const svcTotal = d.serviceTypes.reduce((a, s) => a + s.count, 0);
  const funnelTop = d.funnel[0]?.count || 0;

  return (
    <div>
      <div className="mb-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-[13px] text-pv-text3">Last {months} months · compared with the {months} months before</p>
        {periodTabs}
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <DeltaKpi label="Total Leads" value={fmtN(k.leads.cur)} cur={k.leads.cur} prev={k.leads.prev} />
        <DeltaKpi label="In Pipeline" value={fmtN(k.pipeline.cur)} cur={k.pipeline.cur} prev={k.pipeline.prev} sub={sar(k.pipeline.value)} />
        <DeltaKpi label={L.signed || 'Contracts Signed'} value={fmtN(k.signed.cur)} cur={k.signed.cur} prev={k.signed.prev} sub={sar(k.signed.value)} />
        <DeltaKpi label="Opportunities Closed" value={fmtN(k.closed.cur)} cur={k.closed.cur} prev={k.closed.prev} goodWhenUp={false} />
        <DeltaKpi label="Conversion Rate" value={`${k.conversion.cur}%`} cur={k.conversion.cur} prev={k.conversion.prev} />
        {k.adSpend
          ? <DeltaKpi label="Total Ad Spend" value={sar(k.adSpend.cur)} cur={k.adSpend.cur} prev={k.adSpend.prev} goodWhenUp={false} />
          : <DeltaKpi label="Total Ad Spend" value="—" cur={0} prev={0} sub="Not connected yet" />}
      </div>

      <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel title="Leads by Source" sub={`${fmtN(sourceTotal)} leads in the period`}>
          {sourceTotal ? <Donut items={d.sources} total={sourceTotal} centre="Total Leads" /> : <p className="text-xs text-pv-text4">No leads in this period.</p>}
        </Panel>
        <Panel title="Pipeline Value by Stage" sub={`Open pipeline ${sar(k.pipeline.value)}`}>
          <HBars rows={openStages} labelOf={(s) => s.name} valueOf={(s) => s.value} fmt={(v) => sar(v)} />
        </Panel>
        <Panel title="Expected Closing (Next 3 Months)" sub="Open leads by expected close date">
          <ExpectedChart data={d.next3} />
          {d.forecastOverdue > 0 && <p className="mt-3 text-[11px] text-pv-orange">{d.forecastOverdue} open leads are past their expected close date (not in the forecast).</p>}
          {d.forecastNoDate > 0 && <p className="mt-1 text-[11px] text-pv-orange">{d.forecastNoDate} open leads have no expected close date.</p>}
        </Panel>
      </div>

      <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel title="Pipeline Forecast" sub="Open leads expected to close within">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
            {d.forecast.map((f) => (
              <div key={f.months} className="rounded-lg bg-pv-bg px-3 py-2.5">
                <p className="text-[10.5px] font-bold text-pv-text3">{f.months} Months</p>
                <p className="text-lg font-extrabold text-pv-navy">{fmtN(f.count)}</p>
                <p className="text-[11px] font-bold text-pv-gold">{sar(f.value)}</p>
              </div>
            ))}
          </div>
        </Panel>
        <Panel title="Proposals & Contracts">
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg bg-pv-sky px-3 py-3"><p className="text-[11px] font-bold text-pv-accent">Proposals / Quotations</p><p className="text-2xl font-extrabold text-pv-navy">{fmtN(d.proposals)}</p></div>
            <div className="rounded-lg bg-[#fffbeb] px-3 py-3"><p className="text-[11px] font-bold text-pv-gold">Signing Pending</p><p className="text-2xl font-extrabold text-pv-navy">{fmtN(d.signingPending)}</p></div>
          </div>
          {d.upcoming && (
            <div className="mt-3 rounded-lg bg-[#f0fdf4] px-3 py-3"><p className="text-[11px] font-bold text-pv-green">Upcoming (next 30 days, by {d.upcoming.label.toLowerCase()})</p><p className="text-2xl font-extrabold text-pv-navy">{fmtN(d.upcoming.count)}</p></div>
          )}
        </Panel>
        <Panel title="Lead Grade (Open)">
          <HBars rows={['A', 'B', 'C', '-'].map((g) => d.grades.find((x) => x.label === g) || { label: g, count: 0 })}
            labelOf={(r) => ({ A: 'A · SQL', B: 'B · MQL', C: 'C · Not qualified', '-': 'Not graded' })[r.label]} valueOf={(r) => r.count} fmt={(v) => fmtN(v)} tone="emerald" />
        </Panel>
      </div>

      <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel title="Leads & Contracts Trend">
          <Trend data={d.trend} />
        </Panel>
        <Panel title="Conversion Funnel" sub="Leads created in the period and the furthest stage they reached">
          <div className="space-y-1.5">
            {d.funnel.map((f) => (
              <div key={f.name} className="grid grid-cols-[minmax(90px,130px)_1fr_76px] items-center gap-2 text-xs">
                <span className="truncate text-pv-text2">{f.name}</span>
                <Bar pct={funnelTop ? (f.count / funnelTop) * 100 : 0} className="h-2.5" fillClass={color('blue').fill} />
                <span className="text-right font-bold text-pv-text">{fmtN(f.count)} <span className="font-medium text-pv-text4">({funnelTop ? Math.round((f.count / funnelTop) * 100) : 0}%)</span></span>
              </div>
            ))}
          </div>
        </Panel>
        <Panel title={L.svc || 'Service Type Distribution'} sub="Open leads">
          {svcTotal ? <Donut items={d.serviceTypes} total={svcTotal} centre="Open Leads" /> : <p className="text-xs text-pv-text4">No open leads.</p>}
        </Panel>
      </div>

      {(d.attrDist.length > 0 || d.adSpendByChannel.length > 0) && (
        <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
          {d.attrDist.map((a) => {
            const t = a.items.reduce((x, i) => x + i.count, 0);
            return (
              <Panel key={a.key} title={`${a.label} Distribution`} sub="Open leads">
                {t ? <Donut items={a.items} total={t} centre="Open Leads" /> : <p className="text-xs text-pv-text4">No data yet.</p>}
              </Panel>
            );
          })}
          {d.adSpendByChannel.length > 0 && (
            <Panel title="Ad Spend by Channel" sub={`Last ${months} months`}>
              <HBars rows={d.adSpendByChannel} labelOf={(r) => r.label} valueOf={(r) => r.amount} fmt={(v) => sar(v)} tone="rose" />
            </Panel>
          )}
        </div>
      )}

      {(d.payments || d.reviews) && (
        <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
          {d.payments && (
            <Panel title="Payment Status" sub={`${fmtN(d.payments.leads)} bookings with a payment status`}>
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg bg-[#f0fdf4] px-3 py-3"><p className="text-[11px] font-bold text-pv-green">Received</p><p className="text-xl font-extrabold text-pv-navy">{sar(d.payments.received)}</p></div>
                <div className="rounded-lg bg-[#fffbeb] px-3 py-3"><p className="text-[11px] font-bold text-pv-gold">Pending</p><p className="text-xl font-extrabold text-pv-navy">{sar(d.payments.pending)}</p></div>
              </div>
              <div className="mt-3">
                <HBars rows={d.payments.byStatus} labelOf={(r) => r.label} valueOf={(r) => r.count} fmt={(v, r) => `${fmtN(v)} · ${sar(r.value)}`} tone="emerald" />
              </div>
            </Panel>
          )}
          {d.reviews && (
            <Panel title="Google Reviews" sub={d.reviews.fetchedAt ? `Updated ${new Date(d.reviews.fetchedAt).toLocaleDateString('en-GB')}` : undefined}>
              <p className="text-4xl font-extrabold text-pv-navy">{d.reviews.rating?.toFixed(1) ?? '—'}<span className="ml-1 text-base text-pv-gold">★</span></p>
              <p className="mt-1 text-xs text-pv-text3">{fmtN(d.reviews.count)} reviews on Google</p>
            </Panel>
          )}
        </div>
      )}
      {!d.reviews && <p className="text-[11px] text-pv-text4">Google Reviews appear here once the Google Business Profile is connected.</p>}
    </div>
  );
}
