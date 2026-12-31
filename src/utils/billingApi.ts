import { apiFetch } from './api.ts';

export interface PlanInfo {
  plan: 'free' | 'pro';
  status: string;
  currentPeriodEnd: string | null;
  role: 'free' | 'pro' | 'admin';
  stripeEnabled: boolean;
}

export async function fetchPlan(): Promise<PlanInfo | null> {
  try { return await apiFetch<PlanInfo>('/api/billing/plan'); } catch { return null; }
}

export async function startCheckout(): Promise<string | null> {
  const data = await apiFetch<{ url?: string; error?: string }>('/api/billing/checkout', { method: 'POST' });
  return data.url ?? null;
}
