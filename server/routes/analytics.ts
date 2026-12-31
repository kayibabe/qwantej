import { Router } from 'express';
import type { Request, Response } from 'express';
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
  getSlateFilterPerformance,
  getTicketAnalytics,
  refreshAnalytics,
} from '../api.ts';

/** Express adapter for the shared pick-analytics API handler. */
export const analyticsRouter = Router();

analyticsRouter.post('/picks', async (req: Request, res: Response) => {
  const result = await getPickAnalytics(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/markets', async (req: Request, res: Response) => {
  const result = await getMarketAnalytics(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/slate-filters', async (req: Request, res: Response) => {
  const result = await getSlateFilterPerformance(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/hit-rate-screen', async (req: Request, res: Response) => {
  const result = await getHitRateScreen(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/locked-rules', async (req: Request, res: Response) => {
  const result = await getLockedRulesMonitorResult(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/acca-80-screen', async (req: Request, res: Response) => {
  const result = await getAcca80Screen(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/rulebook', async (req: Request, res: Response) => {
  const result = await getRulebookScreen(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/tickets', async (req: Request, res: Response) => {
  const result = await getTicketAnalytics(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/combination-roi', async (req: Request, res: Response) => {
  const result = await getCombinationRoi(req.body);
  res.status(result.status).json(result.body);
});

analyticsRouter.post('/grade-filter', async (req: Request, res: Response) => {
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

analyticsRouter.post('/roi-acca', async (req: Request, res: Response) => {
  const result = await buildRoiAccaTicket(req.body);
  res.status(result.status).json(result.body);
});
