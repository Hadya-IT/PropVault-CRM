import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useUI } from '../store/ui';
import { Button, Field, Input, Modal, Select, Textarea } from '../components/ui';

/**
 * Contract outcome dialogs (approved workflow step 4).
 * Won  -> contract record (deal) with unit, dates and value; unit marked Leased.
 * Lost -> reason is required; optional follow-up task.
 */
export default function LeadOutcome({ entity, base, lead, kind, meta, onClose, onDone }) {
  const notify = useUI((s) => s.notify);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState(null);
  const [units, setUnits] = useState([]);
  const [f, setF] = useState(() => ({
    amount: lead?.value_amount ?? '', unit_id: lead?.unit_id ?? '', deal_type: 'Lease', start_date: '', end_date: '', notes: '',
    lost_reason_id: '', note: '', follow_up_at: '',
  }));
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));
  const errOf = (k) => errors?.find((x) => x.field === k)?.message;

  // Units to pick from (available first), only for entities that have a Units module.
  const unitsMod = entity.modules.find((m) => m.module === 'units');
  useEffect(() => {
    if (kind !== 'won' || !unitsMod) return;
    let alive = true;
    api.get(`/e/${entity.code}/m/${unitsMod.slug}/records?pageSize=100&sort=code`)
      .then((r) => alive && setUnits(r.data))
      .catch(() => alive && setUnits([]));
    return () => { alive = false; };
  }, [kind, entity.code, unitsMod]);

  if (!lead) return null;
  const title = kind === 'won' ? `Contract signed: ${lead.company || lead.name}` : `Close opportunity: ${lead.company || lead.name}`;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErrors(null);
    try {
      if (kind === 'won') {
        await api.post(`${base}/${lead.id}/close-won`, {
          row_version: lead.row_version, amount: Number(f.amount || 0), deal_type: f.deal_type,
          unit_id: f.unit_id ? Number(f.unit_id) : null, start_date: f.start_date || null, end_date: f.end_date || null, notes: f.notes || null,
        });
        notify('Contract recorded');
      } else {
        await api.post(`${base}/${lead.id}/close-lost`, {
          row_version: lead.row_version, lost_reason_id: Number(f.lost_reason_id), note: f.note || null,
          follow_up_at: f.follow_up_at ? new Date(f.follow_up_at).toISOString() : null,
        });
        notify('Opportunity closed');
      }
      onDone();
    } catch (err) {
      setErrors(err.details || null);
      notify(err.message, 'error');
    } finally { setBusy(false); }
  };

  return (
    <Modal open title={title} onClose={onClose} wide={kind === 'won'}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button type="submit" form="outcome-form" variant={kind === 'won' ? 'primary' : 'danger'} disabled={busy}>
          {busy ? 'Saving…' : kind === 'won' ? 'Record contract' : 'Close opportunity'}
        </Button>
      </>}>
      <form id="outcome-form" onSubmit={submit} className="grid grid-cols-1 gap-x-[18px] gap-y-4 sm:grid-cols-2">
        {kind === 'won' ? (<>
          <Field label="Contract value (SAR, annual or total)" required error={errOf('amount')}>
            <Input type="number" min="0" step="any" required value={f.amount} onChange={set('amount')} />
          </Field>
          <Field label="Contract type" error={errOf('deal_type')}>
            <Select value={f.deal_type} onChange={set('deal_type')} options={['Lease', 'Service', 'Sale', 'Renewal', 'MOU', 'Other']} />
          </Field>
          {unitsMod && (
            <Field label="Unit" hint="Marked as Leased when the contract type is Lease" error={errOf('unit_id')}>
              <Select value={f.unit_id} onChange={set('unit_id')} placeholder="—"
                options={units.map((u) => ({ value: u.id, label: `${u.code}${u.unit_type ? ` · ${u.unit_type}` : ''} (${u.status})` }))} />
            </Field>
          )}
          <Field label="Lease / service start" error={errOf('start_date')}><Input type="date" value={f.start_date} onChange={set('start_date')} /></Field>
          <Field label="Lease / service end" error={errOf('end_date')}><Input type="date" value={f.end_date} onChange={set('end_date')} /></Field>
          <div className="sm:col-span-2">
            <Field label="Notes for Operations handover" error={errOf('notes')}><Textarea value={f.notes} onChange={set('notes')} /></Field>
          </div>
        </>) : (<>
          <div className="sm:col-span-2">
            <Field label="Reason" required error={errOf('lost_reason_id')}>
              <Select required value={f.lost_reason_id} onChange={set('lost_reason_id')} placeholder="Pick a reason"
                options={(meta.lostReasons || []).map((r) => ({ value: r.id, label: r.name }))} />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field label="Comments" error={errOf('note')}><Textarea value={f.note} onChange={set('note')} /></Field>
          </div>
          <Field label="Follow up on (optional)" hint="Creates a task for the assigned agent" error={errOf('follow_up_at')}>
            <Input type="datetime-local" value={f.follow_up_at} onChange={set('follow_up_at')} />
          </Field>
        </>)}
      </form>
    </Modal>
  );
}