import { Router } from 'express';
import { requireAuth, type AuthedRequest } from '../lib/auth.ts';
import { getDb } from '../lib/db.ts';

export const billingRouter = Router();

billingRouter.get('/plan', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const sub = db.prepare('SELECT plan,status,current_period_end,stripe_customer_id FROM subscriptions WHERE user_id = ?')
    .get(req.user!.id) as { plan: string; status: string; current_period_end: string | null; stripe_customer_id: string | null } | undefined;
  res.json({
    plan: req.user!.role === 'admin' ? 'pro' : (sub?.plan ?? 'free'),
    status: sub?.status ?? 'inactive',
    currentPeriodEnd: sub?.current_period_end ?? null,
    role: req.user!.role,
    stripeEnabled: Boolean(process.env.STRIPE_SECRET_KEY),
  });
});

// Stripe Checkout (requires STRIPE_SECRET_KEY and STRIPE_PRICE_PRO). 
billingRouter.post('/checkout', requireAuth, async (req: AuthedRequest, res) => {
  const key = process.env.STRIPE_SECRET_KEY;
  const price = process.env.STRIPE_PRICE_PRO;
  if (!key || !price) {
    res.status(501).json({ error: 'Billing is not configured. Set STRIPE_SECRET_KEY and STRIPE_PRICE_PRO.' });
    return;
  }
  const origin = (req.headers.origin && String(req.headers.origin)) || process.env.APP_ORIGIN || 'http://localhost:3000';
  try {
    const params = new URLSearchParams();
    params.set('mode', 'subscription');
    params.set('line_items[0][price]', price);
    params.set('line_items[0][quantity]', '1');
    params.set('success_url', origin + '/?billing=success');
    params.set('cancel_url', origin + '/?billing=cancel');
    params.set('client_reference_id', req.user!.id);
    params.set('customer_email', req.user!.email);
    params.set('metadata[user_id]', req.user!.id);
    const r = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params,
    });
    const data = await r.json() as any;
    if (!r.ok) { res.status(400).json({ error: data?.error?.message || 'Stripe error' }); return; }
    // store customer id if present
    if (data.customer) {
      getDb().prepare('UPDATE subscriptions SET stripe_customer_id = ?, updated_at = ? WHERE user_id = ?')
        .run(String(data.customer), new Date().toISOString(), req.user!.id);
    }
    res.json({ url: data.url });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Billing error' });
  }
});

// Stripe webhook (minimal). For production, verify signature with STRIPE_WEBHOOK_SECRET.
billingRouter.post('/webhook', async (req, res) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  // Minimal handling without stripe sdk: accept JSON event body (signature verification recommended in prod).
  const event = req.body as any;
  if (!event || !event.type) { res.status(400).json({ error: 'Invalid event' }); return; }
  const db = getDb();
  try {
    if (event.type === 'checkout.session.completed') {
      const obj = event.data?.object ?? {};
      const userId = obj.metadata?.user_id || obj.client_reference_id;
      if (userId) {
        db.prepare(`INSERT INTO subscriptions (user_id, plan, status, stripe_customer_id, stripe_subscription_id, updated_at)
          VALUES (?, 'pro', 'active', ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET plan='pro', status='active', stripe_customer_id=COALESCE(excluded.stripe_customer_id,stripe_customer_id), stripe_subscription_id=COALESCE(excluded.stripe_subscription_id,stripe_subscription_id), updated_at=excluded.updated_at`)
          .run(String(userId), obj.customer ?? null, obj.subscription ?? null, new Date().toISOString());
      }
    } else if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
      const obj = event.data?.object ?? {};
      const subId = obj.id;
      const status = obj.status === 'active' || obj.status === 'trialing' ? 'active' : (obj.status || 'inactive');
      const plan = status === 'active' ? 'pro' : 'free';
      const periodEnd = obj.current_period_end ? new Date(obj.current_period_end * 1000).toISOString() : null;
      db.prepare(`UPDATE subscriptions SET plan=?, status=?, current_period_end=?, updated_at=? WHERE stripe_subscription_id=?`)
        .run(plan, status, periodEnd, new Date().toISOString(), String(subId));
    }
    res.json({ received: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Webhook error' });
  }
});
