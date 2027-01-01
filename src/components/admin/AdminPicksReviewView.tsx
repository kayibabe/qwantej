import { useEffect, useMemo, useState } from 'react';
import type { AccaLeg, DailySlateResponse, Fixture, MarketOption } from '../../types/fixtures.ts';
import type { PickAnalyticsResponse } from '../../types/analytics.ts';
import { apiFetch } from '../../utils/api.ts';
import {
  buildScoredPickRows,
  summariseFamilyRecords,
} from '../../utils/slateDesk.ts';
import { DEFAULT_SLATE_FILTER_STATE, type SlateFilterState } from '../../utils/slateFilterState.ts';
import { ScoredPicksView } from '../slate/ScoredPicksView.tsx';
import { InlineLoading } from '../ui/States.tsx';
import { useMatchDetail } from '../fixtures/MatchDetailProvider.tsx';

interface Props {
  selectedDate: string;
}

export function AdminPicksReviewView({ selectedDate }: Props) {
  const [slate, setSlate] = useState<DailySlateResponse | null>(null);
  const [analytics, setAnalytics] = useState<PickAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<SlateFilterState>(DEFAULT_SLATE_FILTER_STATE);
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
      body: JSON.stringify({ strategy: 'balanced' }),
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
  }, [selectedDate]);

  const rows = useMemo(() => buildScoredPickRows(slate?.fixtures ?? []), [slate]);
  const familyRecords = useMemo(
    () => summariseFamilyRecords(analytics?.marketsByType ?? []),
    [analytics]
  );

  const noopToggle = (_fixture: Fixture, _market: MarketOption) => {};
  const noopTicket = () => {};
  const selectedLegs: AccaLeg[] = [];

  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Admin / Picks review</p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">Picks to review</h1>
        <p className="mt-1 text-sm text-slate-600">
          Monitor assessed picks and their model edges before promotion or demotion. Date: <span className="font-mono">{selectedDate}</span>
        </p>
      </div>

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
          selectedLegs={selectedLegs}
          onToggleMarket={noopToggle}
          onOpenTicket={noopTicket}
          onOpenFixture={(fixture) => openFixture?.(fixture)}
        />
      )}
    </div>
  );
}
