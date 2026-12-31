import { useMemo, useState } from 'react';
import { ArrowRight, Star } from 'lucide-react';
import type { AccaLeg, Fixture, MarketOption } from '../../types/fixtures.ts';
import type { ScoredPickRow } from '../../utils/slateDesk.ts';
import { compareScoredPicks } from '../../utils/slateDesk.ts';
import { calculateTotalOdds } from '../../utils/accaMath.ts';
import { ticketPolicyFor } from '../../utils/marketPolicy.ts';
import { isPreMatchFixture } from '../../utils/priceQuality.ts';
import { fmtCount, fmtFixed, fmtOdds, fmtPercent, fmtSignedPercent } from '../../utils/format.ts';
import { formatOddsValue } from '../../utils/oddsFormat.ts';
import { OddsMovementMini } from '../fixtures/OddsMovementMini.tsx';
import { useOddsFormat } from '../ui/OddsFormat.tsx';
import { LIST_PAGE_SIZE, ShowMoreFooter } from '../ui/ShowMoreFooter.tsx';
import { FixtureMeta } from './deskShared.tsx';

interface TopPicksViewProps {
  rows: ScoredPickRow[];
  selectedLegs: AccaLeg[];
  onToggleMarket: (fixture: Fixture, market: MarketOption) => void;
  onOpenFixture?: (fixture: Fixture) => void;
  onOpenTicket: () => void;
  onClearLegs?: () => void;
}

type PickTier = 'top' | 'strong' | 'value' | 'lean';

interface RatedPick {
  row: ScoredPickRow;
  tier: PickTier;
  stars: number;
  label: string;
  reason: string;
}

const TIER_META: Record<
  PickTier,
  { label: string; stars: number; chip: string; star: string }
> = {
  top: {
    label: 'Top pick',
    stars: 5,
    chip: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    star: 'fill-amber-400 text-amber-400',
  },
  strong: {
    label: 'Strong',
    stars: 4,
    chip: 'border-sky-200 bg-sky-50 text-sky-900',
    star: 'fill-amber-400 text-amber-400',
  },
  value: {
    label: 'Value',
    stars: 3,
    chip: 'border-violet-200 bg-violet-50 text-violet-900',
    star: 'fill-amber-400 text-amber-400',
  },
  lean: {
    label: 'Lean',
    stars: 2,
    chip: 'border-slate-200 bg-slate-100 text-slate-700',
    star: 'fill-amber-300 text-amber-300',
  },
};

function ratePick(row: ScoredPickRow): RatedPick {
  const edge = row.edgePts ?? 0;
  const p = row.modelProbability ?? 0;
  const highConf = row.confidence === 'High';
  const medConf = row.confidence === 'Medium';

  let tier: PickTier;
  if (row.qualified && highConf && edge >= 5 && p >= 60) {
    tier = 'top';
  } else if (row.qualified && (highConf || (medConf && edge >= 4) || edge >= 5)) {
    tier = 'strong';
  } else if (row.qualified || edge >= 3) {
    tier = 'value';
  } else {
    tier = 'lean';
  }

  const meta = TIER_META[tier];
  const reason = buildReason(row, tier);
  return { row, tier, stars: meta.stars, label: meta.label, reason };
}

function buildReason(row: ScoredPickRow, tier: PickTier): string {
  const edge = row.edgePts ?? 0;
  const model = row.modelProbability;
  const book = row.bookProbability;
  const edgeText =
    edge > 0
      ? `${fmtFixed(edge, 1, { sign: true })} pts vs market fair`
      : 'no measured edge';

  const confidenceText =
    row.confidence === 'High'
      ? 'high confidence'
      : row.confidence === 'Medium'
        ? 'medium confidence'
        : 'lower confidence';

  const probText =
    model !== null && book !== null
      ? `Model ${fmtPercent(model, 1)} vs market fair ${fmtPercent(book, 1)} (${edgeText}).`
      : model !== null
        ? `Model win chance ${fmtPercent(model, 1)} (${edgeText}).`
        : `Edge ${edgeText}.`;

  const lead =
    tier === 'top'
      ? 'Best-rated pick on this slate.'
      : tier === 'strong'
        ? 'Strong value signal.'
        : tier === 'value'
          ? 'Positive value signal.'
          : 'Small edge — treat as a lean, not a banker.';

  const qualifier = row.qualified
    ? `Cleared our model checks (${confidenceText}).`
    : `Did not clear every model check (${confidenceText}), so size/stake carefully.`;

  // Prefer the market's own rationale when it adds information beyond the numbers.
  const rationale = row.market.rationale?.trim();
  const rationaleText =
    rationale && rationale.length > 10 ? ` ${rationale}` : '';

  return `${lead} ${probText} ${qualifier}${rationaleText}`;
}

function Stars({ count }: { count: number }) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`${count} out of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={`h-3.5 w-3.5 ${
            n <= count ? 'fill-amber-400 text-amber-400' : 'fill-slate-200 text-slate-200'
          }`}
          aria-hidden="true"
        />
      ))}
    </span>
  );
}

export function TopPicksView({
  rows,
  selectedLegs,
  onToggleMarket,
  onOpenFixture,
  onOpenTicket,
  onClearLegs,
}: TopPicksViewProps) {
  const format = useOddsFormat();
  const [visibleLimit, setVisibleLimit] = useState(LIST_PAGE_SIZE);
  const [tierFilter, setTierFilter] = useState<'all' | PickTier>('all');
  const [copied, setCopied] = useState(false);
  const [openMove, setOpenMove] = useState<string | null>(null);

  const rated = useMemo(() => {
    // Customer view: positive-edge picks only, ranked by strength.
    return rows
      .filter((row) => (row.edgePts ?? 0) > 0)
      .sort(compareScoredPicks)
      .map(ratePick);
  }, [rows]);

  const filtered = useMemo(
    () => (tierFilter === 'all' ? rated : rated.filter((p) => p.tier === tierFilter)),
    [rated, tierFilter]
  );

  const counts = useMemo(() => {
    const c = { all: rated.length, top: 0, strong: 0, value: 0, lean: 0 };
    for (const p of rated) c[p.tier] += 1;
    return c;
  }, [rated]);

  const selectedByFixture = useMemo(() => {
    const map = new Map<string, AccaLeg>();
    for (const leg of selectedLegs) map.set(leg.fixtureId, leg);
    return map;
  }, [selectedLegs]);

  const totalOdds = calculateTotalOdds(selectedLegs);
  const shown = filtered.slice(0, visibleLimit);

  const blockedReason = (row: ScoredPickRow): string | null => {
    if (!isPreMatchFixture(row.fixture)) {
      return 'This match has started, so its price can no longer be placed.';
    }
    const policy = ticketPolicyFor(row.market, row.fixture);
    if (!policy.allowInTicket) return policy.reason;
    return null;
  };

  const copyTopPicks = async () => {
    const lines = [
      'QwantEj Top Picks (snapshot)',
      ...filtered.slice(0, 10).map(({ row, label }, i) => {
        const edge = row.edgePts === null ? '' : ` | edge ${row.edgePts > 0 ? '+' : ''}${row.edgePts.toFixed(1)}pp`;
        return `${i + 1}. ${row.fixture.homeTeam} vs ${row.fixture.awayTeam} — ${row.selectionLabel} @ ${row.odds.toFixed(2)} [${label}]${edge}`;
      }),
      'Verify live odds before betting. 18+.',
    ];
    const text = lines.join('\n');
    try {
      if (navigator.share) {
        await navigator.share({ title: 'QwantEj Top Picks', text });
      } else {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch {}
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-emerald-950">Top picks for this matchday</p>
            <p className="mt-1 text-sm text-emerald-900/80">
              Ranked by model edge and confidence. Each pick shows the model win chance against the
              market fair price, plus a plain-language reason. Picks are evidence-led signals, not guarantees.
            </p>
          </div>
          <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800" title="Odds and model inputs are captured snapshots. Always confirm live odds before placing a bet.">
            Snapshot prices — verify before betting
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2" aria-label="Filter by rating">
        {([
          { id: 'all', label: `All (${counts.all})` },
          { id: 'top', label: `Top picks (${counts.top})` },
          { id: 'strong', label: `Strong (${counts.strong})` },
          { id: 'value', label: `Value (${counts.value})` },
          { id: 'lean', label: `Lean (${counts.lean})` },
        ] as const).map((opt) => (
          <button
            key={opt.id}
            type="button"
            aria-pressed={tierFilter === opt.id}
            onClick={() => { setTierFilter(opt.id); setVisibleLimit(LIST_PAGE_SIZE); }}
            className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              tierFilter === opt.id
                ? 'border-emerald-700 bg-emerald-700 text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {opt.label}
          </button>
        ))}
        <div className="ml-auto flex items-center gap-2">
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            {fmtCount(filtered.length)} shown
          </span>
          <button
            type="button"
            onClick={() => void copyTopPicks()}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            {copied ? 'Copied' : 'Share / copy picks'}
          </button>
        </div>
      </div>

      {shown.length === 0 ? (
        <p className="rounded-xl border border-slate-200 bg-white px-4 py-6 text-sm text-slate-500">
          No positive-edge picks match this rating filter.
        </p>
      ) : (
        <div className="grid gap-3">
          {shown.map(({ row, tier, stars, label, reason }) => {
            const meta = TIER_META[tier];
            const existing = selectedByFixture.get(row.fixtureId);
            const checked = existing?.marketId === row.market.id;
            const blocked = blockedReason(row);
            return (
              <article
                key={row.key}
                className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${meta.chip}`}>
                        {label}
                        <Stars count={stars} />
                      </span>
                      <span className="text-xs text-slate-500">{row.family}</span>
                      {row.qualified && (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                          Model-approved
                        </span>
                      )}
                      {typeof row.market.closingOdds === 'number' && row.market.closingOdds > 1 && Math.abs(((row.odds / row.market.closingOdds) - 1) * 100) >= 2 && (
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${row.odds > row.market.closingOdds ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                          {row.odds > row.market.closingOdds ? 'Beat close' : 'Moved against'}
                        </span>
                      )}
                    </div>
                    <div className="mt-2">
                      <FixtureMeta
                        kickoffTime={row.kickoffTime}
                        competition={row.fixture.competition}
                        score={row.score}
                        state={row.state}
                      />
                      {onOpenFixture ? (
                        <button
                          type="button"
                          onClick={() => onOpenFixture(row.fixture)}
                          className="mt-0.5 block text-left text-base font-semibold text-slate-900 underline-offset-2 hover:text-emerald-800 hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
                        >
                          {row.fixture.homeTeam} <span className="text-slate-400">v</span> {row.fixture.awayTeam}
                        </button>
                      ) : (
                        <p className="mt-0.5 text-base font-semibold text-slate-900">
                          {row.fixture.homeTeam} <span className="text-slate-400">v</span> {row.fixture.awayTeam}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    <p className="text-xs font-medium text-slate-500">Pick</p>
                    <p className="text-sm font-bold text-slate-900">{row.selectionLabel}</p>
                    <p className="mt-1 font-mono text-lg font-bold tabular-nums text-emerald-800">
                      @{formatOddsValue(row.odds, format)}
                    </p>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Metric label="Model win %" value={fmtPercent(row.modelProbability, 1)} />
                  <Metric label="Market fair %" value={fmtPercent(row.bookProbability, 1)} />
                  <Metric
                    label="Edge"
                    value={row.edgePts === null ? '—' : `${fmtFixed(row.edgePts, 1, { sign: true })} pts`}
                    tone={row.edgePts !== null && row.edgePts > 0 ? 'good' : 'neutral'}
                  />
                  <Metric
                    label="Confidence"
                    value={row.confidence === 'High' ? 'High' : row.confidence === 'Medium' ? 'Medium' : 'Low'}
                  />
                </div>
                {(() => {
                  const fairOdds = row.bookProbability && row.bookProbability > 0 ? 100 / row.bookProbability : null;
                  const close = row.market.closingOdds;
                  const clv = typeof close === 'number' && close > 1 ? Math.round((row.odds / close - 1) * 1000) / 10 : null;
                  if (!fairOdds && clv === null) return null;
                  return (
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                      {fairOdds && (
                        <span>Fair odds (no-vig): <span className="font-mono font-semibold tabular-nums text-slate-800">{fmtOdds(fairOdds)}</span></span>
                      )}
                      {fairOdds && (
                        <span>Price vs fair: <span className={`font-mono font-semibold tabular-nums ${row.odds >= fairOdds ? 'text-emerald-700' : 'text-amber-700'}`}>{row.odds >= fairOdds ? 'Above fair (value)' : 'Below fair'}</span></span>
                      )}
                      {clv !== null && (
                        <span>CLV vs close: <span className={`font-mono font-semibold tabular-nums ${clv > 0 ? 'text-emerald-700' : clv < 0 ? 'text-red-600' : 'text-slate-700'}`}>{fmtSignedPercent(clv, 1)} {clv > 0 ? '(beat close)' : clv < 0 ? '(lost to close)' : '(matched)'}</span></span>
                      )}
                    </div>
                  );
                })()}

                <p className="mt-3 text-sm leading-relaxed text-slate-700">
                  <span className="font-semibold text-slate-900">Why this pick: </span>
                  {reason}
                </p>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={blocked !== null}
                    onClick={() => onToggleMarket(row.fixture, row.market)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${
                      checked
                        ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                        : blocked
                          ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                          : 'border border-emerald-700 text-emerald-800 hover:bg-emerald-50'
                    }`}
                    title={blocked ?? (checked ? 'Remove from ticket' : 'Add to ticket')}
                  >
                    {checked ? 'In ticket' : 'Add to ticket'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setOpenMove((v) => (v === row.key ? null : row.key))}
                    className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
                  >
                    {openMove === row.key ? 'Hide movement' : 'Price movement'}
                  </button>
                  {blocked && <span className="text-xs text-slate-500">{blocked}</span>}
                  {existing && existing.marketId !== row.market.id && !blocked && (
                    <span className="text-xs text-amber-700">Will replace your current pick for this match.</span>
                  )}
                </div>
                {openMove === row.key && (
                  <div className="mt-3">
                    <OddsMovementMini fixtureId={row.fixtureId} marketId={row.market.id} currentOdds={row.odds} closingOdds={row.market.closingOdds ?? null} />
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <ShowMoreFooter
        shown={Math.min(visibleLimit, filtered.length)}
        total={filtered.length}
        noun="picks"
        onShowMore={() => setVisibleLimit((n) => n + LIST_PAGE_SIZE)}
        onShowAll={() => setVisibleLimit(filtered.length)}
      />

      {selectedLegs.length > 0 && (
        <div className="sticky bottom-3 z-20 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-white/95 px-4 py-3 shadow-lg backdrop-blur">
          <div className="flex flex-wrap items-center gap-2.5 text-sm">
            <span className="rounded-full bg-emerald-700 px-2 py-0.5 text-xs font-bold text-white">
              {selectedLegs.length}
            </span>
            <span className="font-semibold text-slate-800">
              {selectedLegs.length === 1 ? 'leg' : 'legs'} selected
            </span>
            <span className="text-slate-300" aria-hidden="true">•</span>
            <span className="font-mono tabular-nums text-slate-700">
              @{formatOddsValue(totalOdds, format)}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {onClearLegs && (
              <button
                type="button"
                onClick={onClearLegs}
                className="rounded-lg px-3 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={onOpenTicket}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800 cursor-pointer"
            >
              Review ticket
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Metric({
  label,
  value,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  tone?: 'neutral' | 'good';
}) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2">
      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${tone === 'good' ? 'text-emerald-700' : 'text-slate-900'}`}>
        {value}
      </p>
    </div>
  );
}

