import { Router } from 'express';
import type { Request, Response } from 'express';
import {
  deleteTicketArchive,
  getTicketArchive,
  putTicketArchive,
} from '../api.ts';

/** Server mirror of the local saved-ticket archive. */
export const ticketsRouter = Router();

ticketsRouter.get('/archive', async (_req: Request, res: Response) => {
  const result = await getTicketArchive();
  res.setHeader('Cache-Control', 'no-store');
  res.status(result.status).json(result.body);
});

ticketsRouter.put('/archive', async (req: Request, res: Response) => {
  const result = await putTicketArchive(req.body);
  res.setHeader('Cache-Control', 'no-store');
  res.status(result.status).json(result.body);
});

ticketsRouter.delete('/archive/:id', async (req: Request, res: Response) => {
  const result = await deleteTicketArchive(req.params.id);
  res.setHeader('Cache-Control', 'no-store');
  res.status(result.status).json(result.body);
});
