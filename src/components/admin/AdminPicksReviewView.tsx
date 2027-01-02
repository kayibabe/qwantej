import { useEffect, useMemo, useState } from 'react';
import type { AccaStrategy, DailySlateResponse } from '../../types/fixtures.ts';
import type { PickAnalyticsResponse } from '../../types/analytics.ts';
import { apiFetch } from '../../utils/api.ts';
import {
  buildScoredPickRows,
  summariseFamilyRecords,
} from '../../utils/slateDesk.ts';
import { DEFAULT_SLATE_FILTER_STATE, type SlateFilterState } from '../../utils/slateFilterState.ts';
import { STRATEGY_LABELS } from '../../utils/strategy.ts';
import { ScoredPicksView } from '../slate/ScoredPicksView.tsx';
import { InlineLoading } from '../ui/States.tsx';
import { useMatchDetail } from '../fixtures/MatchDetailProvider.tsx';

const STRATEGIES = Object.keys(STRATEGY_LABELS) as AccaStrategy[];

interface Props {
  selectedDate: string;
}

export function AdminPicksReviewView({ selectedDate }: Props) {
  const [slate, setSlate] = useState<DailySlateResponse | null>(null);
  const [analytics, setAnalytics] = useState<PickAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<SlateFilterState>(DEFAULT_SLATE_FILTER_STATE);
  const [strategy, setStrategy] = useState<AccaStrategy>('balanced');
  const { openFixture } = useMatchDetail();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiFetch<DailySlateResponse>('/api/fixtures/today', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: selectedDate }),
    })
      .then((data) => {
        if (cancelled) return;
        setSlate(data);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load slate.');
        setSlate(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDate]);

  useEffect(() => {
    let cancelled = false;
    apiFetch<PickAnalyticsResponse>('/api/analytics/picks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ strategy }),
    })
      .then((data) => {
        if (cancelled) return;
        setAnalytics(data && Array.isArray(data.marketsByType) ? data : null);
      })
      .catch(() => {
        if (!cancelled) setAnalytics(null);
      });
    return () => {
      cancelled = true;
    };
  }, [strategy]);

  const rows = useMemo(() => buildScoredPickRows(slate?.fixtures ?? []), [slate]);
  const familyRecords = useMemo(
    () => summariseFamilyRecords(analytics?.marketsByType ?? []),
    [analytics]
  );

  return (
    <div className="space-y-4">
      {loading && <InlineLoading label="Loading slate for review…" />}
      {error && (
        <p className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</p>
      )}
      {!loading && !error && slate && (
        <ScoredPicksView
          rows={rows}
          familyRecords={familyRecords}
          filters={filters}
          onFiltersChange={setFilters}
          onOpenFixture={(fixture) => openFixture?.(fixture)}
          readOnly
          defaultMode="scored"
          eyebrow="Admin / Picks review"
          title="Picks to review"
          description={
            <>
              Monitor assessed picks and their model edges before promotion or demotion. Date:{' '}
              <span className="font-mono">{selectedDate}</span>
            </>
          }
          headerActions={
            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600">
              <span>Strategy</span>
              <select
                value={strategy}
                onChange={(event) => setStrategy(event.target.value as AccaStrategy)}
                className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm font-normal text-slate-700 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
              >
                {STRATEGIES.map((id) => (
                  <option key={id} value={id}>
                    {STRATEGY_LABELS[id]}
                  </option>
                ))}
              </select>
            </label>
          }
        />
      )}
    </div>
  );
}
