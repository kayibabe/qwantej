import type { ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleSlash,
  Clock3,
  MinusCircle,
} from 'lucide-react';
import { fmtFixed, fmtOdds, fmtPercent, fmtSignedPercent } from '../../utils/format.ts';
import {
  marketTypeFromLabel,
  splitLeadingMarketLabel,
} from '../../utils/marketLabelTone.ts';
import {
  CAUTIOUS_TITLE,
  CONFIDENCE_TITLE,
  EDGE_TITLE,
  EXPECTED_RETURN_TITLE,
  PLAIN_COPY,
} from '../../utils/plainCopy.ts';
import { angleTone, modelAdviceBoxTone } from '../../utils/uiTone.ts';
import type { TicketImpact, ValueVerdict } from '../../utils/valueVerdict.ts';
import { valueGateSummary } from '../../utils/valueVerdict.ts';
import { MarketLabelChip } from '../ui/MarketLabel.tsx';
import { SettlementLabel } from '../SettlementLabel.tsx';
import type { FixtureCardModel } from './fixtureShared.ts';
import { OddsMovementMini } from './OddsMovementMini.tsx';

interface ValueDecisionProps {
  model: FixtureCardModel;
  compact: boolean;
  action?: ReactNode;
}

const THEME: Record<
  ValueVerdict['state'],
  {
    surface: string;
    badge: string;
    label: string;
    icon: typeof CheckCircle2;
    iconColor: string;
  }
> = {
  value: {
    surface: 'border-emerald-200 border-l-emerald-500 bg-emerald-50/60',
    badge: 'border-emerald-300 bg-emerald-100 text-emerald-900',
    label: 'Recommended',
    icon: CheckCircle2,
    iconColor: 'text-emerald-600',
  },
  'no-value': {
    surface: 'border-amber-200 border-l-amber-500 bg-amber-50/60',
    badge: 'border-amber-300 bg-amber-100 text-amber-900',
    label: 'No bet',
    icon: AlertTriangle,
    iconColor: 'text-amber-600',
  },
  'no-model': {
    surface: 'border-slate-200 border-l-slate-400 bg-slate-50',
    badge: 'border-slate-300 bg-slate-100 text-slate-800',
    label: 'No rating',
    icon: MinusCircle,
    iconColor: 'text-slate-500',
  },
  'no-pick': {
    surface: 'border-slate-200 border-l-slate-400 bg-slate-50',
    badge: 'border-slate-300 bg-slate-100 text-slate-800',
    label: 'No market',
    icon: CircleSlash,
    iconColor: 'text-slate-500',
  },
  settled: {
    surface: 'border-slate-200 border-l-slate-400 bg-slate-50',
    badge: 'border-slate-300 bg-slate-100 text-slate-800',
    label: 'Archived',
    icon: Clock3,
    iconColor: 'text-slate-500',
  },
};

function ageLabel(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return 'Price age unknown';
  if (seconds < 60) return `${PLAIN_COPY.priceChecked} <1m ago`;
  if (seconds < 3600) return `${PLAIN_COPY.priceChecked} ${Math.round(seconds / 60)}m ago`;
  if (seconds < 86_400) {
    return `${PLAIN_COPY.priceChecked} ${Math.round(seconds / 3600)}h ago`;
  }
  return `${PLAIN_COPY.priceChecked} ${Math.round(seconds / 86_400)}d ago`;
}

function priceQualityLabel(quality: ValueVerdict['priceQuality']): string {
  switch (quality) {
    case 'prematch':
      return 'Pre-match price';
    case 'live':
      return 'Live price';
    default:
      return 'Price age unknown';
  }
}

function TicketImpactLine({ impact }: { impact: TicketImpact }) {
  const deltaEvPts =
    impact.combinedEv !== null && impact.beforeEv !== null
      ? (impact.combinedEv - impact.beforeEv) * 100
      : null;
  return (
    <div className="space-y-1 rounded-md border border-slate-200 bg-white/60 px-2 py-1.5 text-slate-600">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-semibold text-slate-700">
          {impact.inTicket ? 'This ticket' : PLAIN_COPY.whatIfAdded}
        </span>
        <span className="font-mono tabular-nums">{impact.legCount} legs</span>
        {impact.combinedEv !== null ? (
          <>
            <span className="text-slate-300">·</span>
            {impact.beforeEv !== null ? (
              <span
                className="font-mono tabular-nums text-slate-700"
                title="the ticket's expected return before and after this leg; the change is what this decision does."
              >
                Expected return {fmtSignedPercent(impact.beforeEv * 100, 1)} →{' '}
                {fmtSignedPercent(impact.combinedEv * 100, 1)}
              </span>
            ) : (
              <span
                className="font-mono tabular-nums text-slate-700"
                title="Independent-leg estimate; legs that depend on each other are flagged separately."
              >
                Expected return {fmtSignedPercent(impact.combinedEv * 100, 1)}
              </span>
            )}
            {deltaEvPts !== null && (
              <>
                <span className="text-slate-300">·</span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    deltaEvPts >= 0 ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                  title="Change in the ticket's expected return from adding this leg, in percentage points."
                >
                  Change {fmtFixed(deltaEvPts, 1, { sign: true, suffix: ' points' })}
                </span>
              </>
            )}
            <span className="text-slate-300">·</span>
            <span
              className="font-mono tabular-nums text-slate-700"
              title={CAUTIOUS_TITLE}
            >
              Cautious{' '}
              {fmtSignedPercent(
                impact.combinedEvStress === null
                  ? null
                  : impact.combinedEvStress * 100,
                1
              )}
            </span>
          </>
        ) : (
          <span>Expected return needs a rating on every leg</span>
        )}
      </div>
      {impact.correlations.map((warning) => (
        <span
          key={warning}
          className="inline-block rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-amber-800"
          title="Legs that depend on each other do not multiply cleanly, so the combined return overstates certainty."
        >
          {warning}
        </span>
      ))}
    </div>
  );
}

function KeyReadText({ note }: { note: string }) {
  const { label, rest, marketType } = splitLeadingMarketLabel(note);
  if (!marketType) return <span className="min-w-0 break-words">{note}</span>;
  return (
    <>
      <MarketLabelChip label={label} marketType={marketType} />
      {rest && <span className="min-w-0 break-words">{rest}</span>}
    </>
  );
}

/**
 * Price against the two anchors that explain a verdict: the minimum odds the
 * model needs (1 ÷ pModel) and the market's fair price (1 ÷ pFair). A price
 * left of the minimum cannot be a value bet, however large the edge over fair
 * looks.
 */
function BreakEvenBar({
  price,
  breakEven,
  fair,
}: {
  price: number;
  breakEven: number;
  fair: number | null;
}) {
  const values = fair === null ? [price, breakEven] : [price, breakEven, fair];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const position = (value: number) =>
    Math.min(98, Math.max(2, ((value - min) / span) * 100));
  const priceClears = price >= breakEven;
  return (
    <div className="space-y-1">
      <div className="relative h-1.5 rounded-full bg-slate-200" aria-hidden="true">
        {fair !== null && (
          <span
            className="absolute top-1/2 h-2.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded bg-sky-500"
            style={{ left: `${position(fair)}%` }}
          />
        )}
        <span
          className="absolute top-1/2 h-3 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded bg-amber-500"
          style={{ left: `${position(breakEven)}%` }}
        />
        <span
          className={`absolute top-1/2 h-3 w-1 -translate-x-1/2 -translate-y-1/2 rounded ${
            priceClears ? 'bg-emerald-600' : 'bg-slate-900'
          }`}
          style={{ left: `${position(price)}%` }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] tabular-nums text-slate-500">
        <span className="inline-flex items-center gap-1">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              priceClears ? 'bg-emerald-600' : 'bg-slate-900'
            }`}
          />
          {fmtOdds(price)} price
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
          {fmtOdds(breakEven)} minimum we’d need
        </span>
        {fair !== null && (
          <span className="inline-flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
            {fmtOdds(fair)} market fair
          </span>
        )}
      </div>
    </div>
  );
}

/** Both provider lines name the same bet: show it once, not twice. */
function sameAdvice(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const normalise = (value: string) =>
    value.trim().toLowerCase().replace(/\s+/g, ' ');
  return normalise(a) === normalise(b);
}

const isComboAdvice = (advice: string): boolean =>
  /\bcombo\b/i.test(advice) || /\band\b.+\bgoals?\b/i.test(advice);

/**
 * One decision surface per card: verdict, the one plain sentence that explains
 * it, the result kept separate, then the numbers on request. The engine's
 * precision is one tap away; the reader's answer is visible.
 */
export function ValueDecision({ model, compact, action }: ValueDecisionProps) {
  const {
    fixture,
    valueVerdict,
    angle,
    angleOutcome,
    coverOutcome,
    analystNote,
    noteBand,
    noteOutcome,
    modelAdviceOutcome,
    isExpanded,
    weeklyExposure,
    ticketImpact,
  } = model;
  const { numbers } = valueVerdict;
  const theme = THEME[valueVerdict.state];
  const Icon = theme.icon;
  const market = valueVerdict.market;
  const adviceTone = modelAdviceBoxTone(modelAdviceOutcome);
  const showSecondary = !compact || isExpanded;
  const hasModel = numbers.pModel !== null && numbers.pFair !== null;
  const price =
    market && Number.isFinite(market.odds) && market.odds > 1 ? market.odds : null;
  const breakEven = numbers.fairOdds;
  const extraReasons = valueVerdict.reasons.filter(
    (line) => line !== valueVerdict.reason
  );
  const isSettled = valueVerdict.state === 'settled';
  const sampleText =
    numbers.sampleHome !== null || numbers.sampleAway !== null
      ? numbers.sampleHome !== null &&
        numbers.sampleAway !== null &&
        numbers.sampleHome === numbers.sampleAway
        ? `Based on ${numbers.sampleHome} matches for each team`
        : `Based on ${numbers.sampleHome ?? '—'} home / ${
            numbers.sampleAway ?? '—'
          } away matches`
      : null;
  const showAdviceBox =
    Boolean(fixture.modelAdvice) &&
    !sameAdvice(analystNote, fixture.modelAdvice ?? null);

  return (
    <section
      aria-label={`Decision for ${fixture.homeTeam} versus ${fixture.awayTeam}`}
      className={`rounded-lg border border-l-2 px-3 py-2.5 text-xs leading-snug ${theme.surface}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <span
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-bold uppercase leading-none tracking-wide ${theme.badge}`}
            >
              <Icon className={`h-3 w-3 ${theme.iconColor}`} aria-hidden="true" />
              {theme.label}
            </span>
            {market && (
              <>
                {valueVerdict.state === 'no-value' && (
                  <span className="font-medium text-slate-600">We checked</span>
                )}
                <MarketLabelChip
                  label={market.label}
                  marketType={market.marketType}
                  className="min-w-0 break-words"
                />
                <span className="font-mono font-semibold tabular-nums text-slate-800">
                  @ {fmtOdds(market.odds)}
                </span>
              </>
            )}
            {angleOutcome && (
              <SettlementLabel
                status={angleOutcome}
                prefix={PLAIN_COPY.resultPrefix}
                past
              />
            )}
          </div>

          {hasModel ? (
            <div className="space-y-1">
              {price !== null &&
                breakEven !== null &&
                numbers.priceVsBreakEvenPct !== null && (
                  <p className="text-slate-700">
                    Price {fmtOdds(price)} is{' '}
                    <span
                      className={`font-semibold tabular-nums ${
                        numbers.priceVsBreakEvenPct >= 0
                          ? 'text-emerald-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {fmtFixed(Math.abs(numbers.priceVsBreakEvenPct), 1)}%{' '}
                      {numbers.priceVsBreakEvenPct >= 0 ? 'above' : 'below'}
                    </span>{' '}
                    the {fmtOdds(breakEven)} minimum odds we’d need.
                  </p>
                )}
              <details className="group">
                <summary className="cursor-pointer select-none text-xs font-medium text-slate-600 underline decoration-dotted underline-offset-2">
                  {PLAIN_COPY.showNumbers}
                </summary>
                <div className="mt-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono tabular-nums text-slate-700">
                    <span>
                      <span className="font-semibold text-slate-900">
                        {fmtPercent(numbers.pModel, 1)}
                      </span>{' '}
                      our rating
                    </span>
                    <span className="text-slate-300">·</span>
                    <span title="The bookmaker's chance with the margin removed.">
                      <span className="font-semibold text-slate-900">
                        {fmtPercent(numbers.pFair, 1)}
                      </span>{' '}
                      market fair
                    </span>
                    {numbers.impliedPct !== null && (
                      <>
                        <span className="text-slate-300">·</span>
                        <span title="The chance the quoted odds assume, before the margin is removed.">
                          <span className="font-semibold text-slate-900">
                            {fmtPercent(numbers.impliedPct, 1)}
                          </span>{' '}
                          odds imply
                        </span>
                      </>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono tabular-nums text-slate-700">
                    <span title={EDGE_TITLE}>
                      Edge over fair{' '}
                      {fmtFixed(numbers.edgePts, 1, { sign: true, suffix: ' pts' })}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span title="Our rating minus the chance the quoted odds assume. This is the comparison that sets expected return.">
                      Edge over the odds{' '}
                      {fmtFixed(numbers.edgeVsPricePts, 1, {
                        sign: true,
                        suffix: ' pts',
                      })}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span title={EXPECTED_RETURN_TITLE}>
                      Expected return{' '}
                      {fmtSignedPercent(
                        numbers.ev === null ? null : numbers.ev * 100,
                        1
                      )}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span title={CAUTIOUS_TITLE}>
                      Cautious{' '}
                      {fmtSignedPercent(
                        numbers.evStress === null ? null : numbers.evStress * 100,
                        1
                      )}
                    </span>
                  </div>
                  {price !== null && breakEven !== null && (
                    <BreakEvenBar
                      price={price}
                      breakEven={breakEven}
                      fair={numbers.fairBookOdds}
                    />
                  )}
                </div>
              </details>
            </div>
          ) : (
            <p className="text-slate-600">
              {valueVerdict.state === 'no-pick'
                ? 'No priced market is available, so there is nothing to rate.'
                : 'The book price is shown for context; we have no rating for this selection.'}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-600">
            {numbers.confidence && (
              <span
                className="rounded border border-slate-200 bg-white/80 px-1.5 py-0.5 font-semibold text-slate-700"
                title={CONFIDENCE_TITLE}
              >
                Confidence {numbers.confidence}
              </span>
            )}
            {sampleText && (
              <span title="Completed matches behind each team's rating.">
                {sampleText}
                {numbers.leagueMatches !== null
                  ? ` · ${numbers.leagueMatches} league matches`
                  : ''}
              </span>
            )}
            {isSettled ? (
              <span title="Frozen archive price from before kickoff.">
                Pre-match price · archived
              </span>
            ) : (
              <>
                <span title="How long ago the odds were last checked.">
                  {ageLabel(numbers.oddsAgeSeconds)}
                </span>
                <span>{priceQualityLabel(valueVerdict.priceQuality)}</span>
              </>
            )}
            {numbers.staked ? (
              <span className="rounded border border-slate-200 bg-white/80 px-1.5 py-0.5 font-semibold text-slate-700">
                Stake {fmtFixed(numbers.stakeUnits, 2)} units
                {weeklyExposure
                  ? ` · ${weeklyExposure.remainingUnits} of ${weeklyExposure.maxUnits} units left this week`
                  : ''}
              </span>
            ) : valueVerdict.state === 'value' ? (
              <span className="rounded border border-slate-200 bg-white/80 px-1.5 py-0.5 font-medium text-slate-600">
                No stake assigned
              </span>
            ) : null}
            {numbers.clvPct !== null && (
              <span
                className="rounded border border-slate-200 bg-white/80 px-1.5 py-0.5 font-semibold text-slate-700"
                title={`Price taken ${fmtOdds(market?.odds)} versus the closing price ${fmtOdds(
                  numbers.closingOdds
                )}. Positive means you got the better price.`}
              >
                Closing line {fmtSignedPercent(numbers.clvPct, 1)}
              </span>
            )}
          </div>

          {ticketImpact && <TicketImpactLine impact={ticketImpact} />}
          {market && model.fixture?.id && (
            <div className="mt-2">
              <OddsMovementMini
                fixtureId={model.fixture.id}
                marketId={market.id}
                currentOdds={market.odds}
                closingOdds={numbers.closingOdds}
              />
            </div>
          )}

          {valueVerdict.state === 'no-value' && valueVerdict.reason && (
            <div
              className="text-amber-900"
              title={`${valueGateSummary(valueVerdict)}${
                valueVerdict.reasons.length
                  ? ` · ${valueVerdict.reasons.join(' · ')}`
                  : ''
              }`}
            >
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="font-semibold">{valueVerdict.reason}</span>
                {extraReasons.length > 0 && (
                  <details className="text-amber-800">
                    <summary className="cursor-pointer select-none text-xs font-medium underline decoration-dotted underline-offset-2">
                      More reasons ({extraReasons.length})
                    </summary>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">
                      {extraReasons.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            </div>
          )}
          {valueVerdict.state === 'no-model' && valueVerdict.reason && (
            <p className="text-slate-600">{valueVerdict.reason}</p>
          )}
          {isSettled && (
            <p className="text-slate-600">{PLAIN_COPY.archivedSnapshot}</p>
          )}

          {showSecondary && angle?.cover && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-slate-200/70 pt-1.5 text-slate-600">
              <span className="font-semibold text-slate-700">
                More likely option
              </span>
              <MarketLabelChip
                label={angle.cover.label}
                marketType={angle.cover.marketType}
                className="min-w-0 break-words"
              />
              <span className="font-mono tabular-nums">
                @ {fmtOdds(angle.cover.odds)}
              </span>
              {coverOutcome && (
                <SettlementLabel
                  status={coverOutcome}
                  prefix={PLAIN_COPY.resultPrefix}
                  past
                />
              )}
              <span className="rounded border border-slate-200 bg-white/80 px-1.5 py-0.5 text-xs font-medium text-slate-600">
                {PLAIN_COPY.separateBet}
              </span>
            </div>
          )}

          {showSecondary && analystNote && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-slate-200/70 pt-1.5 text-slate-600">
              <span className="font-semibold text-slate-700">
                {noteOutcome ? 'Provider read' : 'Research read'}
              </span>
              {noteBand && (
                <span
                  className={`rounded border px-1.5 py-0.5 text-xs font-semibold ${angleTone(
                    noteBand
                  )}`}
                  title="The win-chance band of the market this line points at: High is 70% or more, Solid 52–70%, Moderate 38–52%, Speculative below 38%. It is not a quality score."
                >
                  Chance band {noteBand}
                </span>
              )}
              <KeyReadText note={analystNote} />
              {noteOutcome && (
                <SettlementLabel
                  status={noteOutcome}
                  prefix={PLAIN_COPY.resultPrefix}
                  past
                />
              )}
            </div>
          )}

          {showAdviceBox && fixture.modelAdvice && (
            <div
              className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border px-2 py-1.5 ${adviceTone.box}`}
              title="The data provider's own model favourite. It can be a combination rather than a single priced market."
            >
              <span className={`font-semibold ${adviceTone.label}`}>
                Provider model favours
              </span>
              <MarketLabelChip
                label={fixture.modelAdvice}
                marketType={marketTypeFromLabel(fixture.modelAdvice)}
                className="min-w-0 break-words"
              />
              {isComboAdvice(fixture.modelAdvice) && (
                <span
                  className="rounded border border-slate-300 bg-white/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-600"
                  title="Every part of the combination must win. The board may not price it as one bet."
                >
                  Combination
                </span>
              )}
              {modelAdviceOutcome && (
                <SettlementLabel
                  status={modelAdviceOutcome}
                  prefix={PLAIN_COPY.resultPrefix}
                  past
                />
              )}
            </div>
          )}
        </div>
        {action}
      </div>
    </section>
  );
}
