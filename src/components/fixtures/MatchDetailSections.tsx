import type { ReactNode } from 'react';
import type {
  GoalDistributionBin,
  MatchDetailPackage,
  MatchIntelligenceSide,
  QualifiedPick,
  RefereeIntelligence,
} from '../../types/matchDetail.ts';
import type { CardsForecast } from '../../types/cards.ts';
import { isHiddenGoalSelectionKey } from '../../utils/marketSelection.ts';
import { tallySettlements } from '../../utils/accaMath.ts';
import { fmtFixed, fmtSignedPercent } from '../../utils/format.ts';
import { formatOddsValue } from '../../utils/oddsFormat.ts';
import { buildMarketBoardRowsFromDetail } from '../../utils/matchMarketBoard.ts';
import { SettlementLabel } from '../SettlementLabel.tsx';
import { RefereeDrilldown } from './RefereeDrilldown.tsx';
import { CardsForecastLine } from './CardsForecastLine.tsx';
import { FormGuide } from './FormGuide.tsx';
import { InfoHint } from '../ui/DataCard.tsx';
import { useOddsFormat } from '../ui/OddsFormat.tsx';
import { MatchMarketBoard } from './MatchMarketBoard.tsx';

/**
 * Decision-first, read-only sections for one packaged match.
 *
 * The order mirrors the bettor's questions: what is the model pick, what is
 * the evidence behind it, which market can I act on, and where did the numbers
 * come from. Every priced selection lives in one market board.
 */

function pct(value: number | null, digits = 1): string {
  return value === null || !Number.isFinite(value)
    ? '—'
    : `${(value * 100).toFixed(digits)}%`;
}

function points(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return fmtFixed(value, 1, { sign: true });
}

function formatTimestamp(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2 border-t border-slate-200 pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        {hint && <span className="text-xs text-slate-500">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

const TALLY_TONES = {
  won: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  lost: 'border-red-200 bg-red-50 text-red-700',
  voided: 'border-amber-200 bg-amber-50 text-amber-800',
  live: 'border-sky-200 bg-sky-50 text-sky-700',
  pending: 'border-slate-200 bg-slate-50 text-slate-600',
} as const;

/**
 * The top-of-modal answer: which selections the framework qualified, their
 * price and edge, and — once settled — how they finished. The tally is built
 * from the same visible pick list so hidden goal lines cannot make the count
 * disagree with the rows underneath.
 */
function DecisionSummary({ picks }: { picks: QualifiedPick[] }) {
  const format = useOddsFormat();
  const tally = tallySettlements(picks.map((pick) => pick.settlement));
  const showTally = tally.decided > 0 || tally.live > 0;
  const showSettlement = picks.some((pick) => pick.settlement !== 'Pending');

  if (picks.length === 0) {
    return (
      <section
        aria-label="Decision summary"
        className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-3"
      >
        <p className="text-sm text-slate-600">
          No model pick qualifies for this match. The market board below still
          shows every archived price and rating.
        </p>
      </section>
    );
  }

  const chips = (
    [
      ['won', tally.won],
      ['lost', tally.lost],
      ['voided', tally.voided],
      ['live', tally.live],
      ['pending', tally.pending],
    ] as const
  ).filter(([, count]) => count > 0);

  return (
    <section
      aria-label="Decision summary"
      className="space-y-2 rounded-xl border border-slate-300 bg-white px-3.5 py-3 shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="text-sm font-semibold text-slate-900">
          {picks.length === 1 ? 'Model pick' : 'Model picks'}
        </h3>
        {showTally && (
          <div
            role="group"
            aria-label="Model picks scored against the match result"
            className="flex flex-wrap items-center gap-1.5"
          >
            {chips.map(([key, count]) => (
              <span
                key={key}
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold tabular-nums ${TALLY_TONES[key]}`}
              >
                {count} {key === 'voided' ? 'void' : key}
              </span>
            ))}
          </div>
        )}
      </div>
      <ul className="space-y-2">
        {picks.map((pick) => (
          <li
            key={pick.marketId}
            className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <span className="text-sm font-semibold text-slate-900">
                  {pick.label}
                </span>
                <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-500">
                  {pick.marketType}
                </span>
                {pick.featuredSource && (
                  <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-800">
                    {pick.featuredSource}
                  </span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                <span>
                  Price{' '}
                  <strong className="font-mono tabular-nums text-slate-900">
                    {formatOddsValue(pick.odds, format)}
                  </strong>
                </span>
                <span>
                  Model{' '}
                  <strong className="font-mono tabular-nums text-slate-700">
                    {pct(pick.pModel)}
                  </strong>
                </span>
                <span>
                  Edge{' '}
                  <strong
                    className={`font-mono tabular-nums ${
                      (pick.edgePts ?? 0) > 0
                        ? 'text-emerald-700'
                        : 'text-slate-700'
                    }`}
                  >
                    {points(pick.edgePts)}
                  </strong>
                </span>
                {pick.ev !== null && (
                  <span>
                    EV{' '}
                    <strong
                      className={`font-mono tabular-nums ${
                        pick.ev > 0 ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {fmtSignedPercent(pick.ev * 100, 1)}
                    </strong>
                  </span>
                )}
                {pick.confidence && (
                  <span>
                    Confidence{' '}
                    <strong className="font-medium text-slate-700">
                      {pick.confidence === 'Insufficient evidence'
                        ? 'Insufficient'
                        : pick.confidence}
                    </strong>
                  </span>
                )}
              </div>
            </div>
            {showSettlement && (
              <SettlementLabel status={pick.settlement} past />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function formIsPresent(form: string | null | undefined): boolean {
  const value = form?.trim();
  return Boolean(value && value !== '—' && value !== '-');
}

function TeamReadCard({ side }: { side: MatchIntelligenceSide }) {
  const hasForm = formIsPresent(side.form);
  const metrics = [
    side.lambdaFor !== null && {
      label: 'Projected for',
      value: side.lambdaFor.toFixed(2),
    },
    side.opponentLambda !== null && {
      label: 'Projected against',
      value: side.opponentLambda.toFixed(2),
    },
    side.leaguePosition !== null && {
      label: 'Position',
      value: `#${side.leaguePosition}`,
    },
  ].filter(Boolean) as Array<{ label: string; value: string }>;
  const hasAnything = hasForm || side.rating !== null || metrics.length > 0;

  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-sm font-semibold text-slate-900">
          {side.team}
        </p>
        {side.rating !== null && (
          <span className="flex shrink-0 items-center">
            <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-sm font-bold tabular-nums text-emerald-800">
              {side.rating}
            </span>
            <InfoHint
              label="Form rating (0–100)"
              definition="Points won in recent matches as a share of the maximum possible (win 3, draw 1, loss 0). Each team is rated independently; it is not a win probability."
            />
          </span>
        )}
      </div>
      {hasForm && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
          <span className="font-semibold uppercase tracking-wide">Form</span>
          <FormGuide value={side.form} />
        </div>
      )}
      {metrics.length > 0 && (
        <dl className="mt-2 grid grid-cols-3 gap-2 border-t border-slate-100 pt-2 text-xs">
          {metrics.map((metric) => (
            <div key={metric.label}>
              <dt className="text-slate-500">{metric.label}</dt>
              <dd className="font-mono font-semibold tabular-nums text-slate-800">
                {metric.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {!hasAnything && (
        <p className="mt-2 text-xs leading-relaxed text-slate-500">
          No recent form or standings data was archived for this team.
        </p>
      )}
    </div>
  );
}

/**
 * Total-goals pmf with the cumulative over/under read underneath.
 *
 * The bars answer "exactly how many goals?", the line answers the question a
 * bettor actually asks: "more than k.5?". They sit on separate rows because
 * they need separate scales: sharing one 0–100% axis would shrink every bar to
 * a sliver, while normalising the bars and drawing an absolute-probability line
 * over them would compare two different units in one picture.
 */
function GoalBars({ bins }: { bins: GoalDistributionBin[] }) {
  if (bins.length === 0) return null;
  const shown = bins.slice(0, 8);
  const max = Math.max(...shown.map((bin) => bin.probability), 0.01);
  const columns = `repeat(${shown.length}, minmax(0, 1fr))`;

  const overAt = (k: number): number => {
    const cumulative = bins[k]?.cumulative;
    if (cumulative === undefined) return 0;
    return Math.min(1, Math.max(0, 1 - cumulative));
  };

  const overPoints = [
    '0,0',
    ...shown.map((bin, index) => {
      const x = ((index + 1) / shown.length) * 100;
      return `${x.toFixed(2)},${((1 - overAt(bin.goals)) * 100).toFixed(2)}`;
    }),
  ].join(' ');
  const underPoints = overPoints
    .split(' ')
    .map((point) => {
      const [x, y] = point.split(',');
      return `${x},${(100 - Number(y)).toFixed(2)}`;
    })
    .join(' ');

  const balanced = shown.reduce(
    (best, bin) =>
      Math.abs(overAt(bin.goals) - 0.5) < Math.abs(overAt(best.goals) - 0.5)
        ? bin
        : best,
    shown[0]
  );
  const balancedLine = balanced.goals + 0.5;
  const balancedOver = overAt(balanced.goals);
  const leansOver = balancedOver >= 0.5;
  const leanProbability = leansOver ? balancedOver : 1 - balancedOver;
  const likeliest = bins.reduce(
    (best, bin) => (bin.probability > best.probability ? bin : best),
    bins[0]
  );

  return (
    <div
      className="rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-3"
      role="group"
      aria-label="Total goals distribution with cumulative over and under lines"
    >
      <div className="grid items-end" style={{ gridTemplateColumns: columns }}>
        {shown.map((bin) => {
          const over = overAt(bin.goals);
          return (
            <div
              key={bin.goals}
              className="flex h-12 items-end px-[3px]"
              title={`${bin.goals} goals: ${pct(bin.probability)} · Over ${
                bin.goals + 0.5
              }: ${pct(over)} · Under ${bin.goals + 0.5}: ${pct(1 - over)}`}
            >
              <div
                className="w-full rounded-t bg-emerald-500/70"
                style={{
                  height: `${Math.max(2, (bin.probability / max) * 100)}%`,
                }}
              />
            </div>
          );
        })}
      </div>
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="mt-1 h-12 w-full"
        role="img"
        aria-label="Cumulative chance of over and under each goal line"
      >
        <line
          x1="0"
          y1="50"
          x2="100"
          y2="50"
          className="stroke-slate-300"
          strokeDasharray="3 3"
          vectorEffect="non-scaling-stroke"
        />
        <polyline
          points={underPoints}
          fill="none"
          className="stroke-slate-400"
          strokeWidth="1.5"
          strokeDasharray="4 3"
          vectorEffect="non-scaling-stroke"
        />
        <polyline
          points={overPoints}
          fill="none"
          stroke="#059669"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="grid" style={{ gridTemplateColumns: columns }}>
        {shown.map((bin) => (
          <span
            key={bin.goals}
            className="text-center font-mono text-[10px] text-slate-500"
          >
            {bin.goals}
          </span>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span
            className="h-2.5 w-2.5 rounded-sm bg-emerald-500/70"
            aria-hidden="true"
          />
          Exact goals
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="h-0.5 w-4 rounded bg-emerald-600"
            aria-hidden="true"
          />
          Over
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="w-4 border-t border-dashed border-slate-400"
            aria-hidden="true"
          />
          Under
        </span>
      </div>
      <p className="mt-2 rounded-md border border-emerald-100 bg-emerald-50/50 px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-700">
        <span className="font-semibold uppercase tracking-wide text-emerald-800">
          Our read
        </span>{' '}
        leans{' '}
        <strong className="font-semibold text-slate-900">
          {leansOver ? 'Over' : 'Under'} {balancedLine} goals
        </strong>{' '}
        at {pct(leanProbability)} ({leansOver ? 'Under' : 'Over'}{' '}
        {pct(1 - leanProbability)}). Most likely total:{' '}
        <strong className="font-semibold text-slate-900">
          {likeliest.goals} goals
        </strong>{' '}
        ({pct(likeliest.probability)}).
      </p>
      <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
        The line reads between bars: after 2, Over 2.5 is the chance of 3 or
        more goals and Under 2.5 the chance of 2 or fewer. The curves cross at
        50%, around the median total.
      </p>
    </div>
  );
}

function MatchRead({ detail }: { detail: MatchDetailPackage }) {
  const { intelligence, goals } = detail;
  const expectedTotal = goals?.lambdaTotal ?? intelligence?.lambdaTotal ?? null;

  const goalsNote =
    goals === null
      ? detail.provenance.sections.goals.reason ??
        'No goal markets or model projection are stored for this fixture.'
      : goals.distribution.length === 0
        ? 'No goal distribution is stored for this fixture, so there is no goal chart. Priced goal selections are in the market board.'
        : null;

  return (
    <Section
      title="Match read"
      hint={
        expectedTotal !== null
          ? `Form, ratings and goals · ${expectedTotal.toFixed(2)} expected goals`
          : 'Form, ratings and goals'
      }
    >
      {intelligence && (
        <div className="space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            {[intelligence.home, intelligence.away].map((side) => (
              <TeamReadCard key={side.team} side={side} />
            ))}
          </div>
          <p className="text-xs leading-relaxed text-slate-500">
            {intelligence.note}
          </p>
        </div>
      )}
      <div className="space-y-1.5 pt-1">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Total goals
        </h4>
        {goals && goals.distribution.length > 0 ? (
          <GoalBars bins={goals.distribution} />
        ) : (
          <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-500">
            {goalsNote}
          </p>
        )}
      </div>
    </Section>
  );
}

function RefereeSection({
  referee,
  cards,
}: {
  referee: RefereeIntelligence | null;
  cards: CardsForecast | null;
}) {
  if (!referee && !cards) return null;

  const hint = referee
    ? `${referee.name} · ${referee.coverage === 'history' ? 'archived record' : 'name only'}`
    : cards
      ? `${cards.expectedCards.toFixed(1)} expected cards`
      : undefined;

  return (
    <details className="group border-t border-slate-200 pt-3">
      <summary className="flex cursor-pointer list-none flex-wrap items-baseline justify-between gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 [&::-webkit-details-marker]:hidden">
        <span className="text-sm font-semibold text-slate-900">
          Referee &amp; cards
        </span>
        <span className="text-xs text-slate-500">{hint}</span>
      </summary>
      <div className="mt-2 space-y-2">
        {referee ? (
          <div className="space-y-2">
            <RefereeDrilldown
              name={referee.name}
              matches={referee.matches}
              cardsPerMatch={referee.cardsPerMatch}
              expectedCards={referee.expectedCards}
              note={referee.note}
            />
            <p className="text-xs leading-relaxed text-slate-500">
              Open the referee&apos;s record for every archived match, or read
              the priced card selections in the market board below.
            </p>
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            The feed has not named a referee for this fixture. Card
            probabilities below use the competition and team archive instead.
          </p>
        )}
        {cards && <CardsForecastLine forecast={cards} />}
      </div>
    </details>
  );
}

function ProvenanceFooter({ detail }: { detail: MatchDetailPackage }) {
  const { provenance } = detail;
  const pricedAt = formatTimestamp(provenance.pricedAt);
  const capturedAt = formatTimestamp(provenance.capturedAt);
  const missing = Object.entries(provenance.sections)
    .filter(([, value]) => !value.available)
    .map(([key, value]) => `${key}: ${value.reason ?? 'not available'}`);

  return (
    <details className="border-t border-slate-200 pt-3 text-xs text-slate-500">
      <summary className="cursor-pointer select-none font-medium text-slate-600">
        Where these numbers come from
      </summary>
      <div className="mt-2 space-y-1">
        <p>
          Strategy {provenance.strategy}
          {provenance.modelVersion ? ` · model ${provenance.modelVersion}` : ''}
          {provenance.frameworkVersion ? ` · framework ${provenance.frameworkVersion}` : ''}
          {provenance.priceQuality ? ` · price ${provenance.priceQuality}` : ''}
        </p>
        {pricedAt && <p>Prices captured {pricedAt}.</p>}
        {capturedAt && <p>Matchday archived {capturedAt}.</p>}
        {missing.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-4">
            {missing.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

export interface MatchDetailSectionsProps {
  detail: MatchDetailPackage;
  /**
   * Host-supplied market board. The matchday dialog supplies the interactive
   * board with ticket actions; saved/archived views can supply their own
   * personal-pick board. Omitted builds a read-only board from the package.
   */
  marketBoard?: ReactNode;
}

export function MatchDetailSections({
  detail,
  marketBoard,
}: MatchDetailSectionsProps) {
  const visiblePicks = detail.picks.filter(
    (pick) => !isHiddenGoalSelectionKey(pick.selectionKey)
  );
  const board =
    marketBoard ?? (
      <MatchMarketBoard
        rows={buildMarketBoardRowsFromDetail(detail)}
        marginPct={detail.odds?.marginPct ?? null}
        benchmarkBook={detail.odds?.benchmarkBook ?? null}
        emptyMessage="No priced markets are archived for this match."
      />
    );

  return (
    <div className="space-y-4">
      <DecisionSummary picks={visiblePicks} />
      <MatchRead detail={detail} />
      <RefereeSection referee={detail.referee} cards={detail.cards ?? null} />
      {board}
      <ProvenanceFooter detail={detail} />
    </div>
  );
}
