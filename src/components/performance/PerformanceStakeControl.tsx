import { fmtMwk } from '../../utils/format.ts';

interface PerformanceStakeControlProps {
  /** Raw input text, kept separate so clearing the field stays editable. */
  value: string;
  /** Stake actually applied to the metrics (defaults to 5,000 when blank). */
  effectiveStake: number;
  onChange: (value: string) => void;
  onBlur: () => void;
}

/** Manual flat-stake entry for the saved-ticket performance calculations. */
export function PerformanceStakeControl({
  value,
  effectiveStake,
  onChange,
  onBlur,
}: PerformanceStakeControlProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
      <div className="min-w-0">
        <label
          htmlFor="performance-stake-input"
          className="text-sm font-semibold text-slate-900"
        >
          Stake per ticket (MWK)
        </label>
        <p className="mt-0.5 text-xs text-slate-500">
          Applied as a flat stake to every saved ticket. Defaults to MK 5,000.
          {effectiveStake > 0 && (
            <> Currently calculating at {fmtMwk(effectiveStake)} per ticket.</>
          )}
        </p>
      </div>
      <div className="relative shrink-0">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm font-mono font-semibold text-slate-500">
          MK
        </span>
        <input
          id="performance-stake-input"
          type="number"
          inputMode="decimal"
          min={1}
          step={100}
          value={value}
          placeholder="5000"
          aria-describedby="performance-stake-hint"
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          className="h-10 w-40 rounded-lg border border-slate-200 bg-white pl-10 pr-3 text-right text-sm font-mono font-semibold text-slate-900 tabular-nums focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-700/20"
        />
      </div>
      <span id="performance-stake-hint" className="sr-only">
        Leave blank to use the default stake of MK 5,000 per ticket.
      </span>
    </div>
  );
}
