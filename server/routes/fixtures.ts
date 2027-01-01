import { Router } from 'express';
import { getOddsMovement } from '../lib/oddsSnapshots.ts';
import type { Request, Response } from 'express';
import {
  analyzeFixture,
  getMatchDetail,
  getMatchVerdictNarrative,
  getPickRecords,
  getPublicTodayFixtures,
  getRefereeDetail,
  getTodayFixtures,
  refreshResults,
  PUBLIC_SLATE_CACHE_CONTROL,
  SLATE_CACHE_CONTROL,
} from '../api.ts';

export {
  DEFAULT_MAX_LEGS,
  DEFAULT_TARGET_ODDS,
  MAX_LEG_LIMIT,
  MAX_TARGET_ODDS,
  MIN_TARGET_ODDS,
  toPublicFixture,
  parseMatchDetailRequest,
  parseMaxLegs,
  parseRefereeDetailRequest,
  parseResultFixtureIds,
  parseTargetOdds,
} from '../api.ts';
export type { MatchDetailRequest } from '../api.ts';

/** Express adapter for the shared fixture API handlers. */
export const fixturesRouter = Router();

fixturesRouter.get('/public/today', async (_req: Request, res: Response) => {
  const result = await getPublicTodayFixtures();
  res.setHeader('Cache-Control', PUBLIC_SLATE_CACHE_CONTROL);
  res.status(result.status).json(result.body);
});

fixturesRouter.post('/today', async (req: Request, res: Response) => {
  const result = await getTodayFixtures(req.body);
  res.setHeader('Cache-Control', SLATE_CACHE_CONTROL);
  res.status(result.status).json(result.body);
});

fixturesRouter.post('/detail', async (req: Request, res: Response) => {
  const result = await getMatchDetail(req.body);
  res.status(result.status).json(result.body);
});

fixturesRouter.post('/detail/narrative', async (req: Request, res: Response) => {
  const result = await getMatchVerdictNarrative(req.body);
  res.status(result.status).json(result.body);
});

fixturesRouter.post('/referees/detail', async (req: Request, res: Response) => {
  const result = await getRefereeDetail(req.body);
  res.status(result.status).json(result.body);
});

fixturesRouter.post('/results', async (req: Request, res: Response) => {
  const result = await refreshResults(req.body);
  res.status(result.status).json(result.body);
});

fixturesRouter.post('/analyze', async (req: Request, res: Response) => {
  const result = await analyzeFixture(req.body);
  res.status(result.status).json(result.body);
});

fixturesRouter.post('/pick-records', async (req: Request, res: Response) => {
  const result = await getPickRecords(req.body);
  res.status(result.status).json(result.body);
});

fixturesRouter.get('/odds-movement', async (req: Request, res: Response) => {
  const fixtureId = String(req.query.fixtureId || '');
  const marketId = String(req.query.marketId || '');
  if (!fixtureId || !marketId) {
    res.status(400).json({ error: 'fixtureId and marketId are required.' });
    return;
  }
  try {
    const points = getOddsMovement(fixtureId, marketId, 30);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ fixtureId, marketId, points });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'Failed to load odds movement.' });
  }
});
