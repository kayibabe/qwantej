import { X } from "lucide-react";

export interface ActiveFilterChip {
  key: string
  label: string
  clear: () => void
}

/**
 * The sticky summary of active filters, one removable chip each — accatik's
 * ActiveFilterBar. Keeps the "Active filters (N)" copy the picks tests rely on.
 */
export function ActiveFilterBar({ chips, onReset }: { chips: ActiveFilterChip[]; onReset: () => void }) {
  if (chips.length === 0) return null;
  return (
    <div className="active-filter-bar flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-white px-4 py-2.5 sm:px-5" aria-label="Active filters">
      <span className="mr-1 text-sm font-semibold text-slate-900">
        Active filters ({chips.length})
      </span>
      {chips.map((chip) => (
        <button
          key={chip.key}
          type="button"
          onClick={chip.clear}
          className="inline-flex min-h-8 items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-sm font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-100 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
          title={`Remove filter: ${chip.label}`}
        >
          {chip.label}
          <X className="h-3 w-3 text-slate-500" aria-hidden="true" />
          <span className="sr-only">Remove</span>
        </button>
      ))}
      <button
        type="button"
        onClick={onReset}
        className="match-clear-filters ml-auto inline-flex min-h-8 items-center text-sm font-semibold text-emerald-800 underline underline-offset-2 hover:text-emerald-900 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
      >
        Clear all
      </button>
    </div>
  );
}
