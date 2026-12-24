import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { color } from '../lib/colors';
import { Bar, Empty, Spinner, cx } from '../components/ui';
import { sar } from '../pages/GroupOverview';

/**
 * Sales management dashboard, laid out like the approved entity mockups (Dec 2026):
 * branded banner → 6 KPI cards → source / next-3-months / stage value → forecast / proposals / outcomes
 * → distribution / trend / funnel / Google reviews. H-Gourmet gets the catering layout (payments, event types).
 * Every number comes from /entities/:code/sales.
 */

const PERIODS = [3, 6, 9, 12];
const fmtN = (v) => Number(v || 0).toLocaleString('en-US');
const monLabel = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
const pctOf = (a, b) => (b ? Math.round((a / b) * 100) : 0);

// Look and wording per entity (full class strings so Tailwind keeps them).
const THEMES = {
  JS:  { banner: 'bg-[#0b2a66]', pill: 'bg-blue-600 text-white', pillOff: 'text-blue-100 hover:bg-white/10', icon: 'text-blue-600', iconBg: 'bg-blue-50', bar: 'fill-blue-500', barT: 'blue', line: 'stroke-emerald-600', dotL: 'fill-emerald-600', series: ['blue', 'sky', 'indigo', 'cyan', 'teal', 'emerald', 'slate', 'violet', 'pink', 'amber', 'lime'], sub: 'Office Leasing – Key Metrics & Performance' },
  SLO: { banner: 'bg-[#141414]', pill: 'bg-amber-500 text-black', pillOff: 'text-amber-100 hover:bg-white/10', icon: 'text-amber-600', iconBg: 'bg-amber-50', bar: 'fill-amber-400', barT: 'amber', line: 'stroke-slate-800', dotL: 'fill-slate-800', series: ['amber', 'orange', 'slate', 'teal', 'sky', 'rose', 'lime', 'indigo', 'pink', 'emerald', 'violet'], sub: 'Apartment Leasing – Key Metrics & Performance' },
  GRV: { banner: 'bg-[#111827]', pill: 'bg-blue-600 text-white', pillOff: 'text-slate-200 hover:bg-white/10', icon: 'text-blue-600', iconBg: 'bg-blue-50', bar: 'fill-blue-500', barT: 'blue', line: 'stroke-slate-800', dotL: 'fill-slate-800', series: ['blue', 'sky', 'indigo', 'cyan', 'teal', 'emerald', 'slate', 'violet', 'pink', 'amber', 'lime'], sub: 'Co-working Space – Key Metrics & Performance' },
  HMC: { banner: 'bg-[#0b2a66]', pill: 'bg-orange-500 text-white', pillOff: 'text-blue-100 hover:bg-white/10', icon: 'text-sky-600', iconBg: 'bg-sky-50', bar: 'fill-sky-500', barT: 'sky', line: 'stroke-orange-500', dotL: 'fill-orange-500', series: ['sky', 'blue', 'orange', 'teal', 'indigo', 'emerald', 'slate', 'violet', 'pink', 'amber', 'lime'], sub: 'Integrated Facility Management – Sales Performance' },
  MVP: { banner: 'bg-[#0f2f3a]', pill: 'bg-teal-500 text-white', pillOff: 'text-teal-100 hover:bg-white/10', icon: 'text-teal-600', iconBg: 'bg-teal-50', bar: 'fill-teal-500', barT: 'teal', line: 'stroke-slate-800', dotL: 'fill-slate-800', series: ['teal', 'cyan', 'sky', 'indigo', 'emerald', 'slate', 'amber', 'violet', 'pink', 'orange', 'lime'], sub: 'Hotel Groups & Events – Key Metrics & Performance' },
  HGR: { banner: 'bg-[#161616]', pill: 'bg-[#b08d57] text-black', pillOff: 'text-[#e7d6b7] hover:bg-white/10', icon: 'text-[#9a7442]', iconBg: 'bg-[#f6efe3]', bar: 'fill-[#cdb187]', barT: 'amber', line: 'stroke-black', dotL: 'fill-black', series: ['amber', 'slate', 'orange', 'teal', 'sky', 'rose', 'lime', 'indigo', 'pink', 'emerald', 'violet'], sub: 'Catering & Events – Key Metrics & Performance' },
};
const WORDS = {
  default: { pipeline: 'Contracts in Pipeline', signed: 'Contract Signed', next3: 'Pipeline Tenants & Revenue', unit: 'Tenants', svc: 'Service Type Distribution', svcUnit: 'Contracts', outcomes: 'Sales Outcomes', won: 'Contracts Signed', lost: 'Closed Opportunities' },
  HMC: { pipeline: 'Opportunities in Pipeline', signed: 'Contracts Won', next3: 'Pipeline Contracts & Revenue', unit: 'Contracts', svc: 'Service Type Distribution', svcUnit: 'Contracts', outcomes: 'Sales Outcomes', won: 'Contracts Won', lost: 'Closed Opportunities' },
  MVP: { pipeline: 'Bookings in Pipeline', signed: 'Definitive Bookings', next3: 'Bookings & Revenue', unit: 'Bookings', svc: 'Booking Type Distribution', svcUnit: 'Bookings', outcomes: 'Booking Outcomes', won: 'Definitive', lost: 'Cancelled' },
  HGR: { pipeline: 'Events in Pipeline', signed: 'Events Completed', next3: 'Events in Pipeline & Revenue', unit: 'Events', svc: 'Event Type Distribution', svcUnit: 'Events', outcomes: 'Event Outcomes', won: 'Events Completed', lost: 'Closed Opportunities' },
};

/* ---------- icons (inline SVG, currentColor) ---------- */
const P = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' };
const ICONS = {
  people: <g {...P}><circle cx="9" cy="8" r="3.2" /><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" /><circle cx="17" cy="9" r="2.4" /><path d="M16 14.2c2.8.3 5 2.6 5 5.8" /></g>,
  funnel: <path {...P} d="M3 4h18l-7 8.5V19l-4 2v-8.5L3 4z" />,
  doc: <g {...P}><path d="M6 2h9l4 4v16H6z" /><path d="M15 2v4h4M9 12h7M9 16h7" /></g>,
  x: <g {...P}><circle cx="12" cy="12" r="9" /><path d="M9 9l6 6M15 9l-6 6" /></g>,
  target: <g {...P}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1.5" /></g>,
  megaphone: <g {...P}><path d="M3 10v4h3l7 4V6L6 10H3z" /><path d="M17 8.5a5 5 0 0 1 0 7" /></g>,
  check: <g {...P}><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.7 2.7L16 10" /></g>,
  clock: <g {...P}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></g>,
  send: <path {...P} d="M21 3L10 14M21 3l-7 18-4-7-7-4 18-7z" />,
  building: <g {...P}><path d="M4 21V5l8-3v19M12 9h8v12M7 8h2M7 12h2M7 16h2M15 13h2M15 17h2" /></g>,
  calendar: <g {...P}><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></g>,
  cash: <g {...P}><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /></g>,
};
function Icon({ name, className }) {
  return <svg viewBox="0 0 24 24" className={cx('size-6 shrink-0', className)} aria-hidden="true">{ICONS[name]}</svg>;
}

/* ---------- building blocks ---------- */
function delta(cur, prev) {
  if (!prev) return null;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}
function Delta({ cur, prev, goodWhenUp = true }) {
  const d = delta(cur, prev);
  if (d === null) return <span className="text-[11px] text-pv-text4">No earlier data</span>;
  const good = goodWhenUp ? d >= 0 : d < 0;
  return <span className={cx('text-[11.5px] font-bold', good ? 'text-pv-green' : 'text-pv-red')}>{d >= 0 ? '↑' : '↓'} {Math.abs(d)}%</span>;
}

function Kpi({ t, icon, label, value, cur, prev, goodWhenUp, iconTone, sub }) {
  return (
    <div className="rounded-xl border border-pv-border bg-white p-3.5 shadow-pv-sm">
      <p className="text-[12.5px] font-bold text-pv-navy">{label}</p>
      <div className="mt-2 flex items-center gap-3">
        <Icon name={icon} className={cx('size-8', iconTone || t.icon)} />
        <div className="min-w-0">
          <p className="truncate text-2xl leading-none font-extrabold text-pv-text">{value}</p>
          <p className="mt-1 flex flex-wrap items-baseline gap-1">{sub ?? <><Delta cur={cur} prev={prev} goodWhenUp={goodWhenUp} /><span className="text-[11px] text-pv-text3">vs last period</span></>}</p>
        </div>
      </div>
    </div>
  );
}

function Panel({ title, sub, children, className }) {
  return (
    <section className={cx('rounded-xl border border-pv-border bg-white p-4 shadow-pv-sm', className)}>
      <h3 className="text-[13px] font-extrabold tracking-wide text-pv-navy uppercase">{title}{sub && <span className="ml-1 text-[11.5px] font-medium tracking-normal text-pv-text3 normal-case">{sub}</span>}</h3>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Tile({ icon, iconTone, title, value, note, tone = 'plain' }) {
  const bg = { plain: 'bg-pv-bg3', good: 'bg-[#f0fdf4]', bad: 'bg-[#fef2f2]' }[tone];
  return (
    <div className={cx('rounded-lg border border-pv-border px-3 py-3', bg)}>
      <p className="text-[11.5px] font-bold text-pv-text2">{title}</p>
      <div className="mt-1.5 flex items-center gap-2">
        {icon && <Icon name={icon} className={cx('size-7', iconTone)} />}
        <p className="text-xl font-extrabold text-pv-text">{value}</p>
      </div>
      {note && <div className="mt-1">{note}</div>}
    </div>
  );
}

function Donut({ items, total, centre, series, compact }) {
  const C = 2 * Math.PI * 40;
  const lens = items.map((it) => (total ? (it.count / total) * C : 0));
  const starts = lens.map((_, i) => lens.slice(0, i).reduce((x, y) => x + y, 0));
  return (
    <div className={cx('flex flex-col items-center gap-4', !compact && 'sm:flex-row')}>
      <svg viewBox="0 0 100 100" className={cx('shrink-0', compact ? 'size-32' : 'size-36')} role="img" aria-label={`${centre}: ${total}`}>
        <g transform="rotate(-90 50 50)">
          <circle cx="50" cy="50" r="40" fill="none" strokeWidth="16" className="stroke-pv-bg5" />
          {items.map((it, i) => (
            <circle key={it.label} cx="50" cy="50" r="40" fill="none" strokeWidth="16" strokeDasharray={`${lens[i]} ${C - lens[i]}`} strokeDashoffset={-starts[i]} className={color(series[i % series.length]).stroke} />
          ))}
        </g>
        <text x="50" y="50" textAnchor="middle" className="fill-pv-navy text-[19px] font-extrabold">{fmtN(total)}</text>
        <text x="50" y="62" textAnchor="middle" className="fill-pv-text3 text-[7.5px]">{centre}</text>
      </svg>
      <ul className="w-full space-y-1 text-xs">
        {items.map((it, i) => (
          <li key={it.label} className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2"><span className={cx('size-2.5 shrink-0 rounded-full', color(series[i % series.length]).dot)} /><span className="truncate text-pv-text2">{it.label}</span></span>
            <span className="font-bold text-pv-text">{pctOf(it.count, total)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function HBars({ rows, valueOf, labelOf, fmt, tone }) {
  const max = Math.max(1, ...rows.map(valueOf));
  return (
    <div className="space-y-1.5">
      {rows.map((r) => (
        <div key={labelOf(r)} className="grid grid-cols-[minmax(84px,120px)_1fr_auto] items-center gap-2.5 text-xs">
          <span className="truncate text-right text-pv-text2">{labelOf(r)}</span>
          <Bar pct={(valueOf(r) / max) * 100} className="h-3 rounded-sm" fillClass={color(tone).fill} />
          <span className="text-right font-bold text-pv-text">{fmt(valueOf(r), r)}</span>
        </div>
      ))}
    </div>
  );
}

/** Next 3 months: count as bars (left axis), value as a line (right axis), as in the mockups. */
function NextMonths({ data, t, unit }) {
  const W = 320, H = 170, padL = 26, padR = 34, padB = 28, padT = 18;
  const maxC = Math.max(1, ...data.map((d) => d.count));
  const maxV = Math.max(1, ...data.map((d) => d.value));
  const step = (W - padL - padR) / Math.max(1, data.length);
  const yc = (v) => H - padB - (v / maxC) * (H - padB - padT);
  const yv = (v) => H - padB - (v / maxV) * (H - padB - padT);
  const cxi = (i) => padL + step * i + step / 2;
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-48 w-full" role="img" aria-label={`${unit} and pipeline revenue for the next 3 months`}>
        <line x1={padL} y1={H - padB} x2={W - padR} y2={H - padB} className="stroke-pv-border" />
        <text x="4" y={padT} className="fill-pv-text4 text-[8px]">{fmtN(maxC)}</text>
        <text x={W - 4} y={padT} textAnchor="end" className="fill-pv-text4 text-[8px]">{sar(maxV)}</text>
        {data.map((d, i) => (
          <g key={d.month}>
            <rect x={padL + step * i + step * 0.22} y={yc(d.count)} width={step * 0.56} height={Math.max(0, H - padB - yc(d.count))} rx="2" className={t.bar} />
            <text x={cxi(i)} y={yc(d.count) - 5} textAnchor="middle" className="fill-pv-text text-[11px] font-extrabold">{d.count}</text>
            {d.value > 0 && <text x={cxi(i)} y={H - padB - 6} textAnchor="middle" className="fill-pv-text text-[7.5px] font-bold">{sar(d.value)}</text>}
            <text x={cxi(i)} y={H - 10} textAnchor="middle" className="fill-pv-text3 text-[9px]">{monLabel(d.month)}</text>
          </g>
        ))}
        <polyline points={data.map((d, i) => `${cxi(i)},${yv(d.value)}`).join(' ')} fill="none" strokeWidth="2" className={t.line} />
        {data.map((d, i) => <circle key={d.month} cx={cxi(i)} cy={yv(d.value)} r="3" className={t.dotL} />)}
      </svg>
      <div className="flex gap-4 text-[11px] text-pv-text3">
        <span className="flex items-center gap-1.5"><svg viewBox="0 0 10 10" className="size-2.5"><rect width="10" height="10" className={t.bar} /></svg>Pipeline {unit}</span>
        <span className="flex items-center gap-1.5"><svg viewBox="0 0 10 10" className="size-2.5"><circle cx="5" cy="5" r="4" className={t.dotL} /></svg>Pipeline Revenue (SAR)</span>
      </div>
    </div>
  );
}

/** Monthly leads (bars) with contracts signed (line), as in the mockups' trend panel. */
function Trend({ data, t, wonLabel }) {
  const W = 320, H = 160, pad = 22;
  const max = Math.max(1, ...data.map((d) => Math.max(d.leads, d.signed)));
  const step = (W - pad * 2) / Math.max(1, data.length);
  const y = (v) => H - pad - (v / max) * (H - pad * 2);
  const cxi = (i) => pad + step * i + step / 2;
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full" role="img" aria-label={`Leads and ${wonLabel.toLowerCase()} per month`}>
        {[0.25, 0.5, 0.75, 1].map((f) => <line key={f} x1={pad} x2={W - pad} y1={y(max * f)} y2={y(max * f)} className="stroke-pv-bg5" strokeWidth="0.6" />)}
        <line x1={pad} y1={H - pad} x2={W - pad} y2={H - pad} className="stroke-pv-border" />
        {data.map((d, i) => (
          <g key={d.month}>
            <rect x={pad + step * i + step * 0.25} y={y(d.leads)} width={step * 0.5} height={Math.max(0, H - pad - y(d.leads))} rx="2" className={t.bar} />
            <text x={cxi(i)} y={H - 6} textAnchor="middle" className="fill-pv-text3 text-[8.5px]">{monLabel(d.month)}</text>
          </g>
        ))}
        <polyline points={data.map((d, i) => `${cxi(i)},${y(d.signed)}`).join(' ')} fill="none" strokeWidth="2" className="stroke-emerald-600" />
        {data.map((d, i) => <circle key={d.month} cx={cxi(i)} cy={y(d.signed)} r="2.6" className="fill-emerald-600" />)}
      </svg>
      <div className="flex gap-4 text-[11px] text-pv-text3">
        <span className="flex items-center gap-1.5"><svg viewBox="0 0 10 10" className="size-2.5"><rect width="10" height="10" className={t.bar} /></svg>Leads</span>
        <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-emerald-600" />{wonLabel}</span>
      </div>
    </div>
  );
}

/** Tapered funnel (the mockups' shape) with count and share of the first stage. */
function Funnel({ steps }) {
  const top = steps[0]?.count || 0;
  const n = Math.max(1, steps.length);
  const rowH = 18, W = 150;
  const widthAt = (i) => W - (i / n) * (W - 34);
  return (
    <div className="flex items-start gap-3">
      <svg viewBox={`0 0 ${W} ${rowH * n}`} className="w-[38%] shrink-0" role="img" aria-label="Conversion funnel">
        {steps.map((s, i) => {
          const a = widthAt(i), b = widthAt(i + 1);
          return <path key={s.name} d={`M${(W - a) / 2} ${i * rowH + 1}H${(W + a) / 2}L${(W + b) / 2} ${(i + 1) * rowH - 1}H${(W - b) / 2}Z`} className={i % 2 ? 'fill-blue-400' : 'fill-blue-500'} />;
        })}
      </svg>
      <ul className="min-w-0 flex-1 space-y-[3px] text-[11px]">
        {steps.map((s) => (
          <li key={s.name} className="grid h-[15px] grid-cols-[1fr_auto_auto] items-center gap-2">
            <span className="truncate text-pv-text2">{s.name}</span>
            <span className="font-bold text-pv-text">{fmtN(s.count)}</span>
            <span className="w-10 text-right text-pv-text3">({pctOf(s.count, top)}%)</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Reviews({ reviews }) {
  if (!reviews) {
    return (
      <div className="text-center">
        <p className="text-3xl font-extrabold text-pv-text4">— / 5</p>
        <p className="mt-2 text-[11.5px] text-pv-text3">Appears once the Google Business Profile is connected.</p>
      </div>
    );
  }
  const full = Math.round(reviews.rating || 0);
  return (
    <div>
      <div className="flex items-center gap-3">
        <svg viewBox="0 0 24 24" className="size-10" aria-hidden="true"><path d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4a4.6 4.6 0 0 1-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3z" className="fill-blue-500" /><path d="M12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1a6 6 0 0 1-5.6-4.1H3.1v2.6A10 10 0 0 0 12 22z" className="fill-green-600" /><path d="M6.4 14a6 6 0 0 1 0-3.9V7.5H3.1a10 10 0 0 0 0 9z" className="fill-yellow-500" /><path d="M12 6c1.5 0 2.8.5 3.9 1.5l2.9-2.9A10 10 0 0 0 3.1 7.5l3.3 2.6A6 6 0 0 1 12 6z" className="fill-red-500" /></svg>
        <div>
          <p className="text-3xl leading-none font-extrabold text-pv-text">{reviews.rating?.toFixed(1) ?? '—'}<span className="text-lg text-pv-text3"> / 5</span></p>
          <p className="mt-1 text-[11.5px] text-pv-text3">Based on {fmtN(reviews.count)} reviews</p>
        </div>
      </div>
      <p className="mt-3 text-lg tracking-widest text-amber-500" aria-label={`${full} of 5 stars`}>{'★'.repeat(full)}<span className="text-pv-bg5">{'★'.repeat(5 - full)}</span></p>
    </div>
  );
}

/* ---------- the dashboard ---------- */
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

  const t = THEMES[entity.code] || THEMES.JS;
  const w = { ...WORDS.default, ...(WORDS[entity.code] || {}) };
  const isHgr = entity.code === 'HGR';

  const banner = (
    <div className={cx('mb-4 flex flex-col gap-4 rounded-xl px-5 py-4 text-white shadow-pv-md sm:flex-row sm:items-center sm:justify-between', t.banner)}>
      <div className="flex items-center gap-4">
        <div className="grid size-14 shrink-0 place-items-center rounded-lg border border-white/30 text-lg font-extrabold tracking-wider">{entity.code}</div>
        <div>
          <h2 className="text-2xl leading-tight font-extrabold tracking-wide uppercase">{entity.name}</h2>
          <p className="text-[15px] font-bold tracking-wide uppercase">CRM Management Dashboard</p>
          <p className="text-[13px] text-white/75">{t.sub}</p>
        </div>
      </div>
      <div className="flex items-center gap-1 rounded-lg bg-white/10 p-1" role="tablist" aria-label="Period">
        {PERIODS.map((p) => (
          <button key={p} type="button" role="tab" aria-selected={months === p} onClick={() => setMonths(p)}
            className={cx('rounded-md px-3.5 py-1.5 text-xs font-bold transition', months === p ? t.pill : t.pillOff)}>{p}M</button>
        ))}
      </div>
    </div>
  );

  if (error) return <div>{banner}<Empty title="Could not load the sales dashboard">{error}</Empty></div>;
  if (!d) return <div>{banner}<div className="grid place-items-center py-20"><Spinner /></div></div>;

  const k = d.kpis;
  const openStages = d.stages.filter((s) => !s.isWon && !s.isLost);
  const sourceTotal = d.sources.reduce((a, s) => a + s.count, 0);
  const svcTotal = d.serviceTypes.reduce((a, s) => a + s.count, 0);

  return (
    <div>
      {banner}
      <p className="mb-3 text-[12px] text-pv-text3">Last {months} months · compared with the {months} months before</p>

      {/* KPI row */}
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi t={t} icon="people" label="Total Leads" value={fmtN(k.leads.cur)} cur={k.leads.cur} prev={k.leads.prev} />
        <Kpi t={t} icon="funnel" label={w.pipeline} value={fmtN(k.pipeline.cur)} cur={k.pipeline.cur} prev={k.pipeline.prev} />
        <Kpi t={t} icon={isHgr ? 'calendar' : 'doc'} label={w.signed} value={fmtN(k.signed.cur)} cur={k.signed.cur} prev={k.signed.prev} />
        <Kpi t={t} icon="x" iconTone="text-pv-red" label={isHgr ? 'Closed Opportunities' : 'Opportunity Closed'} value={fmtN(k.closed.cur)} cur={k.closed.cur} prev={k.closed.prev} goodWhenUp={false} />
        <Kpi t={t} icon="target" label="Conversion Rate" value={`${k.conversion.cur}%`} cur={k.conversion.cur} prev={k.conversion.prev} />
        {k.adSpend
          ? <Kpi t={t} icon="megaphone" label="Total Ad Spend" value={sar(k.adSpend.cur)} cur={k.adSpend.cur} prev={k.adSpend.prev} goodWhenUp={false} />
          : <Kpi t={t} icon="megaphone" label="Total Ad Spend" value="—" sub={<span className="text-[11px] text-pv-text4">Not connected yet</span>} />}
      </div>

      {/* Row 2: source · next 3 months · stage value */}
      <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel title="Leads by Source">
          {sourceTotal ? <Donut items={d.sources} total={sourceTotal} centre="Total Leads" series={t.series} /> : <p className="text-xs text-pv-text4">No leads in this period.</p>}
        </Panel>
        <Panel title={w.next3} sub="(Next 3 Months)">
          <NextMonths data={d.next3} t={t} unit={w.unit} />
          {(d.forecastOverdue > 0 || d.forecastNoDate > 0) && (
            <p className="mt-2 text-[11px] text-pv-orange">
              {d.forecastOverdue > 0 && `${d.forecastOverdue} open leads are past their expected close date. `}
              {d.forecastNoDate > 0 && `${d.forecastNoDate} have no expected close date.`}
            </p>
          )}
        </Panel>
        <Panel title="Pipeline Value by Stage">
          <HBars rows={openStages} labelOf={(s) => s.name} valueOf={(s) => s.value} fmt={(v) => sar(v)} tone={t.barT} />
          <div className="mt-3 flex items-center justify-between border-t border-pv-border pt-2">
            <span className="text-sm font-extrabold text-pv-navy">Total Pipeline</span>
            <span className="text-lg font-extrabold text-pv-navy">{sar(k.pipeline.value)}</span>
          </div>
        </Panel>
      </div>

      {/* Row 3: forecast · proposals or payments · outcomes */}
      <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel title="Pipeline Forecast">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {d.forecast.map((f) => (
              <div key={f.months} className="rounded-lg border border-pv-border bg-pv-bg3 px-2.5 py-2.5 text-center">
                <p className="text-[11px] font-bold text-pv-text2">{f.months} Months</p>
                <div className="mt-1 flex items-center justify-center gap-1.5"><Icon name="building" className={cx('size-4', t.icon)} /><span className="text-lg font-extrabold text-pv-text">{fmtN(f.count)}</span></div>
                <p className="text-[10.5px] text-pv-text3">{w.unit}</p>
                <p className="mt-1 text-[11.5px] font-extrabold text-pv-text">{sar(f.value)}</p>
              </div>
            ))}
          </div>
        </Panel>
        {isHgr && d.payments ? (
          <Panel title="Payment Status">
            <div className="grid grid-cols-2 gap-3">
              <Tile icon="check" iconTone="text-pv-green" title="Payments Received" value={sar(d.payments.received)} tone="good"
                note={<span className="text-[11px] font-bold text-pv-green">{pctOf(d.payments.received, d.payments.received + d.payments.pending)}% of invoiced</span>} />
              <Tile icon="clock" iconTone="text-pv-red" title="Payment Pending" value={sar(d.payments.pending)} tone="bad"
                note={<span className="text-[11px] font-bold text-pv-red">{pctOf(d.payments.pending, d.payments.received + d.payments.pending)}% of invoiced</span>} />
            </div>
          </Panel>
        ) : (
          <Panel title="Proposals & Contracts">
            <div className="grid grid-cols-2 gap-3">
              <Tile icon="send" iconTone={t.icon} title={isHgr ? 'Quotations Sent' : 'Proposals Sent'} value={fmtN(d.proposals)} />
              <Tile icon="clock" iconTone={t.icon} title={isHgr ? 'Payment Pending' : 'Contract Signing Pending'} value={fmtN(d.signingPending)} />
            </div>
          </Panel>
        )}
        <Panel title={w.outcomes} sub={`(Last ${months} Months)`}>
          <div className="grid grid-cols-2 gap-3">
            <Tile icon="check" iconTone="text-pv-green" title={w.won} value={fmtN(k.signed.cur)} tone="good" note={<Delta cur={k.signed.cur} prev={k.signed.prev} />} />
            <Tile icon="x" iconTone="text-pv-red" title={w.lost} value={fmtN(k.closed.cur)} tone="bad" note={<Delta cur={k.closed.cur} prev={k.closed.prev} goodWhenUp={false} />} />
          </div>
        </Panel>
      </div>

      {/* H-Gourmet: event / menu / client distributions; others: one distribution in the last row */}
      {isHgr && (
        <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Panel title={w.svc} sub="(Events in Pipeline)">
            {svcTotal ? <Donut items={d.serviceTypes} total={svcTotal} centre={w.svcUnit} series={t.series} /> : <p className="text-xs text-pv-text4">No open events.</p>}
          </Panel>
          {d.attrDist.filter((a) => ['menu_type', 'client_type'].includes(a.key)).map((a) => {
            const tot = a.items.reduce((x, i) => x + i.count, 0);
            return (
              <Panel key={a.key} title={`${a.label} Distribution`} sub="(Events in Pipeline)">
                {tot ? <Donut items={a.items} total={tot} centre="Events" series={t.series} /> : <p className="text-xs text-pv-text4">No data yet.</p>}
              </Panel>
            );
          })}
        </div>
      )}

      {/* Last row: distribution · trend · funnel · reviews (H-Gourmet: trend · funnel · upcoming + completed) */}
      <div className={cx('mb-4 grid grid-cols-1 gap-4 md:grid-cols-2', isHgr ? 'xl:grid-cols-3' : 'xl:grid-cols-4')}>
        {!isHgr && (
          <Panel title={w.svc} sub={`(${w.svcUnit} in Pipeline)`}>
            {svcTotal ? <Donut compact items={d.serviceTypes} total={svcTotal} centre={w.svcUnit} series={t.series} /> : <p className="text-xs text-pv-text4">No open leads.</p>}
          </Panel>
        )}
        <Panel title={isHgr ? 'Events Trend' : 'Leads & Contracts Trend'}>
          <Trend data={d.trend} t={t} wonLabel={w.won} />
        </Panel>
        <Panel title="Conversion Funnel">
          <Funnel steps={d.funnel} />
        </Panel>
        {isHgr ? (
          <div className="grid gap-4">
            <Panel title="Upcoming Events">
              <div className="flex items-center gap-3"><Icon name="calendar" className={cx('size-9', t.icon)} /><div><p className="text-2xl font-extrabold text-pv-text">{fmtN(d.upcoming?.count)}</p><p className="text-[11.5px] text-pv-text3">Events (next 30 days)</p></div></div>
            </Panel>
            <Panel title="Completed Events" sub="(This Month)">
              <div className="flex items-center gap-3"><Icon name="check" className="size-9 text-pv-green" /><div><p className="text-2xl font-extrabold text-pv-text">{fmtN(d.wonThisMonth)}</p><p className="text-[11.5px] text-pv-text3">Events completed</p></div></div>
            </Panel>
          </div>
        ) : (
          <Panel title="Google Reviews">
            <Reviews reviews={d.reviews} />
          </Panel>
        )}
      </div>

      {/* Extra pick-list distributions for other entities (Movenpick market segment etc.) and ad spend by channel */}
      {!isHgr && (d.attrDist.length > 0 || d.adSpendByChannel.length > 0) && (
        <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
          {d.attrDist.map((a) => {
            const tot = a.items.reduce((x, i) => x + i.count, 0);
            return (
              <Panel key={a.key} title={`${a.label} Distribution`} sub="(Open)">
                {tot ? <Donut items={a.items} total={tot} centre="Open Leads" series={t.series} /> : <p className="text-xs text-pv-text4">No data yet.</p>}
              </Panel>
            );
          })}
          {d.adSpendByChannel.length > 0 && (
            <Panel title="Ad Spend by Channel" sub={`(Last ${months} Months)`}>
              <HBars rows={d.adSpendByChannel} labelOf={(r) => r.label} valueOf={(r) => r.amount} fmt={(v) => sar(v)} tone="rose" />
            </Panel>
          )}
        </div>
      )}
      {isHgr && d.adSpendByChannel.length > 0 && (
        <Panel title="Ad Spend by Channel" sub={`(Last ${months} Months)`} className="mb-4 lg:max-w-md">
          <HBars rows={d.adSpendByChannel} labelOf={(r) => r.label} valueOf={(r) => r.amount} fmt={(v) => sar(v)} tone="amber" />
        </Panel>
      )}
    </div>
  );
}
