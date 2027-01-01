import { useMemo } from 'react';
import type { ReactNode } from 'react';
import type {
  AccaLeg,
  AccaStrategy,
  DailySlateResponse,
  Fixture,
  MarketOption,
} from '../../types/fixtures.ts';
import type { UserRole } from '../../types/user.ts';
import { canAccess } from '../../types/navigation.ts';
import type { SlateFilterState } from '../../utils/slateFilterState.ts';
import {
  SLATE_DESK_SECTIONS,
  bestPickByFixture,
  buildScoredPickRows,
  countQualifiedPicks,
  slateOverview,
  type SlateDeskSection,
} from '../../utils/slateDesk.ts';
import { fmtCount } from '../../utils/format.ts';
import { TabNav } from '../ui/TabNav.tsx';
import { FixtureRegisterView } from './FixtureRegisterView.tsx';
import { useMatchDetail } from '../fixtures/MatchDetailProvider.tsx';
import type { SlateHeaderProps } from '../fixtures/SlateHeader.tsx';
import { RulebookPicksPanel } from './RulebookPicksPanel.tsx';

interface MatchdayDeskProps {
  slate: DailySlateResponse;
  strategy: AccaStrategy;
  /** Shared slate filters, also read by the card board. */
  filters: SlateFilterState;
  onFiltersChange: (next: SlateFilterState) => void;
  /** Current access tier; the Rulebook picks research tab is Pro-only. */
  role?: UserRole;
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

/**
 * The compact slate summary that replaced the old Dashboard tab. It carries
 * the day's working counts only; the settled record and history live in
 * Analytics.
 */
function SlateSummaryStrip({
  slate,
  scoredPicks,
  selectedCount,
  onOpenFixtures,
  onOpenPicks,
  onOpenAnalytics,
}: {
  slate: DailySlateResponse;
  scoredPicks: ReturnType<typeof buildScoredPickRows>;
  selectedCount: number;
  onOpenFixtures: () => void;
  onOpenPicks: () => void;
  onOpenAnalytics: () => void;
}) {
  const overview = useMemo(() => slateOverview(slate.fixtures), [slate.fixtures]);
  const positiveCount = useMemo(
    () => scoredPicks.filter((row) => (row.edgePts ?? 0) > 0).length,
    [scoredPicks]
  );
  const strongCount = useMemo(
    () => countQualifiedPicks(scoredPicks),
    [scoredPicks]
  );

  return (
    <section
      aria-label="Matchday summary"
      className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm"
    >
      <button
        type="button"
        onClick={onOpenFixtures}
        className="text-left cursor-pointer hover:text-emerald-800"
      >
        <span className="font-mono font-bold tabular-nums text-slate-900">
          {fmtCount(overview.total)}
        </span>{' '}
        <span className="text-slate-600">
          {overview.total === 1 ? 'match' : 'matches'}
        </span>
        <span className="ml-1 text-xs text-slate-500">
          · {overview.leagues}{' '}
          {overview.leagues === 1 ? 'league' : 'leagues'}
        </span>
      </button>
      <button
        type="button"
        onClick={onOpenPicks}
        className="text-left cursor-pointer hover:text-emerald-800"
      >
        <span className="font-mono font-bold tabular-nums text-slate-900">
          {fmtCount(positiveCount)}
        </span>{' '}
        <span className="text-slate-600">positive-edge</span>
        <span className="ml-1 text-xs text-slate-500">
          · {fmtCount(strongCount)} strong
        </span>
      </button>
      <span className="text-slate-600">
        <span className="font-mono font-bold tabular-nums text-slate-900">
          {fmtCount(selectedCount)}
        </span>{' '}
        in ticket
      </span>
      <button
        type="button"
        onClick={onOpenAnalytics}
        className="ml-auto text-xs font-semibold text-emerald-800 underline underline-offset-2 hover:text-emerald-900 cursor-pointer"
      >
        Settled record in Analytics →
      </button>
    </section>
  );
}

export function MatchdayDesk({
  slate,
  strategy,
  filters,
  onFiltersChange,
  role = 'free',
  activeSection,
  onSectionChange,
  slateHeaderProps,
  selectedLegs,
  onToggleMarket: _onToggleMarket,
  onClearLegs: _onClearLegs,
  boardView,
  shortlistView: _shortlistView,
  ticketView,
  onOpenAnalytics,
}: MatchdayDeskProps) {
  const canUseRulebookPicks = canAccess(role, { minRole: 'pro' });

  const scoredPicks = useMemo(
    () => buildScoredPickRows(slate.fixtures),
    [slate.fixtures]
  );
  // The register stays on positive edges; the Picks page has the full assessed
  // set so it can show the other side of a line on request.
  const positivePicks = useMemo(
    () => scoredPicks.filter((row) => (row.edgePts ?? 0) > 0),
    [scoredPicks]
  );
  const bestPicks = useMemo(
    () => bestPickByFixture(positivePicks),
    [positivePicks]
  );

  // One shared match-detail dialog serves every view. It is mounted by the
  // provider in App, so opening a fixture here is the same interaction as
  // opening one from the card board or a research page.
  const { openFixture } = useMatchDetail();
  const openFixtureDetail = (fixture: Fixture) => openFixture?.(fixture);

  const renderSection = () => {
    switch (activeSection) {
      case 'fixtures':
        return (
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
        );
      case 'picks':
        return (
          <div className="space-y-4">
            {canUseRulebookPicks ? (
              <RulebookPicksPanel dateIso={slate.date} fixtures={slate.fixtures} />
            ) : (
              <section
                aria-label="Picks to review"
                className="rounded-xl border border-slate-200 bg-white px-4 py-6"
              >
                <p className="text-sm font-semibold text-slate-900">Picks to review moved to Admin</p>
                <p className="mt-1 text-sm text-slate-600">
                  The picks review list is now in the Admin submenu for monitoring before promotion or demotion.
                </p>
              </section>
            )}
          </div>
        );
      case 'ticket':
        return (
          <section aria-label="Ticket page" className="w-full space-y-6">
            {ticketView}
          </section>
        );
      default:
        return null;
    }
  };

  return (
    <div className="space-y-4">
      {/* The Ticket tab is its own focused surface; the picking counts above
          the tabs would only repeat what the builder already shows. */}
      {activeSection !== 'ticket' && (
        <SlateSummaryStrip
          slate={slate}
          scoredPicks={scoredPicks}
          selectedCount={selectedLegs.length}
          onOpenFixtures={() => onSectionChange('fixtures')}
          onOpenPicks={() => onSectionChange('picks')}
          onOpenAnalytics={onOpenAnalytics}
        />
      )}
      <TabNav
        items={SLATE_DESK_SECTIONS}
        activeId={activeSection}
        onSelect={onSectionChange}
        label="Slate pages"
        showLabel={false}
      />
      {renderSection()}
    </div>
  );
}
