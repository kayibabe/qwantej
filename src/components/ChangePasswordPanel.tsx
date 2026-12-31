import { useState } from 'react';
import { apiFetch } from '../utils/api.ts';

export function ChangePasswordPanel() {
  const [currentPassword, setCurrent] = useState('');
  const [newPassword, setNext] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null); setMsg(null); setBusy(true);
    try {
      await apiFetch('/api/auth/change-password', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ currentPassword, newPassword }) });
      setMsg('Password updated.'); setCurrent(''); setNext('');
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not change password.'); }
    finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
      <p className="text-sm font-semibold text-slate-900">Change password</p>
      <label className="block text-sm"><span className="text-slate-700">Current password</span><input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" type="password" value={currentPassword} onChange={e=>setCurrent(e.target.value)} required /></label>
      <label className="block text-sm"><span className="text-slate-700">New password</span><input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" type="password" minLength={8} value={newPassword} onChange={e=>setNext(e.target.value)} required /></label>
      {err && <p className="text-sm text-red-700">{err}</p>}
      {msg && <p className="text-sm text-emerald-700">{msg}</p>}
      <button disabled={busy} className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60 cursor-pointer">{busy ? 'Saving…' : 'Update password'}</button>
    </form>
  );
}
