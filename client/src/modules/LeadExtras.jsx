import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useUI } from '../store/ui';
import { Button, SegTabs, Spinner } from '../components/ui';

const MAX = 10 * 1024 * 1024;
const ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv';
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const when = (v) => (v ? new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const KIND = { stage: 'bg-sky-100 text-sky-800', activity: 'bg-emerald-100 text-emerald-800', file: 'bg-amber-100 text-amber-800', edit: 'bg-slate-100 text-slate-700' };

/** Files and history of one lead, shown under the edit form. */
export default function LeadExtras({ base, leadId, canEdit }) {
  const [tab, setTab] = useState('files');
  const [files, setFiles] = useState(null);
  const [hist, setHist] = useState(null);
  const [busy, setBusy] = useState(false);
  const input = useRef(null);
  const notify = useUI((s) => s.notify);
  const root = `${base}/${leadId}`;

  const loadFiles = useCallback(() => api.get(`${root}/files`).then((r) => setFiles(r.data)).catch((e) => notify(e.message, 'error')), [root, notify]);
  useEffect(() => { loadFiles(); }, [loadFiles]);
  useEffect(() => { if (tab === 'history' && !hist) api.get(`${root}/history`).then((r) => setHist(r.data)).catch((e) => notify(e.message, 'error')); }, [tab, hist, root, notify]);

  const upload = async (file) => {
    if (!file) return;
    if (file.size > MAX) { notify('Files must be 10 MB or smaller', 'error'); return; }
    setBusy(true);
    try {
      const res = await fetch(`/api${root}/files`, {
        method: 'POST', credentials: 'same-origin', body: file,
        headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-PV-Request': '1' },
      });
      if (!res.ok) { const b = await res.json().catch(() => null); throw new Error(b?.error?.message || `Upload failed (${res.status})`); }
      notify('File attached'); setHist(null); loadFiles();
    } catch (e) { notify(e.message, 'error'); } finally { setBusy(false); if (input.current) input.current.value = ''; }
  };

  const download = async (f) => {
    const res = await fetch(`/api${root}/files/${f.id}`, { credentials: 'same-origin' });
    if (!res.ok) { notify('Could not download the file', 'error'); return; }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a'); a.href = url; a.download = f.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const remove = async (f) => {
    if (!window.confirm(`Remove ${f.name}?`)) return;
    try { await api.del(`${root}/files/${f.id}`); notify('File removed'); setHist(null); loadFiles(); } catch (e) { notify(e.message, 'error'); }
  };

  return (
    <div className="mt-6 border-t border-pv-border pt-4">
      <div className="mb-3 sm:max-w-xs">
        <SegTabs value={tab} onChange={setTab} items={[{ value: 'files', label: `Files${files ? ` (${files.length})` : ''}` }, { value: 'history', label: 'History' }]} />
      </div>
      {tab === 'files' && (
        <div>
          {canEdit && (
            <div className="mb-3 flex items-center gap-3">
              <input ref={input} type="file" accept={ACCEPT} className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
              <Button type="button" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Uploading…' : 'Attach file'}</Button>
              <span className="text-[11px] text-pv-text4">PDF, Office, images, TXT, CSV · up to 10 MB</span>
            </div>
          )}
          {!files ? <Spinner /> : files.length === 0 ? <p className="text-xs text-pv-text4">No files yet.</p> : (
            <ul className="divide-y divide-pv-border rounded-lg border border-pv-border">
              {files.map((f) => (
                <li key={f.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                  <button type="button" className="truncate font-semibold text-pv-accent hover:underline" onClick={() => download(f)}>{f.name}</button>
                  <span className="ml-auto shrink-0 text-pv-text4">{kb(f.size)} · {f.by || 'System'} · {when(f.at)}</span>
                  {canEdit && <button type="button" className="shrink-0 text-pv-red hover:underline" onClick={() => remove(f)}>Remove</button>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {tab === 'history' && (!hist ? <Spinner /> : hist.length === 0 ? <p className="text-xs text-pv-text4">No history yet.</p> : (
        <ol className="max-h-72 space-y-2 overflow-y-auto pr-1">
          {hist.map((h, i) => (
            <li key={`${h.at}-${i}`} className="flex items-start gap-3 text-xs">
              <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${KIND[h.kind] || KIND.edit}`}>{h.kind}</span>
              <span className="flex-1 text-pv-text">{h.text}</span>
              <span className="shrink-0 text-pv-text4">{h.who ? `${h.who} · ` : ''}{when(h.at)}</span>
            </li>
          ))}
        </ol>
      ))}
    </div>
  );
}
