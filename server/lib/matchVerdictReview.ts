import { promises as fs } from 'node:fs';
import path from 'node:path';
import { evaluateMarketSettlement, marketSettlementMetrics } from '../../src/utils/accaMath.ts';
import { readArchivedSlate } from './slateArchive.ts';
import { matchVerdictArchiveDir, readMatchVerdictArchive } from './matchVerdictArchive.ts';
import { updateJsonAtomic } from './atomicWrite.ts';

interface VerdictReview {
  fixtureId: string;
  marketId: string | null;
  action: string;
  settlement: string;
  label: string;
  reason: string;
  reviewedAt: string;
}

interface VerdictReviewFile {
  dateIso: string;
  updatedAt: string;
  reviews: VerdictReview[];
}

function reviewFile(dateIso: string): string {
  return path.join(matchVerdictArchiveDir(), `${dateIso}.reviews.json`);
}

export async function reviewSettledMatchVerdicts(dateIso: string, nowMs = Date.now()): Promise<number> {
  const archive = await readMatchVerdictArchive(dateIso);
  const slate = await readArchivedSlate(dateIso);
  if (!archive || !slate) return 0;
  const reviewedAt = new Date(nowMs).toISOString();
  const reviews: VerdictReview[] = [];

  for (const snapshot of archive.snapshots) {
    const verdict = snapshot.verdict;
    const top = verdict.topPick;
    if (!top) continue;
    const fixture = slate.fixtures.find((f) => f.id === snapshot.fixtureId);
    if (!fixture) continue;
    const market = [...(fixture.allMarkets ?? []), ...fixture.markets].find((m) => m.id === top.marketId);
    const settlement = evaluateMarketSettlement(fixture, market ?? { id: top.marketId, label: top.label, marketType: top.marketType as any });
    const metrics = marketSettlementMetrics(settlement, top.odds);
    if (metrics.settled === 0) continue;
    const reason =
      settlement === 'Win' ? 'Price/value held and outcome landed.'
      : settlement === 'Lost' ? (verdict.flags.some((f) => f.blocksAction) ? 'Lost despite/with blocking context; review flag impact.' : 'Outcome missed; review model-vs-market edge and variance.')
      : 'Voided/pushed.';
    reviews.push({ fixtureId: snapshot.fixtureId, marketId: top.marketId, action: verdict.action, settlement, label: top.label, reason, reviewedAt });
  }

  if (reviews.length === 0) return 0;
  await updateJsonAtomic<VerdictReviewFile>(reviewFile(dateIso), { dateIso, updatedAt: reviewedAt, reviews: [] }, (prev) => {
    const byKey = new Map((prev.reviews ?? []).map((r) => [`${r.fixtureId}:${r.marketId}:${r.action}`, r]));
    for (const r of reviews) byKey.set(`${r.fixtureId}:${r.marketId}:${r.action}`, r);
    return { dateIso, updatedAt: reviewedAt, reviews: [...byKey.values()] };
  });
  return reviews.length;
}
