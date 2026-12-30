import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SavedTicket } from '../../src/types/fixtures.ts';
import {
  isValidBackupTicket,
  mergeTicketArchives,
} from '../../src/utils/ticketBackup.ts';
import { updateJsonAtomic } from './atomicWrite.ts';

/**
 * Durable server-side mirror of the local saved-ticket archive.
 *
 * The browser remains the primary store (one localStorage key per slip), but
 * this JSON file keeps a copy for another browser/device or a wiped profile.
 * Every write merges instead of replacing, and deletes are explicit, so one
 * tab or device pushing its local archive cannot erase another's slips.
 */
export interface SavedTicketArchiveFile {
  version: 1;
  updatedAt: string | null;
  tickets: SavedTicket[];
}

export interface SavedTicketArchiveMergeResult {
  archive: SavedTicketArchiveFile;
  added: number;
  updated: number;
  skipped: number;
}

function archiveFile(): string {
  if (process.env.QWANTEJ_SAVED_TICKETS_FILE) {
    return process.env.QWANTEJ_SAVED_TICKETS_FILE;
  }
  const dir =
    process.env.QWANTEJ_SAVED_TICKETS_DIR ??
    path.join(process.cwd(), 'data', 'tickets');
  return path.join(dir, 'saved-tickets.json');
}

function emptyArchive(): SavedTicketArchiveFile {
  return { version: 1, updatedAt: null, tickets: [] };
}

function normalizeArchive(value: unknown): SavedTicketArchiveFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The saved-ticket archive file is malformed.');
  }
  const source = value as { updatedAt?: unknown; tickets?: unknown };
  if (!Array.isArray(source.tickets)) {
    throw new Error('The saved-ticket archive file has no tickets list.');
  }
  return {
    version: 1,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : null,
    tickets: source.tickets.filter(isValidBackupTicket),
  };
}

export async function readSavedTicketArchive(): Promise<SavedTicketArchiveFile> {
  const target = archiveFile();
  try {
    const raw = await fs.readFile(target, 'utf8');
    return normalizeArchive(JSON.parse(raw) as unknown);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptyArchive();
    }
    throw error;
  }
}

export async function mergeSavedTicketArchive(
  incoming: readonly SavedTicket[]
): Promise<SavedTicketArchiveMergeResult> {
  let counts = { added: 0, updated: 0, skipped: 0 };
  const archive = await updateJsonAtomic<SavedTicketArchiveFile>(
    archiveFile(),
    emptyArchive(),
    (current) => {
      const existing = normalizeArchive(current);
      const merged = mergeTicketArchives(existing.tickets, incoming);
      counts = {
        added: merged.added,
        updated: merged.updated,
        skipped: merged.skipped,
      };
      return {
        version: 1,
        updatedAt: new Date().toISOString(),
        tickets: merged.tickets,
      };
    }
  );
  return { archive, ...counts };
}

export async function deleteSavedTicketFromArchive(
  ticketId: string
): Promise<{ archive: SavedTicketArchiveFile; deleted: boolean }> {
  let deleted = false;
  const archive = await updateJsonAtomic<SavedTicketArchiveFile>(
    archiveFile(),
    emptyArchive(),
    (current) => {
      const existing = normalizeArchive(current);
      const tickets = existing.tickets.filter((ticket) => ticket.id !== ticketId);
      deleted = tickets.length !== existing.tickets.length;
      return {
        version: 1,
        updatedAt: new Date().toISOString(),
        tickets,
      };
    }
  );
  return { archive, deleted };
}
