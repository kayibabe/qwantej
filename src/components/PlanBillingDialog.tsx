import { useRef } from 'react';
import { X } from 'lucide-react';
import type { UserRole } from '../types/user.ts';
import { BillingPanel } from './BillingPanel.tsx';
import { ChangePasswordPanel } from './ChangePasswordPanel.tsx';
import { AlertsPanel } from './AlertsPanel.tsx';
import { useModalBehavior } from './ui/useModalBehavior.ts';

interface PlanBillingDialogProps {
  open: boolean;
  notice?: string | null;
  role: UserRole;
  onClose: () => void;
}

/**
 * Account pop-up card opened from the sidebar footer. Renders above the
 * current page so the user keeps their place while checking plan, billing,
 * password and alert settings.
 */
export function PlanBillingDialog({ open, notice, role, onClose }: PlanBillingDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useModalBehavior({ open, onClose, dialogRef });

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4">
      <button
        type="button"
        aria-label="Close plan and billing"
        onClick={onClose}
        className="absolute inset-0 cursor-default"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="plan-billing-dialog-title"
        className="relative flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50 shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Account</p>
            <h2 id="plan-billing-dialog-title" className="mt-0.5 text-lg font-semibold text-slate-900">
              Plan &amp; billing
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close plan and billing"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
          {notice && (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
              {notice}
            </p>
          )}
          <div className="grid gap-3 lg:grid-cols-2">
            <BillingPanel />
            <ChangePasswordPanel />
          </div>
          {role === 'free' ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
              <span className="inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-800">
                Pro feature
              </span>
              <p className="mt-2 text-sm font-semibold text-slate-900">Alerts</p>
              <p className="mt-1 text-sm text-slate-600">
                Upgrade to Pro to create edge, odds-drop and kickoff alerts and receive in-app notifications.
              </p>
            </div>
          ) : (
            <AlertsPanel />
          )}
        </div>
      </div>
    </div>
  );
}
