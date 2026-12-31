import { useEffect, useState } from 'react';
import { apiFetch } from '../utils/api.ts';

type Rule = { id: string; type: 'edge'|'odds_drop'|'kickoff'; threshold: number | null; enabled: number | boolean; createdAt: string };
type Note = { id: string; type: string; title: string; body: string; readAt: string | null; createdAt: string };

export function AlertsPanel() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [type, setType] = useState<'edge'|'odds_drop'|'kickoff'>('edge');
  const [threshold, setThreshold] = useState('5');
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    try {
      const r = await apiFetch<{rules:Rule[]}>('/api/alerts/rules');
      const n = await apiFetch<{notifications:Note[]}>('/api/alerts/notifications');
      setRules(r.rules ?? []); setNotes(n.notifications ?? []);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Failed to load alerts.'); }
  };
  useEffect(() => { void load(); }, []);

  const add = async () => {
    setMsg(null);
    try {
      await apiFetch('/api/alerts/rules', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ type, threshold: Number(threshold) }) });
      await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Failed to add rule.'); }
  };
  const remove = async (id: string) => { await apiFetch('/api/alerts/rules/' + encodeURIComponent(id), { method:'DELETE' }); await load(); };
  const markRead = async () => { await apiFetch('/api/alerts/notifications/read-all', { method:'POST' }); await load(); };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
      <div>
        <p className="text-sm font-semibold text-slate-900">Alerts (in-app, v1)</p>
        <p className="text-xs text-slate-500 mt-1">Create rules now; notifications appear here. (Email/push delivery pending.)</p>
      </div>
      <div className="flex flex-wrap gap-2 items-end">
        <label className="text-sm"><span className="text-slate-700">Rule</span>
          <select className="mt-1 block rounded-lg border border-slate-300 px-2 py-2" value={type} onChange={e=>setType(e.target.value as any)}>
            <option value="edge">Edge ≥ (pp)</option>
            <option value="odds_drop">Odds drop ≥ (%)</option>
            <option value="kickoff">Kickoff within (min)</option>
          </select>
        </label>
        <label className="text-sm"><span className="text-slate-700">Threshold</span>
          <input className="mt-1 block w-28 rounded-lg border border-slate-300 px-2 py-2" value={threshold} onChange={e=>setThreshold(e.target.value)} />
        </label>
        <button type="button" onClick={()=>void add()} className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white cursor-pointer">Add rule</button>
      </div>
      {msg && <p className="text-sm text-amber-700">{msg}</p>}
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Your rules</p>
        {rules.length === 0 ? <p className="text-sm text-slate-500 mt-1">No rules yet.</p> : (
          <ul className="mt-2 space-y-1">{rules.map(r => (
            <li key={r.id} className="flex items-center justify-between gap-2 text-sm border border-slate-100 rounded-lg px-2 py-1.5">
              <span><span className="font-medium text-slate-800">{r.type}</span> <span className="text-slate-500">threshold {r.threshold ?? '—'}</span></span>
              <button type="button" onClick={()=>void remove(r.id)} className="text-xs text-red-700 underline cursor-pointer">Remove</button>
            </li>
          ))}</ul>
        )}
      </div>
      <div>
        <div className="flex items-center justify-between"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Notifications</p><button type="button" onClick={()=>void markRead()} className="text-xs text-emerald-800 underline cursor-pointer">Mark all read</button></div>
        {notes.length === 0 ? <p className="text-sm text-slate-500 mt-1">No notifications yet.</p> : (
          <ul className="mt-2 space-y-1 max-h-48 overflow-auto">{notes.map(n => (
            <li key={n.id} className={`text-sm border rounded-lg px-2 py-1.5 ${n.readAt ? 'border-slate-100 text-slate-500' : 'border-emerald-200 bg-emerald-50/40 text-slate-800'}`}>
              <p className="font-medium">{n.title}</p>
              <p className="text-xs">{n.body}</p>
            </li>
          ))}</ul>
        )}
      </div>
    </div>
  );
}
