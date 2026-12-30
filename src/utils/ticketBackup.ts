import type { SavedTicket } from '../types/fixtures.ts';
import { findDuplicateTicket } from './ticketIdentity.ts';

/**
 * Saved-ticket backup and merge rules.
 *
 * The same rules run in the browser (file import, server sync) and on the
 * server (archive upsert), so a backup restored on another browser and a
 * server archive never disagree about which copies belong in the collection.
 */
export const TICKET_BACKUP_FORMAT = 'qwantej-saved-tickets';
export const TICKET_BACKUP_VERSION = 1;

export interface TicketBackupFile {
  format: typeof TICKET_BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  tickets: SavedTicket[];
}

export interface TicketMergeResult {
  /** Newest-first archive after merging incoming tickets into the base. */
  tickets: SavedTicket[];
  added: number;
  updated: number;
  /** Duplicate ids, same-bet records under another id, and stale copies. */
  skipped: number;
}

export interface ParsedTicketBackup {
  tickets: SavedTicket[];
  /** Entries in the file that were not valid saved tickets. */
  rejectedCount: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Strict enough for server input, loose enough for every saved-ticket build. */
export function isValidBackupTicket(value: unknown): value is SavedTicket {
  if (!isRecord(value)) return false;
  if (typeof value.id !== 'string') return false;
  const id = value.id.trim();
  if (!id || id.length > 200) return false;
  if (typeof value.name !== 'string') return false;
  if (typeof value.createdAt !== 'string') return false;
  if (typeof value.date !== 'string') return false;
  if (typeof value.stake !== 'number' || !Number.isFinite(value.stake)) return false;
  if (typeof value.totalOdds !== 'number' || !Number.isFinite(value.totalOdds)) {
    return false;
  }
  if (!Array.isArray(value.legs)) return false;
  if (value.updatedAt !== undefined && typeof value.updatedAt !== 'string') {
    return false;
  }
  return true;
}

/** Deterministic JSON so property order cannot decide a merge winner. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(',')}]`;
  }
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function ticketTime(ticket: SavedTicket): number {
  const raw = ticket.updatedAt ?? ticket.createdAt;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function createdAtMs(ticket: SavedTicket): number {
  const parsed = Date.parse(ticket.createdAt);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function sortNewestFirst(tickets: SavedTicket[]): SavedTicket[] {
  return [...tickets].sort((a, b) => createdAtMs(b) - createdAtMs(a));
}

/**
 * True when `incoming` should replace `existing` for the same ticket id.
 * Newer `updatedAt` wins; equal timestamps fall back to a deterministic
 * content order so every browser and the server converge on one copy.
 */
function incomingWins(incoming: SavedTicket, existing: SavedTicket): boolean {
  const incomingTime = ticketTime(incoming);
  const existingTime = ticketTime(existing);
  if (incomingTime !== existingTime) return incomingTime > existingTime;
  return stableJson(incoming) > stableJson(existing);
}

/** Merge incoming tickets into a base archive without dropping either side. */
export function mergeTicketArchives(
  base: readonly SavedTicket[],
  incoming: readonly SavedTicket[]
): TicketMergeResult {
  const merged = sortNewestFirst([...base]);
  const indexById = new Map<string, number>();
  merged.forEach((ticket, index) => indexById.set(ticket.id, index));

  let added = 0;
  let updated = 0;
  let skipped = 0;

  for (const candidate of incoming) {
    if (!isValidBackupTicket(candidate)) {
      skipped += 1;
      continue;
    }

    const existingIndex = indexById.get(candidate.id);
    if (existingIndex !== undefined) {
      const existing = merged[existingIndex];
      if (stableJson(existing) === stableJson(candidate)) {
        skipped += 1;
      } else if (incomingWins(candidate, existing)) {
        merged[existingIndex] = candidate;
        updated += 1;
      } else {
        skipped += 1;
      }
      continue;
    }

    if (findDuplicateTicket(merged, candidate) !== undefined) {
      skipped += 1;
      continue;
    }

    merged.push(candidate);
    indexById.set(candidate.id, merged.length - 1);
    added += 1;
  }

  return { tickets: sortNewestFirst(merged), added, updated, skipped };
}

/** Build the portable JSON backup object for the current archive. */
export function createTicketBackup(
  tickets: readonly SavedTicket[],
  exportedAt: string = new Date().toISOString()
): TicketBackupFile {
  return {
    format: TICKET_BACKUP_FORMAT,
    version: TICKET_BACKUP_VERSION,
    exportedAt,
    tickets: sortNewestFirst(tickets.filter(isValidBackupTicket)),
  };
}

export function serializeTicketBackup(
  tickets: readonly SavedTicket[],
  exportedAt: string = new Date().toISOString()
): string {
  return JSON.stringify(createTicketBackup(tickets, exportedAt), null, 2);
}

export function ticketBackupFileName(
  exportedAt: string = new Date().toISOString()
): string {
  const date = exportedAt.slice(0, 10);
  return `qwantej-saved-tickets-${/^\d{4}-\d{2}-\d{2}$/.test(date) ? date : 'backup'}.json`;
}

/**
 * Parse an exported backup file. Accepts the versioned backup envelope and a
 * bare ticket array so hand-kept JSON archives can be restored too.
 */
export function parseTicketBackup(rawText: string): ParsedTicketBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('That file is not valid JSON.');
  }

  let rawTickets: unknown;
  if (Array.isArray(parsed)) {
    rawTickets = parsed;
  } else if (isRecord(parsed)) {
    if (
      parsed.format !== undefined &&
      parsed.format !== TICKET_BACKUP_FORMAT
    ) {
      throw new Error('That file is not a QwantEj saved-ticket backup.');
    }
    if (
      parsed.version !== undefined &&
      (typeof parsed.version !== 'number' ||
        !Number.isInteger(parsed.version) ||
        parsed.version > TICKET_BACKUP_VERSION)
    ) {
      throw new Error(
        'That backup was created by an unsupported version of QwantEj.'
      );
    }
    rawTickets = parsed.tickets;
  } else {
    rawTickets = undefined;
  }

  if (!Array.isArray(rawTickets)) {
    throw new Error('That file does not contain a saved-ticket list.');
  }

  const valid: SavedTicket[] = [];
  let rejectedCount = 0;
  for (const item of rawTickets) {
    if (isValidBackupTicket(item)) valid.push(item);
    else rejectedCount += 1;
  }

  if (rawTickets.length > 0 && valid.length === 0) {
    throw new Error('No valid saved tickets were found in that file.');
  }

  return {
    tickets: mergeTicketArchives([], valid).tickets,
    rejectedCount,
  };
}
