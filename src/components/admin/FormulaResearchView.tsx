import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DailySlateResponse, Fixture, MarketOption, SettlementStatus } from '../../types/fixtures.ts';
import { apiFetch } from '../../utils/api.ts';
import { evaluateMarketSettlement } from '../../utils/accaMath.ts';
import { fmtSignedPercent } from '../../utils/format.ts';
import { formatOddsValue } from '../../utils/oddsFormat.ts';
import { resolveMarketSelection } from '../../utils/marketSelection.ts';
import { useOddsFormat } from '../ui/OddsFormat.tsx';

interface QualifyingRow {
  fixtureId: string;
  match: string;
  competition: string;
  kickoff: string;
  selection: string;
  marketType: string;
  odds: number;
  pModel: number | null;
  pFair: number | null;
  edgePts: number | null;
  evPct: number | null;
  confidence: string;
  status: string;
  qualifies: boolean;
  reasons: string[];
  result: SettlementStatus;
  score: string;
}

function todayIsoLocal(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function pct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${(v * 100).toFixed(1)}%`;
}

function pp(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const n = v * 100;
  return `${n > 0 ? '+' : ''}${n.toFixed(1)} pp`;
}

function ev(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return fmtSignedPercent(v * 100, 1);
}

function kickoffLabel(fixture: Fixture): string {
  if (fixture.kickoffTimestamp) {
    return new Date(fixture.kickoffTimestamp).toLocaleString('en-GB', {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return fixture.kickoffTime || 'TBD';
}

function evaluateMarket(fixture: Fixture, market: MarketOption): QualifyingRow {
  const fw = market.framework;
  const sel = resolveMarketSelection(market, fixture);
  const pModel = fw?.pModel ?? market.fairProbability ?? null;
  const pFair = fw?.pFair ?? null;
  const edge = fw?.edge ?? (pModel != null && pFair != null ? pModel - pFair : null);
  const evVal = fw?.ev ?? (pModel != null && Number.isFinite(market.odds) ? pModel * market.odds - 1 : null);
  const confidence = fw?.confidence ?? 'Insufficient evidence';
  const status = fw?.status ?? 'NO_FRAMEWORK';

  const reasons: string[] = [];
  const positiveEdge = edge != null && edge > 0;
  const positiveEv = evVal != null && evVal > 0;
  const acceptableConfidence = confidence !== 'Insufficient evidence';
  const qualifiedPick = status === 'QUALIFIED';

  if (!qualifiedPick) reasons.push(status === 'NO_FRAMEWORK' ? 'No framework assessment' : `Not qualified (${status})`);
  if (!positiveEdge) reasons.push('Edge not positive');
  if (!positiveEv) reasons.push('EV not positive');
  if (!acceptableConfidence) reasons.push('Confidence insufficient');

  const qualifies = qualifiedPick && positiveEdge && positiveEv && acceptableConfidence;

  const result = evaluateMarketSettlement(fixture, market);
  const score =
    fixture.score?.home != null && fixture.score?.away != null
      ? `${fixture.score.home}-${fixture.score.away}`
      : '—';

  return {
    fixtureId: fixture.id,
    match: `${fixture.homeTeam} v ${fixture.awayTeam}`,
    competition: fixture.competition,
    kickoff: kickoffLabel(fixture),
    selection: sel.label || market.label,
    marketType: sel.marketType || market.marketType,
    odds: market.odds,
    pModel,
    pFair,
    edgePts: edge,
    evPct: evVal,
    confidence,
    status,
    qualifies,
    reasons,
    result,
    score,
  };
}

interface FormulaResearchViewProps {
  selectedDate?: string;
}

export function FormulaResearchView({ selectedDate }: FormulaResearchViewProps) {
  const format = useOddsFormat();
  const dateIso = selectedDate ?? todayIsoLocal();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fixtures, setFixtures] = useState<Fixture[]>([]);
  const [slateDate, setSlateDate] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const reqRef = useRef(0);

  const [requestedDate, setRequestedDate] = useState<string | null>(null);

  const load = useCallback(async (date: string) => {
    const req = ++reqRef.current;
    setRequestedDate(date);
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<DailySlateResponse>('/api/fixtures/today', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date }),
      });
      if (req !== reqRef.current) return; // stale response
      const returned = data.date ?? date;
      if (returned !== date) {
        console.warn('[FormulaResearch] date mismatch', { requested: date, returned });
        // Ignore mismatched response (stale cache / wrong payload).
        setError(`Server returned ${returned} for requested ${date}. Please refresh.`);
        setFixtures([]);
        setSlateDate(returned);
        return;
      }
      setFixtures(Array.isArray(data.fixtures) ? data.fixtures : []);
      setSlateDate(returned);
    } catch (err) {
      if (req !== reqRef.current) return;
      setError(err instanceof Error ? err.message : 'Could not load fixtures.');
      setFixtures([]);
      setSlateDate(date);
    } finally {
      if (req === reqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(dateIso);
  }, [dateIso, load]);

  const { qualifying, noPickMatches, totalAssessed, won, lost, pending } = useMemo(() => {
    const qualifying: QualifyingRow[] = [];
    let noPickMatches = 0;
    let totalAssessed = 0;

    for (const fixture of fixtures) {
      const markets = fixture.allMarkets ?? fixture.markets ?? [];
      const assessed = markets.filter((m) => m.framework);
      if (assessed.length > 0) totalAssessed += 1;

      const qRows = assessed
        .map((m) => evaluateMarket(fixture, m))
        .filter((r) => r.qualifies)
        .sort((a, b) => (b.evPct ?? -999) - (a.evPct ?? -999));

      // Keep top qualifying pick per market/selection; usually 1 per fixture.
      const seen = new Set<string>();
      for (const row of qRows) {
        const key = `${row.fixtureId}:${row.selection}`;
        if (seen.has(key)) continue;
        seen.add(key);
        qualifying.push(row);
      }

      const hasQualified = qRows.length > 0;
      if (!hasQualified) noPickMatches += 1;
    }

    qualifying.sort((a, b) => (b.evPct ?? -999) - (a.evPct ?? -999) || (b.edgePts ?? -999) - (a.edgePts ?? -999));
    const won = qualifying.filter((r) => r.result === 'Win' || r.result === 'Half Win').length;
    const lost = qualifying.filter((r) => r.result === 'Lost' || r.result === 'Half Loss').length;
    const pending = qualifying.filter((r) => r.result === 'Pending' || r.result === 'Live').length;
    return { qualifying, noPickMatches, totalAssessed, won, lost, pending };
  }, [fixtures]);

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Admin / Research</p>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">Formula Research</h1>
            <p className="mt-2 max-w-3xl text-sm text-slate-600">
              Pulls matches for a day and filters to picks that pass the universal formula:
              <span className="font-medium text-slate-800"> positive edge + positive EV + acceptable confidence</span>
              {' '}and a qualified Model pick. Confirm the same row/price in the Market board before acting.
            </p>
          </div>
          <div className="flex items-end gap-2">
            <div className="text-sm text-slate-700">
              <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Matchday (global)</span>
              <div className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-900">
                {dateIso}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void load(dateIso)}
              className="rounded-lg border border-emerald-700 bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
            >
              Refresh
            </button>
          </div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-5">
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Date</div>
            <div className="mt-1 text-sm font-semibold text-slate-900">{slateDate ?? dateIso}</div>
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">Qualifying picks</div>
            <div className="mt-1 text-sm font-semibold text-emerald-900">{qualifying.length}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Results (W/L/P)</div>
            <div className="mt-1 text-sm font-semibold text-slate-900">
              <span className="text-emerald-700">{won}W</span> / <span className="text-red-700">{lost}L</span> / <span className="text-slate-600">{pending}P</span>
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">No-pick matches</div>
            <div className="mt-1 text-sm font-semibold text-slate-900">{noPickMatches}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Assessed fixtures</div>
            <div className="mt-1 text-sm font-semibold text-slate-900">{totalAssessed} / {fixtures.length}</div>
          </div>
        </div>

        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span className="font-semibold">Decision rule:</span> BET only when Qualified Model Pick + Edge &gt; 0 + EV &gt; 0 + Confidence acceptable, then confirm the same price in the Market board. If there is “No model pick qualifies…”, treat as no-bet/read-only.
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Qualifying model picks</h2>
          <span className="text-xs text-slate-500">{loading ? 'Loading…' : `${qualifying.length} picks`}</span>
        </div>
        <table className="min-w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2">Match</th>
              <th className="px-3 py-2">Model pick</th>
              <th className="px-3 py-2 text-right">Price</th>
              <th className="px-3 py-2 text-right">Model</th>
              <th className="px-3 py-2 text-right">Market fair</th>
              <th className="px-3 py-2 text-right">Edge</th>
              <th className="px-3 py-2 text-right">EV</th>
              <th className="px-3 py-2">Confidence</th>
              <th className="px-3 py-2">Result</th>
              <th className="px-3 py-2">Decision</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {qualifying.length === 0 && !loading ? (
              <tr>
                <td colSpan={10} className="px-4 py-8 text-center text-sm text-slate-500">
                  No model pick qualifies for this matchday (no-bet/read-only).
                </td>
              </tr>
            ) : qualifying.map((row) => (
              <tr key={`${row.fixtureId}-${row.selection}-${row.marketType}`} className="align-top">
                <td className="px-3 py-2">
                  <div className="font-medium text-slate-900">{row.match}</div>
                  <div className="text-xs text-slate-500">{row.competition} · {row.kickoff}</div>
                  {row.score !== '—' && <div className="text-xs font-semibold text-slate-700">FT {row.score}</div>}
                </td>
                <td className="px-3 py-2">
                  <div className="font-medium text-slate-900">{row.selection}</div>
                  <div className="text-xs text-slate-500">{row.marketType}</div>
                </td>
                <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">{formatOddsValue(row.odds, format)}</td>
                <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">{pct(row.pModel)}</td>
                <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-500">{pct(row.pFair)}</td>
                <td className={`px-3 py-2 text-right font-mono tabular-nums font-semibold ${(row.edgePts ?? 0) > 0 ? 'text-emerald-700' : 'text-amber-700'}`}>{pp(row.edgePts)}</td>
                <td className={`px-3 py-2 text-right font-mono tabular-nums font-semibold ${(row.evPct ?? 0) > 0 ? 'text-emerald-700' : 'text-amber-700'}`}>{ev(row.evPct)}</td>
                <td className="px-3 py-2 text-slate-700">{row.confidence}</td>
                <td className="px-3 py-2">
                  <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                    row.result === 'Win' || row.result === 'Half Win' ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                    : row.result === 'Lost' || row.result === 'Half Loss' ? 'border-red-300 bg-red-50 text-red-700'
                    : row.result === 'Void' ? 'border-amber-300 bg-amber-50 text-amber-800'
                    : row.result === 'Live' ? 'border-sky-300 bg-sky-50 text-sky-700'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
                  }`}>
                    {row.result}
                  </span>
                </td>
                <td className="px-3 py-2">
                  <span className="inline-flex rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                    BET (eligible)
                  </span>
                  <div className="mt-1 text-[11px] text-slate-500">Confirm price in Market board</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="flex w-full items-center justify-between px-4 py-3 text-left"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-900">No-pick matches (read-only)</h2>
            <p className="text-xs text-slate-500">Matches where no market cleared the formula / model pick gate.</p>
          </div>
          <span className="text-xs font-semibold text-slate-600">{showAll ? 'Hide' : 'Show'} ({noPickMatches})</span>
        </button>
        {showAll && (
          <div className="border-t border-slate-200 px-4 py-3 text-sm text-slate-600">
            {noPickMatches === 0 ? (
              <p>Every assessed match has at least one qualifying pick.</p>
            ) : (
              <p>{noPickMatches} match(es) had no qualifying model pick for this date. Treat them as no-bet/read-only.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
