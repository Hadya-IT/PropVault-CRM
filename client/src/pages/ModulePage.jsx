import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../store/auth';
import { MODULE_DEFS } from '../modules/defs';
import RecordsView from '../modules/RecordsView';
import PipelineView from '../modules/PipelineView';
import EntityOverview from '../modules/EntityOverview';
import ReportsView from '../modules/ReportsView';
import SalesDashboard from '../modules/SalesDashboard';
import { Empty, PageHeader, SegTabs, Spinner } from '../components/ui';

function useEntityMeta(code) {
  const [meta, setMeta] = useState(null);
  useEffect(() => {
    let alive = true;
    setMeta(null);
    api.get(`/entities/${code}/meta`).then((m) => alive && setMeta(m)).catch(() => alive && setMeta({ stages: [], users: [], fields: {} }));
    return () => { alive = false; };
  }, [code]);
  return meta;
}

/** Overview = sales management dashboard (approved mockups) + the existing property/space overview. */
function OverviewPage({ entity, mod }) {
  const hasLeads = entity.modules.some((m) => m.module === 'leads');
  // Property tab only where the entity has units (not catering); hotels show their own label, e.g. "Rooms & Venues"
  const unitsMod = entity.modules.find((m) => m.module === 'units');
  const showTabs = hasLeads && !!unitsMod;
  const [tab, setTab] = useState(hasLeads ? 'sales' : 'property');
  return (
    <div>
      {/* The sales dashboard carries its own branded banner (mockup), so the page title shows only on the other tab */}
      {tab !== 'sales' && <PageHeader title={mod.label} subtitle={entity.industry} />}
      {showTabs && (
        <div className="sm:max-w-md">
          <SegTabs value={tab} onChange={setTab} items={[{ value: 'sales', label: 'Sales Dashboard' }, { value: 'property', label: /^units$/i.test(unitsMod.label) ? 'Property & Units' : unitsMod.label }]} />
        </div>
      )}
      {tab === 'sales' ? <SalesDashboard entity={entity} /> : <EntityOverview entity={entity} mod={mod} embedded />}
    </div>
  );
}

export default function ModulePage() {
  const { entityCode, slug } = useParams();
  const entities = useAuth((s) => s.entities);
  const entity = entities.find((e) => e.code === entityCode);
  const mod = entity?.modules.find((m) => m.slug === slug);
  const meta = useEntityMeta(entityCode);

  if (!entity || !mod) return <Empty title="Not available">This module is not assigned to you.</Empty>;
  if (!meta) return <div className="grid place-items-center py-16"><Spinner /></div>;

  if (mod.module === 'overview') return <OverviewPage key={entityCode} entity={entity} mod={mod} />;
  if (mod.module === 'pipeline') return <PipelineView entity={entity} mod={mod} meta={meta} />;
  if (mod.module === 'reports') return <ReportsView key={`${entityCode}/${slug}`} entity={entity} mod={mod} meta={meta} />;
  if (MODULE_DEFS[mod.module]) return <RecordsView key={`${entityCode}/${slug}`} entity={entity} mod={mod} def={MODULE_DEFS[mod.module]} meta={meta} />;

  // reports: week 4; segments/jobs/catalog: phase 2
  return (
    <div>
      <PageHeader title={mod.label} subtitle={entity.name} />
      <Empty title="Coming in a later build">The {mod.label} screen is scheduled after the core modules.</Empty>
    </div>
  );
}