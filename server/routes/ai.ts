import { Router } from 'express';
import type { Request, Response } from 'express';
import { buildAiAgentReport, getAiAccumulator, getAiBriefing, getAiPerformance } from '../api.ts';

/** Express adapter for the free AI analytics desk. */
export const aiRouter = Router();

aiRouter.post('/briefing', async (req: Request, res: Response) => {
  const result = await getAiBriefing(req.body);
  res.setHeader('Cache-Control', 'private, max-age=60');
  res.status(result.status).json(result.body);
});

aiRouter.post('/accumulator', async (req: Request, res: Response) => {
  const result = await getAiAccumulator(req.body);
  res.status(result.status).json(result.body);
});

aiRouter.get('/performance', async (req: Request, res: Response) => {
  const result = await getAiPerformance(req.query);
  res.status(result.status).json(result.body);
});

aiRouter.post('/agents/report', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as { dateIso?: string; legs?: unknown[] };
    const dateIso = typeof body.dateIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.dateIso)
      ? body.dateIso
      : new Date().toISOString().slice(0, 10);
    const legs = Array.isArray(body.legs) ? (body.legs as any[]) : [];
    const report = await buildAiAgentReport(dateIso, legs);
    res.status(200).json(report);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Could not build agent report.' });
  }
});
