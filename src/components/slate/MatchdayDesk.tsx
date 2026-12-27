import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type {
  AccaLeg,
  AccaStrategy,
  DailySlateResponse,
  Fixture,
  MarketOption,
} from '../../types/fixtures.ts';
import type { PickAnalyticsResponse } from '../../types/analytics.ts';
import type { LedgerSummary } from '../../types/ledger.ts';
import type { SlateFilterState } from '../../utils/slateFilterState.ts';
import { apiFetch } from '../../utils/api.ts';
import {
  SLATE_DESK_SECTIONS,
  aggregateModelRecord,
  bestPickByFixture,
  buildScoredPickRows,
  summariseFamilyRecords,
  type SlateDeskSection,
} from '../../utils/slateDesk.ts';
import { TabNav } from '../ui/TabNav.tsx';
import { MatchdayDashboard } from './MatchdayDashboard.tsx';
import { FixtureRegisterView } from './FixtureRegisterView.tsx';
import { AnalysisStrategyTickets } from './AnalysisStrategyTickets.tsx';
import { ScoredPicksView } from './ScoredPicksView.tsx';
import { useMatchDetail } from '../fixtures/MatchDetailProvider.tsx';
import type { SlateHeaderProps } from '../fixtures/SlateHeader.tsx';

interface MatchdayDeskProps {
  slate: DailySlateResponse;
  strategy: AccaStrategy;
  /** Shared slate filters, also read by the card board. */
  filters: SlateFilterState;
  onFiltersChange: (next: SlateFilterState) => void;
  activeSection: SlateDeskSection;
  onSectionChange: (id: SlateDeskSection) => void;
  /** Header values shared by the board and the register; each page owns its counts. */
  slateHeaderProps: Omit<
    SlateHeaderProps,
    'resultCount' | 'totalCount' | 'showRecapture'
  >;
  selectedLegs: AccaLeg[];
  onToggleMarket: (fixture: Fixture, market: MarketOption) => void;
  onClearLegs: () => void;
  /** The rich card board, kept as an alternate read of the Fixtures page. */
  boardView: ReactNode;
  /** The audited shortlist, kept as an alternate read of the Picks page. */
  shortlistView: ReactNode;
  /** The existing accumulator builder / save surface. */
  ticketView: ReactNode;
  /** Opens the global analytics page for the tracked archive record. */
  onOpenAnalytics: () => void;
}

export function MatchdayDesk({
  slate,
  strategy,
  filters,
  onFiltersChange,
  activeSection,
  onSectionChange,
  slateHeaderProps,
  selectedLegs,
  onToggleMarket,
  onClearLegs,
  boardView,
  shortlistView,
  ticketView,
  onOpenAnalytics,
}: MatchdayDeskProps) {
  const [analytics, setAnalytics] = useState<PickAnalyticsResponse | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(true);
  const [ledger, setLedger] = useState<LedgerSummary | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(true);

  // Settled-pick history for the family chips and the dashboard record. The
  // endpoint rebuilds from the archive (with its own TTL cache), so a failed
  // call only blanks the record; it never blocks the matchday itself. Only the
  // pages that read it fetch it: the fixture register does not.
  useEffect(() => {
    if (activeSection !== 'dashboard' && activeSection !== 'picks') return;
    let cancelled = false;
    setAnalyticsLoading(true);
    apiFetch<PickAnalyticsResponse>('/api/analytics/picks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ strategy }),
    })
      .then((data) => {
        if (cancelled) return;
        setAnalytics(
          data && Array.isArray(data.marketsByType) ? data : null
        );
      })
      .catch(() => {
        if (!cancelled) setAnalytics(null);
      })
      .finally(() => {
        if (!cancelled) setAnalyticsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [strategy, activeSection]);

  useEffect(() => {
    if (activeSection !== 'dashboard') return;
    let cancelled = false;
    setLedgerLoading(true);
    apiFetch<LedgerSummary>('/api/ledger/summary')
      .then((data) => {
        if (cancelled) return;
        setLedger(
          data && typeof data.settledStake === 'number' ? data : null
        );
      })
      .catch(() => {
        if (!cancelled) setLedger(null);
      })
      .finally(() => {
        if (!cancelled) setLedgerLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSection]);

  const scoredPicks = useMemo(
    () => buildScoredPickRows(slate.fixtures),
    [slate.fixtures]
  );
  // The dashboard and the register stay on positive edges; the Picks page has
  // the full assessed set so it can show the other side of a line on request.
  const positivePicks = useMemo(
    () => scoredPicks.filter((row) => (row.edgePts ?? 0) > 0),
    [scoredPicks]
  );
  const bestPicks = useMemo(
    () => bestPickByFixture(positivePicks),
    [positivePicks]
  );
  const familyRecords = useMemo(
    () => summariseFamilyRecords(analytics?.marketsByType ?? []),
    [analytics]
  );
  const modelRecord = useMemo(
    () => aggregateModelRecord(familyRecords),
    [familyRecords]
  );

  // One shared match-detail dialog serves every view. It is mounted by the
  // provider in App, so opening a fixture here is the same interaction as
  // opening one from the card board or a research page.
  const { openFixture } = useMatchDetail();
  const openFixtureDetail = (fixture: Fixture) => openFixture?.(fixture);

  return (
    <div className="space-y-6">
      <TabNav
        items={SLATE_DESK_SECTIONS}
        activeId={activeSection}
        onSelect={onSectionChange}
        label="Slate pages"
        showLabel={false}
      />

      {activeSection === 'dashboard' ? (

        <MatchdayDashboard
          slate={slate}
          scoredPicks={positivePicks}
          bestPicks={bestPicks}
          modelRecord={modelRecord}
          analytics={analytics}
          analyticsLoading={analyticsLoading}
          ledger={ledger}
          ledgerLoading={ledgerLoading}
          onOpenFixtures={() => onSectionChange('fixtures')}
          onOpenPicks={() => onSectionChange('picks')}
          onOpenAnalytics={onOpenAnalytics}
          onOpenFixture={openFixtureDetail}
        />

      ) : activeSection === 'fixtures' ? (

        <FixtureRegisterView
          fixtures={slate.fixtures}
          bestPicks={bestPicks}
          strategy={strategy}
          filters={filters}
          onFiltersChange={onFiltersChange}
          slateHeaderProps={slateHeaderProps}
          boardView={boardView}
          onOpenFixture={openFixtureDetail}
        />

      ) : activeSection === 'picks' ? (

        <ScoredPicksView
          rows={scoredPicks}
          familyRecords={familyRecords}
          filters={filters}
          onFiltersChange={onFiltersChange}
          selectedLegs={selectedLegs}
          onToggleMarket={onToggleMarket}
          onOpenTicket={() => onSectionChange('accumulator-ticket')}
          onClearLegs={onClearLegs}
          onOpenFixture={openFixtureDetail}
          shortlistView={shortlistView}
        />

      ) : activeSection === 'accumulator-ticket' ? (

        <section aria-label="Accumulator ticket page" className="w-full space-y-6">
          {ticketView}
        </section>

      ) : activeSection === 'analysis-strategy' ? (

        <section
          aria-label="Analysis Strategy Tickets"
          className="w-full space-y-6"
        >
          <AnalysisStrategyTickets
            rows={scoredPicks}
            selectedLegs={selectedLegs}
            onToggleMarket={onToggleMarket}
            onOpenFixture={openFixtureDetail}
            goalsOnly={false}
          />
        </section>

      ) : (

        <section aria-label="Unknown section" className="w-full">

        </section>

      )}

    </div>
  );
}