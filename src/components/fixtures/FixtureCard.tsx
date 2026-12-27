import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  TrendingUp,
} from 'lucide-react';
import type { Fixture, MarketOption } from '../../types/fixtures.ts';
import type { SortDirection, SortState } from '../../utils/tableSort.ts';
import { fmtOdds, fmtPercent } from '../../utils/format.ts';
import {
  formatLeaguePosition,
  LEAGUE_POSITION_TITLE,
} from '../../utils/leaguePosition.ts';
import { formatXg, getXgDisplay, xgTitle } from '../../utils/modelXg.ts';
import { MATCH_METRIC_TONE } from '../../utils/uiTone.ts';
import { BriefPanel } from './BriefPanel.tsx';
import { CardsForecastLine } from './CardsForecastLine.tsx';
import { FormGuide } from './FormGuide.tsx';
import { MarketTileGrid } from './MarketTileGrid.tsx';
import { RefereeDrilldown } from './RefereeDrilldown.tsx';
import { ValueDecision } from './ValueDecision.tsx';
import type { FixtureCardModel } from './fixtureShared.ts';

interface FixtureCardProps {
  model: FixtureCardModel;
  /** Tighter rhythm: secondary insight rows move behind the brief toggle. */
  compact?: boolean;
  pickLabel: string;
  marketChipsActive: boolean;
  marketSort: SortState;
  onMarketSort: (key: string, defaultDirection?: SortDirection) => void;
  /** Opens the full match-detail stack for this fixture. */
  onOpenFixture?: (fixture: Fixture) => void;
  onToggleExpanded: () => void;
  onToggleMarket: (market: MarketOption) => void;
  onRequestDeepAnalysis: () => void;
}

interface BriefToggleProps {
  isExpanded: boolean;
  onToggle: () => void;
  controls: string;
  accent?: boolean;
  className?: string;
}

function BriefToggle({
  isExpanded,
  onToggle,
  controls,
  accent = false,
  className = '',
}: BriefToggleProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={isExpanded}
      aria-controls={controls}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer ${
        accent
          ? 'border-emerald-200 bg-white/70 text-emerald-800 hover:bg-white hover:text-emerald-900'
          : 'border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900'
      } ${className}`}
    >
      {isExpanded ? 'Hide Brief' : 'Match Brief'}
      {isExpanded ? (
        <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
      )}
    </button>
  );
}

/** One match card: context, one decision surface, the brief and the market grid. */
export function FixtureCard({
  model,
  compact = false,
  pickLabel,
  marketChipsActive,
  marketSort,
  onMarketSort,
  onOpenFixture,
  onToggleExpanded,
  onToggleMarket,
  onRequestDeepAnalysis,
}: FixtureCardProps) {
  const {
    fixture,
    isExpanded,
    activeLeg,
    deepAnalysis,
    analysisError,
    homeForm,
    awayForm,
    hasScore,
    hasHalftime,
    matchState,
    angle,
    modelEdge,
    showModelEdge,
  } = model;
  const xg = getXgDisplay(fixture);
  const leaguePosition = formatLeaguePosition(fixture, fixture);
  // Prices can come from several books on one match; the header names them
  // all instead of claiming a single source.
  const bookSources = [
    ...new Set(
      [fixture.bookmakerName, ...fixture.markets.map((market) => market.bookmaker)]
        .map((name) => name?.trim())
        .filter((name): name is string => Boolean(name))
    ),
  ];

  const matchTitle = (
    <>
      <span className="text-lg font-semibold tracking-tight text-slate-900">
        {fixture.homeTeam}
      </span>
      {hasScore ? (
        <span className="font-mono text-base font-bold tabular-nums text-slate-900">
          {fixture.score?.home} - {fixture.score?.away}
        </span>
      ) : (
        <span className="text-sm font-medium text-slate-600">vs</span>
      )}
      <span className="text-lg font-semibold tracking-tight text-slate-900">
        {fixture.awayTeam}
      </span>
      {matchState && (
        <span
          className={`font-mono text-sm font-semibold tabular-nums ${
            fixture.status === 'Void' || fixture.awaitingResult
              ? 'text-amber-700'
              : fixture.status === 'Live'
              ? 'text-emerald-700'
              : 'text-slate-700'
          }`}
        >
          · {matchState}
          {hasHalftime
            ? ` (HT ${fixture.score?.halftimeHome}-${fixture.score?.halftimeAway})`
            : ''}
        </span>
      )}
    </>
  );

  return (
    <article
      aria-label={`${fixture.homeTeam} versus ${fixture.awayTeam} · ${fixture.competition}`}
      className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm transition-colors"
    >
      <div className={`${compact ? 'space-y-2 p-3' : 'space-y-3.5 p-4 sm:p-5'}`}>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-500">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1.5">
              <span className="font-mono font-semibold tabular-nums text-slate-800">
                {fixture.matchDate}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono font-semibold tabular-nums text-slate-700">
                {fixture.kickoffTime}
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="font-medium text-slate-700">
                {fixture.competition}
              </span>
              <span aria-hidden="true">·</span>
              <span>{fixture.country}</span>
            </span>
            <span className="hidden items-center gap-1.5 text-slate-600 sm:inline-flex">
              {bookSources.length > 0 && (
                <>
                  <span className="font-medium">
                    Odds from {bookSources.join(' & ')}
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span>{fixture.venue}</span>
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3">
            {showModelEdge && modelEdge && (
              <span
                className="inline-flex items-center gap-1 whitespace-nowrap text-sm font-semibold text-sky-700"
                title={`The data provider's 1X2 model rates ${
                  modelEdge.side
                } ${fmtPercent(
                  modelEdge.points,
                  1
                )} points higher than the bookmaker's fair price.`}
              >
                <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
                Provider model +{fmtPercent(modelEdge.points, 1)} pts ·{' '}
                {modelEdge.side}
              </span>
            )}
            {activeLeg && (
              <span className="inline-flex items-center gap-1 whitespace-nowrap text-sm font-semibold text-emerald-700">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                In Ticket @ {fmtOdds(activeLeg.odds)}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              {onOpenFixture ? (
                <button
                  type="button"
                  onClick={() => onOpenFixture(fixture)}
                  title="Open match detail"
                  aria-label={`Open match detail for ${fixture.homeTeam} v ${fixture.awayTeam}`}
                  className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-left underline-offset-2 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                >
                  {matchTitle}
                </button>
              ) : (
                matchTitle
              )}
            </div>
            {leaguePosition && (
              <div className={`font-mono text-sm ${MATCH_METRIC_TONE.position}`}>
                <span title={LEAGUE_POSITION_TITLE}>{leaguePosition}</span>
              </div>
            )}
            {(homeForm !== '—' || awayForm !== '—') && (
              <div className="flex flex-wrap items-center gap-3 font-mono text-sm text-slate-500">
                <span className="inline-flex items-center gap-1">
                  {fixture.homeTeam} form: <FormGuide value={homeForm} />
                </span>
                <span aria-hidden="true">/</span>
                <span className="inline-flex items-center gap-1">
                  {fixture.awayTeam} form: <FormGuide value={awayForm} />
                </span>
              </div>
            )}
            {xg && (
              <div className={`font-mono text-sm ${MATCH_METRIC_TONE.xg}`}>
                <span title={xgTitle(xg)}>
                  {formatXg(xg, {
                    homeTeam: fixture.homeTeam,
                    awayTeam: fixture.awayTeam,
                  })}
                </span>
              </div>
            )}
            {fixture.referee && (
              <div className="flex flex-wrap items-center gap-1.5 text-sm text-slate-500">
                <span>Referee</span>
                <RefereeDrilldown
                  name={fixture.referee}
                  matches={model.refereeSummary?.matches ?? null}
                  cardsPerMatch={model.refereeSummary?.cardsPerMatch ?? null}
                  compact
                />
              </div>
            )}
            {fixture.cardsForecast && (
              <CardsForecastLine forecast={fixture.cardsForecast} compact />
            )}
          </div>

        </div>

        <p
          className="truncate text-sm leading-relaxed text-slate-600"
          title={fixture.tacticalSummary}
        >
          {fixture.tacticalSummary}
        </p>

        <ValueDecision
          model={model}
          compact={compact}
          action={
            <BriefToggle
              isExpanded={isExpanded}
              onToggle={onToggleExpanded}
              controls={`brief-${fixture.id}`}
              accent={model.valueVerdict.state === 'value'}
            />
          }
        />

        {marketChipsActive &&
          angle &&
          !model.displayMarkets.some(
            (market) => market.id === angle.market.id
          ) && (
            <span
              className="inline-flex w-fit rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800"
              title="This pick does not meet the current market, probability or price filters, so its tile is hidden from the grid below."
            >
              Outside your market filters
            </span>
          )}

        {isExpanded && (
          <BriefPanel
            model={model}
            marketSort={marketSort}
            onMarketSort={onMarketSort}
            onRequestDeepAnalysis={onRequestDeepAnalysis}
          />
        )}

        <MarketTileGrid
          model={model}
          pickLabel={pickLabel}
          marketChipsActive={marketChipsActive}
          onToggleMarket={onToggleMarket}
        />

        {analysisError && !isExpanded && (
          <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{analysisError}</span>
          </div>
        )}
        {deepAnalysis && !isExpanded && (
          <p className="text-xs text-slate-500">
            Match brief loaded — expand to read the full notes and market
            ladder.
          </p>
        )}
      </div>
    </article>
  );
}
