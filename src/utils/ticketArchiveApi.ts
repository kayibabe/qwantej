import type { SavedTicket } from '../types/fixtures.ts';
import { apiFetch, type ApiDependencies } from './api.ts';
import { isValidBackupTicket } from './ticketBackup.ts';

const ARCHIVE_PATH = '/api/tickets/archive';

export interface TicketArchiveResponse {
  tickets: SavedTicket[];
  updatedAt: string | null;
  added?: number;
  updated?: number;
  skipped?: number;
  deleted?: boolean;
}

function numberField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Validates the server archive envelope rather than trusting arbitrary JSON. */
export function parseTicketArchiveResponse(data: unknown): TicketArchiveResponse {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('The server returned an invalid saved-ticket archive.');
  }
  const source = data as Record<string, unknown>;
  if (!Array.isArray(source.tickets)) {
    throw new Error('The server returned an invalid saved-ticket archive.');
  }

  const tickets: SavedTicket[] = [];
  for (const item of source.tickets) {
    if (isValidBackupTicket(item)) tickets.push(item);
  }

  return {
    tickets,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : null,
    added: numberField(source.added),
    updated: numberField(source.updated),
    skipped: numberField(source.skipped),
    deleted: typeof source.deleted === 'boolean' ? source.deleted : undefined,
  };
}

/** Server-side archive snapshot for the single local profile. */
export async function fetchTicketArchive(
  deps?: ApiDependencies
): Promise<TicketArchiveResponse> {
  const data = await apiFetch<unknown>(ARCHIVE_PATH, undefined, deps);
  return parseTicketArchiveResponse(data);
}

/** Merge local tickets into the server archive; never removes server tickets. */
export async function pushTicketArchive(
  tickets: readonly SavedTicket[],
  deps?: ApiDependencies
): Promise<TicketArchiveResponse> {
  const data = await apiFetch<unknown>(
    ARCHIVE_PATH,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tickets }),
    },
    deps
  );
  return parseTicketArchiveResponse(data);
}

/** Remove one explicitly deleted ticket from the server archive. */
export async function deleteTicketFromArchive(
  ticketId: string,
  deps?: ApiDependencies
): Promise<TicketArchiveResponse> {
  const data = await apiFetch<unknown>(
    `${ARCHIVE_PATH}/${encodeURIComponent(ticketId)}`,
    { method: 'DELETE' },
    deps
  );
  return parseTicketArchiveResponse(data);
}
