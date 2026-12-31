import { useEffect, useState } from 'react';
import { fetchPlan, startCheckout, type PlanInfo } from '../utils/billingApi.ts';

export function BillingPanel({ compact = false }: { compact?: boolean }) {
  const [plan, setPlan] = useState<PlanInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchPlan().then((p) => { if (!cancelled) { setPlan(p); setLoading(false); } }).catch(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const upgrade = async () => {
    setError(null); setBusy(true);
    try {
      const url = await startCheckout();
      if (url) window.location.href = url;
      else setError('Billing is not configured yet.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not start checkout.'); }
    finally { setBusy(false); }
  };

  if (loading) return <p className="text-sm text-slate-500">Loading plan…</p>;
  if (!plan) return <p className="text-sm text-slate-500">Plan info unavailable.</p>;

  const isPro = plan.role === 'admin' || plan.plan === 'pro';

  return (
    <div className={compact ? '' : 'rounded-xl border border-slate-200 bg-white p-4'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Your plan</p>
          <p className="mt-1 text-base font-bold text-slate-900">{plan.role === 'admin' ? 'Admin (full access)' : isPro ? 'Pro' : 'Free'}</p>
          <p className="text-sm text-slate-600">{isPro ? 'Full access to Pro analytics and AI Desk.' : 'Free includes Matchday Slate, Qualifying Reads, Ticket Review, Saved Tickets and core Analytics.'}</p>
          {plan.currentPeriodEnd && <p className="mt-1 text-xs text-slate-500">Current period ends: {new Date(plan.currentPeriodEnd).toLocaleDateString()}</p>}
        </div>
        {!isPro && (
          <div className="text-right">
            <button type="button" onClick={() => void upgrade()} disabled={busy || !plan.stripeEnabled} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer">
              {busy ? 'Redirecting…' : 'Upgrade to Pro'}
            </button>
            {!plan.stripeEnabled && <p className="mt-1 text-xs text-slate-500">Billing setup pending.</p>}
          </div>
        )}
      </div>
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
    </div>
  );
}
