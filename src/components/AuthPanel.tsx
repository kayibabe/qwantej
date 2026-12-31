import { useState } from 'react';
import type { AuthUser } from '../utils/authApi.ts';

export function AuthPanel({ onLogin, onRegister }: {
  onLogin: (email: string, password: string) => Promise<AuthUser>;
  onRegister: (email: string, name: string, password: string) => Promise<AuthUser>;
}) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null); setBusy(true);
    try {
      if (mode === 'login') await onLogin(email, password);
      else await onRegister(email, name, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally { setBusy(false); }
  };

  return (
    <div className="mx-auto mt-6 grid max-w-5xl gap-6 lg:grid-cols-2">
      <section className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-6">
        <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">QwantEj</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-900">Evidence-led football picks, with the receipts.</h1>
        <p className="mt-3 text-sm leading-relaxed text-slate-700">See model win %, no-vig fair odds, edge, CLV, and tracked results — before you build a ticket. No hype, just transparent numbers.</p>
        <ul className="mt-5 space-y-3 text-sm text-slate-800">
          <li><span className="font-semibold text-emerald-900">Top picks today</span> — rated picks with plain-language reasons.</li>
          <li><span className="font-semibold text-emerald-900">Value you can see</span> — model vs market fair (no-vig), edge, and odds movement.</li>
          <li><span className="font-semibold text-emerald-900">Track performance</span> — ROI, hit rate, and CLV after settlement.</li>
          <li><span className="font-semibold text-emerald-900">Built-in guardrails</span> — ticket checks, freshness warnings, and responsible-gambling reminders.</li>
        </ul>
        <p className="mt-5 text-xs text-slate-500">18+ only. Bet responsibly. Verify live odds with your sportsbook.</p>
      </section>

      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">Your account</p>
        <h2 className="mt-1 text-xl font-bold text-slate-900">{mode === 'login' ? 'Sign in' : 'Create your account'}</h2>
        <p className="mt-1 text-sm text-slate-600">Save tickets, track performance, and unlock your plan.</p>
        <form className="mt-4 space-y-3" onSubmit={submit}>
          {mode === 'register' && (
            <label className="block text-sm">
              <span className="font-medium text-slate-700">Name</span>
              <input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" value={name} onChange={(e)=>setName(e.target.value)} autoComplete="name" />
            </label>
          )}
          <label className="block text-sm">
            <span className="font-medium text-slate-700">Email</span>
            <input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" type="email" value={email} onChange={(e)=>setEmail(e.target.value)} autoComplete="email" required />
          </label>
          <label className="block text-sm">
            <span className="font-medium text-slate-700">Password</span>
            <input className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" type="password" value={password} onChange={(e)=>setPassword(e.target.value)} autoComplete={mode==='login'?'current-password':'new-password'} required minLength={8} />
          </label>
          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>}
          <button disabled={busy} type="submit" className="w-full rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer">
            {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>
        <p className="mt-4 text-sm text-slate-600">
          {mode === 'login' ? "No account? " : 'Already have an account? '}
          <button type="button" className="font-semibold text-emerald-800 underline cursor-pointer" onClick={()=>{ setMode(mode==='login'?'register':'login'); setError(null); }}>
            {mode === 'login' ? 'Create one' : 'Sign in'}
          </button>
        </p>
      </div>
    </div>
  );
}
