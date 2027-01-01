import type { SavedTicket } from '../types/fixtures.ts';
import { SLATE_CACHE_STORAGE_KEY } from './slateClientCache.ts';
import {
  PRE_REBRAND_SNAPSHOT_STORAGE_KEY,
  SNAPSHOT_STORAGE_KEY,
} from './fixtureSnapshots.ts';

/**
 * The local slip archive, stored one key per slip.
 *
 * It used to be a single array under one key: every tab wrote that array back
 * in full, so a slip saved in one tab was silently dropped the moment a second
 * tab wrote its own copy. With a key per slip a tab only ever writes the slip
 * it actually changed, a delete is a key removal the other tab sees as a
 * storage event, and neither tab can clobber the other's work.
 */
export const SAVED_TICKET_KEY_PREFIX = 'qwantej_saved_ticket_v1:';

/** The pre-split single-array slot: read once to migrate, then retired. */
export const SAVED_TICKETS_LEGACY_KEY = 'qwantej_saved_tickets_v1';

/**
 * Slots written before the app was renamed from MatchSlip to QwantEj. They are
 * folded in on read and moved to the current keys on first load, so a rebrand
 * deploy does not make an existing browser's archive vanish.
 */
export const PRE_REBRAND_TICKET_KEY_PREFIX = 'matchslip_saved_ticket_v1:';
export const PRE_REBRAND_TICKETS_LEGACY_KEY = 'matchslip_saved_tickets_v1';

/**
 * Ticket ids deleted locally but not yet removed from the server archive.
 * Persisted so an offline delete is not resurrected by the next startup pull.
 */
export const PENDING_TICKET_DELETES_KEY =
  'qwantej_saved_ticket_pending_deletes_v1';

/** The slice of Storage this archive needs; keeps the module testable. */
export interface TicketStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function createdAtMs(ticket: SavedTicket): number {
  const parsed = Date.parse(ticket.createdAt);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Newest first — the order the archive has always been kept in. */
function sortNewestFirst(tickets: SavedTicket[]): SavedTicket[] {
  return [...tickets].sort((a, b) => createdAtMs(b) - createdAtMs(a));
}

function ticketKey(id: string): string {
  return `${SAVED_TICKET_KEY_PREFIX}${id}`;
}

/**
 * Saved slips are the only irreplaceable data in localStorage. The slate
 * cache and fixture snapshots are rebuildable on the next fetch/view, so a
 * ticket write may evict them when the browser quota is full. Without this a
 * cache-filled origin silently drops every newly saved slip.
 */
function evictEphemeralStorage(storage: TicketStorage): void {
  for (const key of [
    SLATE_CACHE_STORAGE_KEY,
    SNAPSHOT_STORAGE_KEY,
    PRE_REBRAND_SNAPSHOT_STORAGE_KEY,
  ]) {
    try {
      storage.removeItem(key);
    } catch {
      // Storage inaccessible; keep trying other keys and let the write report failure.
    }
  }
}

function writeTicketRaw(
  storage: TicketStorage,
  key: string,
  raw: string
): boolean {
  try {
    storage.setItem(key, raw);
  } catch {
    evictEphemeralStorage(storage);
    try {
      storage.setItem(key, raw);
    } catch {
      return false;
    }
  }
  return storage.getItem(key) === raw;
}

function isSavedTicket(value: unknown): value is SavedTicket {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return typeof (value as SavedTicket).id === 'string';
}

function parseTicket(raw: string | null): SavedTicket | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isSavedTicket(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseTicketList(raw: string): SavedTicket[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter(isSavedTicket);
  } catch {
    return null;
  }
}

/** Ids of the per-slip keys currently on disk for a key prefix. */
function perKeyIds(
  storage: TicketStorage,
  prefix: string = SAVED_TICKET_KEY_PREFIX
): Set<string> {
  const ids = new Set<string>();
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) {
      ids.add(key.slice(prefix.length));
    }
  }
  return ids;
}

/**
 * Every slip on disk, newest first.
 *
 * Returns null when storage cannot be read at all: an unreadable archive must
 * never be mistaken for an empty one, or the next save would write over slips
 * this tab simply cannot see. A single unreadable slip is skipped instead, so
 * one corrupt entry cannot hide the rest.
 */
function normalizeTicketId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const id = value.trim();
  return id ? id : null;
}

export function readPendingTicketDeletes(storage: TicketStorage): Set<string> {
  try {
    const raw = storage.getItem(PENDING_TICKET_DELETES_KEY);
    if (raw === null) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const ids = new Set<string>();
    for (const item of parsed) {
      const id = normalizeTicketId(item);
      if (id) ids.add(id);
    }
    return ids;
  } catch {
    return new Set();
  }
}

export function writePendingTicketDeletes(
  storage: TicketStorage,
  ids: ReadonlySet<string>
): void {
  try {
    if (ids.size === 0) {
      storage.removeItem(PENDING_TICKET_DELETES_KEY);
      return;
    }
    storage.setItem(
      PENDING_TICKET_DELETES_KEY,
      JSON.stringify([...ids].sort())
    );
  } catch {
    // Keep the in-memory queue; the next sync attempt will retry persistence.
  }
}

export function readPersistedTickets(storage: TicketStorage): SavedTicket[] | null {
  try {
    const byId = new Map<string, SavedTicket>();

    for (const id of perKeyIds(storage)) {
      const ticket = parseTicket(storage.getItem(ticketKey(id)));
      if (ticket) byId.set(ticket.id, ticket);
    }

    // Slips written before the rebrand still count as part of the archive,
    // even if the migration effect has not moved them yet. Current keys win.
    for (const id of perKeyIds(storage, PRE_REBRAND_TICKET_KEY_PREFIX)) {
      const ticket = parseTicket(
        storage.getItem(`${PRE_REBRAND_TICKET_KEY_PREFIX}${id}`)
      );
      if (ticket && !byId.has(ticket.id)) byId.set(ticket.id, ticket);
    }

    const preRebrandRaw = storage.getItem(PRE_REBRAND_TICKETS_LEGACY_KEY);
    if (preRebrandRaw !== null) {
      const legacy = parseTicketList(preRebrandRaw);
      // A corrupt stale rebrand slot must not hide the current archive.
      if (legacy) {
        for (const ticket of legacy) {
          if (!byId.has(ticket.id)) byId.set(ticket.id, ticket);
        }
      }
    }

    // A never-migrated archive still keeps its slips in the legacy array. A
    // corrupt legacy slot is skipped when newer slips exist, so it can never
    // hide every ticket saved after the split.
    const legacyRaw = storage.getItem(SAVED_TICKETS_LEGACY_KEY);
    if (legacyRaw !== null) {
      const legacy = parseTicketList(legacyRaw);
      if (legacy) {
        for (const ticket of legacy) {
          if (!byId.has(ticket.id)) byId.set(ticket.id, ticket);
        }
      } else if (byId.size === 0) {
        return null;
      }
    }

    return sortNewestFirst([...byId.values()]);
  } catch {
    return null;
  }
}

/**
 * Split a legacy single-array archive into one key per slip, then retire the
 * array slot. Existing per-slip keys win: they are the newer copy of a slip
 * that is immutable once saved. Never destructive — the legacy slot is only
 * removed once every slip it holds has a key of its own.
 */
export function migrateLegacyArchive(storage: TicketStorage): void {
  try {
    const legacyRaw = storage.getItem(SAVED_TICKETS_LEGACY_KEY);
    if (legacyRaw !== null) {
      const legacy = parseTicketList(legacyRaw);
      if (legacy) {
        try {
          const existing = perKeyIds(storage);
          for (const ticket of legacy) {
            if (existing.has(ticket.id)) continue;
            storage.setItem(ticketKey(ticket.id), JSON.stringify(ticket));
          }
          storage.removeItem(SAVED_TICKETS_LEGACY_KEY);
        } catch {
          // A partial migration is safe: reads fold the legacy slot in until
          // the next attempt finishes the job.
        }
      }
      // Corrupt data is left in place rather than destroyed.
    }
  } catch {
    // Storage unreadable; leave the archive untouched.
  }

  // Pre-rebrand per-slip keys: copy to the current prefix, then retire the old
  // key only after the new copy is confirmed on disk.
  try {
    for (const id of perKeyIds(storage, PRE_REBRAND_TICKET_KEY_PREFIX)) {
      const oldKey = `${PRE_REBRAND_TICKET_KEY_PREFIX}${id}`;
      try {
        const raw = storage.getItem(oldKey);
        const ticket = parseTicket(raw);
        if (!ticket || raw === null) continue;
        const nextKey = ticketKey(ticket.id);
        if (storage.getItem(nextKey) === null) {
          storage.setItem(nextKey, raw);
        }
        if (storage.getItem(nextKey) !== null) {
          storage.removeItem(oldKey);
        }
      } catch {
        // Leave this key in place so a later load can retry the copy.
      }
    }
  } catch {
    // Storage unreadable; leave the archive untouched.
  }

  // Pre-rebrand single-array slot, the legacy mirror of the block above.
  try {
    const oldRaw = storage.getItem(PRE_REBRAND_TICKETS_LEGACY_KEY);
    if (oldRaw !== null) {
      const legacy = parseTicketList(oldRaw);
      if (legacy) {
        let allMoved = true;
        for (const ticket of legacy) {
          try {
            const nextKey = ticketKey(ticket.id);
            if (storage.getItem(nextKey) === null) {
              storage.setItem(nextKey, JSON.stringify(ticket));
            }
            if (storage.getItem(nextKey) === null) allMoved = false;
          } catch {
            allMoved = false;
          }
        }
        if (allMoved) storage.removeItem(PRE_REBRAND_TICKETS_LEGACY_KEY);
      }
    }
  } catch {
    // Storage unreadable; leave the archive untouched.
  }
}

/**
 * Write this tab's archive to disk, one key per slip, and return the ids it
 * now knows about.
 *
 * Only slips this tab has previously held are ever removed, and a known key
 * that has vanished is left alone rather than rewritten: it was deleted by
 * another tab, and the storage event for that removal is what clears it here.
 * A key this tab has never seen belongs to another tab and is never touched,
 * so writing here can only ever add or update this tab's own slips.
 */
export function syncPersistedTickets(
  storage: TicketStorage,
  tickets: readonly SavedTicket[],
  knownIds: ReadonlySet<string>
): Set<string> {
  const known = new Set(knownIds);
  const desired = new Map(
    tickets.map((ticket) => [ticket.id, JSON.stringify(ticket)] as const)
  );

  for (const id of known) {
    if (!desired.has(id)) {
      try {
        storage.removeItem(ticketKey(id));
      } catch {
        // Quota or access errors leave the slip in place; it is deletable later.
      }
    }
  }

  for (const [id, raw] of desired) {
    try {
      const onDisk = storage.getItem(ticketKey(id));
      if (onDisk === raw) {
        known.add(id);
        continue;
      }
      // Gone from disk while we still hold it: another tab deleted it, so do
      // not resurrect it — the removal event will catch this tab up.
      if (onDisk === null && known.has(id)) continue;
      // Only mark a slip as known once it is confirmed on disk. A quota or
      // access failure must leave it retryable on the next sync; marking it
      // known early would make the "missing on disk" guard treat it as a
      // remote deletion and silently drop the save.
      if (writeTicketRaw(storage, ticketKey(id), raw)) {
        known.add(id);
      } else {
        known.delete(id);
      }
    } catch {
      // Ignore quota errors; the next change retries the write.
      known.delete(id);
    }
  }

  return known;
}

/**
 * Fold another tab's write into this tab's archive.
 *
 * Returns the updated list, or null when the event is not about a slip this
 * tab should act on — an unrelated key, another build's legacy array write, a
 * malformed payload, or a deletion of a slip this tab never held.
 */
export function applyTicketStorageEvent(
  local: readonly SavedTicket[],
  key: string | null,
  newValue: string | null
): SavedTicket[] | null {
  if (key === null || !key.startsWith(SAVED_TICKET_KEY_PREFIX)) return null;
  const id = key.slice(SAVED_TICKET_KEY_PREFIX.length);
  if (!id) return null;

  if (newValue === null) {
    const index = local.findIndex((ticket) => ticket.id === id);
    return index === -1 ? null : local.filter((ticket) => ticket.id !== id);
  }

  const incoming = parseTicket(newValue);
  if (!incoming || incoming.id !== id) return null;

  const index = local.findIndex((ticket) => ticket.id === id);
  if (index === -1) return sortNewestFirst([...local, incoming]);

  const next = local.slice();
  next[index] = incoming;
  return sortNewestFirst(next);
}
