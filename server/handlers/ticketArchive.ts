import type { SavedTicket } from '../../src/types/fixtures.ts';
import { isValidBackupTicket } from '../../src/utils/ticketBackup.ts';
import {
  deleteSavedTicketFromArchive,
  mergeSavedTicketArchive,
  readSavedTicketArchive,
  type SavedTicketArchiveFile,
} from '../lib/savedTicketArchive.ts';
import { fail, ok, type ApiResult, type ErrorBody } from './shared.ts';

const MAX_TICKETS_PER_REQUEST = 5000;
const MAX_TICKET_ID_LENGTH = 200;

export type TicketArchiveResponse = SavedTicketArchiveFile & {
  added?: number;
  updated?: number;
  skipped?: number;
  deleted?: boolean;
};

export function createTicketArchiveHandlers() {
  async function getTicketArchive(): Promise<
    ApiResult<TicketArchiveResponse | ErrorBody>
  > {
    try {
      return ok(await readSavedTicketArchive());
    } catch (error) {
      console.error('Error reading saved-ticket archive:', error);
      return fail(500, 'Could not read the saved-ticket archive.');
    }
  }

  async function putTicketArchive(
    body: unknown
  ): Promise<ApiResult<TicketArchiveResponse | ErrorBody>> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return fail(400, 'Expected a JSON object with a tickets array.');
    }
    const rawTickets = (body as { tickets?: unknown }).tickets;
    if (!Array.isArray(rawTickets)) {
      return fail(400, 'Expected a tickets array.');
    }
    if (rawTickets.length > MAX_TICKETS_PER_REQUEST) {
      return fail(
        400,
        `A single backup cannot contain more than ${MAX_TICKETS_PER_REQUEST} tickets.`
      );
    }

    const tickets: SavedTicket[] = [];
    for (const item of rawTickets) {
      if (!isValidBackupTicket(item)) {
        return fail(400, 'The backup contains an invalid saved ticket.');
      }
      tickets.push(item);
    }

    try {
      const result = await mergeSavedTicketArchive(tickets);
      return ok({
        ...result.archive,
        added: result.added,
        updated: result.updated,
        skipped: result.skipped,
      });
    } catch (error) {
      console.error('Error updating saved-ticket archive:', error);
      return fail(500, 'Could not update the saved-ticket archive.');
    }
  }

  async function deleteTicketArchive(
    ticketId: string
  ): Promise<ApiResult<TicketArchiveResponse | ErrorBody>> {
    const id = typeof ticketId === 'string' ? ticketId.trim() : '';
    if (!id || id.length > MAX_TICKET_ID_LENGTH) {
      return fail(400, 'Invalid saved ticket id.');
    }

    try {
      const result = await deleteSavedTicketFromArchive(id);
      return ok({ ...result.archive, deleted: result.deleted });
    } catch (error) {
      console.error('Error deleting saved ticket from archive:', error);
      return fail(500, 'Could not delete the saved ticket from the archive.');
    }
  }

  return { getTicketArchive, putTicketArchive, deleteTicketArchive };
}
