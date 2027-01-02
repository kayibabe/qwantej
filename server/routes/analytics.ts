import { Router } from 'express';
import type { Request, Response } from 'express';
import { requireAdmin, requireAuth, requirePlan } from '../lib/auth.ts';
import {
  buildRoiAccaTicket,
  getAcca80Screen,
  getCombinationRoi,
  getGradeFilter,
  getHitRateScreen,
  getLockedRulesMonitorResult,
  getMarketAnalytics,
  getPickAnalytics,
  getPositiveReadMatches,
  getQualifiedPicks,
  getRoiRegistry,
  getRulebookScreen,
  getRulebookResearch,
  saveRulebookResearchSnapshot,
  reviewRulebookResearchPromotion,
  getSlateFilterPerformance,
  getTicketAnalytics,
  refreshAnalytics,
} from '../api.ts';

/** Express adapter for the shared pick-analytics API handler. */
export const analyticsRouter = Router();

// Every analytics endpoint needs a signed-in account; the Pro screens
// additionally require Pro. Core analytics (picks, refresh, positive reads)
// stays available on Free.
analyticsRouter.use(requireAuth);

analyticsRouter.post('/picks', async (req: Request, res: Response) => {
  const result = await getPickAnalytics(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/markets', requirePlan('pro'), async (req: Request, res: Response) => {
  const result = await getMarketAnalytics(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/slate-filters', requirePlan('pro'), async (req: Request, res: Response) => {
  const result = await getSlateFilterPerformance(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/hit-rate-screen', requirePlan('pro'), async (req: Request, res: Response) => {
  const result = await getHitRateScreen(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/locked-rules', requirePlan('pro'), async (req: Request, res: Response) => {
  const result = await getLockedRulesMonitorResult(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/acca-80-screen', requirePlan('pro'), async (req: Request, res: Response) => {
  const result = await getAcca80Screen(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/rulebook', requirePlan('pro'), async (req: Request, res: Response) => {
  const result = await getRulebookScreen(req.body);
  res.status(result.status).json(result.body);
});

// Admin-only shadow copy of the Picks page. Kept behind admin auth so daily
// users never see experimental gates or the forward shadow ledger.
analyticsRouter.post('/rulebook-research', requireAdmin, async (req: Request, res: Response) => {
  const result = await getRulebookResearch(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/rulebook-research/snapshot', requireAdmin, async (req: Request, res: Response) => {
  const result = await saveRulebookResearchSnapshot(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/rulebook-research/review', requireAdmin, async (req: Request, res: Response) => {
  const result = await reviewRulebookResearchPromotion(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/tickets', requirePlan('pro'), async (req: Request, res: Response) => {
  const result = await getTicketAnalytics(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/combination-roi', requirePlan('pro'), async (req: Request, res: Response) => {
  const result = await getCombinationRoi(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/grade-filter', requirePlan('pro'), async (req: Request, res: Response) => {
  const result = await getGradeFilter(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/positive-read-matches', async (req: Request, res: Response) => {
  const result = await getPositiveReadMatches(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/refresh', async (req: Request, res: Response) => {
  const result = await refreshAnalytics(req.body ?? {});
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/roi-registry', async (req: Request, res: Response) => {
  const result = await getRoiRegistry(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/qualified-picks', async (req: Request, res: Response) => {
  const result = await getQualifiedPicks(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/roi-acca', requirePlan('pro'), async (req: Request, res: Response) => {
  const result = await buildRoiAccaTicket(req.body);
  res.status(result.status).json(result.body);
});
