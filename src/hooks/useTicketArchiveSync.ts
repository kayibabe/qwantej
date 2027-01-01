import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { SavedTicket } from '../types/fixtures.ts';
import {
  applyTicketStorageEvent,
  migrateLegacyArchive,
  readPendingTicketDeletes,
  syncPersistedTickets,
  writePendingTicketDeletes,
} from '../utils/ticketArchive.ts';
import {
  deleteTicketFromArchive,
  fetchTicketArchive,
  pushTicketArchive,
} from '../utils/ticketArchiveApi.ts';
import { mergeTicketArchives } from '../utils/ticketBackup.ts';

export interface ServerArchiveSyncState {
  status: 'idle' | 'syncing' | 'synced' | 'error';
  message: string | null;
  lastSyncedAt: string | null;
  archivedCount: number;
}

export interface TicketArchiveSyncState {
  /** Non-null when one or more saved slips could not be written to localStorage. */
  storageWarning: string | null;
  /** Mirror of the browser archive stored on the local server. */
  serverSync: ServerArchiveSyncState;
  /** Merge with the server archive now (also retries failed syncs/deletes). */
  syncToServer: () => Promise<void>;
}

function syncErrorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : 'Could not reach the server archive.';
}

/**
 * Local archive lifecycle for saved slips: one-time legacy migration, per-slip
 * writes for tickets this tab changed, and cross-tab storage events. The local
 * archive is always written first; the server mirror is a best-effort backup
 * that merges by ticket id and never clobbers local or other-tab slips.
 */
export function useTicketArchiveSync(
  savedTickets: SavedTicket[],
  setSavedTickets: Dispatch<SetStateAction<SavedTicket[]>>,
  knownTicketIdsRef: MutableRefObject<Set<string>>
): TicketArchiveSyncState {
  // Upgrade a single-array archive to one key per slip the first time this
  // build runs. Reads fold the legacy slot in either way, so a failed attempt
  // costs nothing but a later retry.
  useEffect(() => {
    try {
      migrateLegacyArchive(localStorage);
    } catch {
      // Leave the archive exactly as it is.
    }
  }, []);

  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  // Local-first persistence: saved slips, filters and slate controls all live
  // in this browser's localStorage. One key per slip: this tab writes only the
  // slips it changed, so a save here can never overwrite a slip another tab
  // just saved.
  useEffect(() => {
    try {
      const confirmed = syncPersistedTickets(
        localStorage,
        savedTickets,
        knownTicketIdsRef.current
      );
      knownTicketIdsRef.current = confirmed;

      const unsavedCount = savedTickets.filter(
        (ticket) => !confirmed.has(ticket.id)
      ).length;
      setStorageWarning(
        unsavedCount > 0
          ? `Browser storage is full or unavailable: ${unsavedCount} saved ticket${
              unsavedCount === 1 ? '' : 's'
            } could not be kept in this browser. The automatic server backup can still keep your slips safe (use Back up now in Saved Slips), or export a JSON backup / free browser storage space.`
          : null
      );
    } catch {
      setStorageWarning(
        'Browser storage is unavailable: saved tickets may not persist in this browser. The automatic server backup can still keep your slips safe (use Back up now in Saved Slips), or export a JSON backup.'
      );
    }
  }, [savedTickets, setSavedTickets, knownTicketIdsRef]);

  // Another tab's write arrives as a storage event. Fold it in so this tab
  // learns about that slip instead of writing its own stale copy over it.
  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      setSavedTickets(
        (local) => applyTicketStorageEvent(local, event.key, event.newValue) ?? local
      );
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [setSavedTickets]);

  const savedTicketsRef = useRef(savedTickets);
  savedTicketsRef.current = savedTickets;
  const mountedRef = useRef(true);
  const lastSyncedTicketsRef = useRef<SavedTicket[] | null>(null);
  const lastKnownIdsRef = useRef<Set<string>>(
    new Set(savedTickets.map((ticket) => ticket.id))
  );
  const pendingDeleteIdsRef = useRef<Set<string>>(new Set());
  const syncQueueRef = useRef<Promise<void>>(Promise.resolve());

  const persistPendingDeletes = useCallback(() => {
    try {
      writePendingTicketDeletes(localStorage, pendingDeleteIdsRef.current);
    } catch {
      // The in-memory queue still prevents a resurrection during this session.
    }
  }, []);

  useEffect(() => {
    try {
      const loaded = readPendingTicketDeletes(localStorage);
      if (loaded.size > 0) {
        pendingDeleteIdsRef.current = new Set([
          ...pendingDeleteIdsRef.current,
          ...loaded,
        ]);
      }
    } catch {
      // Ignore unreadable storage; local archive remains the source of truth.
    }
  }, []);
  const [serverReady, setServerReady] = useState(false);
  const [serverSync, setServerSync] = useState<ServerArchiveSyncState>({
    status: 'idle',
    message: null,
    lastSyncedAt: null,
    archivedCount: 0,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const flushPendingDeletes = useCallback(async () => {
    for (const id of [...pendingDeleteIdsRef.current]) {
      await deleteTicketFromArchive(id);
      pendingDeleteIdsRef.current.delete(id);
      persistPendingDeletes();
    }
  }, [persistPendingDeletes]);

  /** Fold server tickets into the local state; returns how many changed. */
  const mergeRemoteIntoTickets = useCallback(
    (remote: readonly SavedTicket[]): number => {
      const available = remote.filter(
        (ticket) => !pendingDeleteIdsRef.current.has(ticket.id)
      );
      const merged = mergeTicketArchives(savedTicketsRef.current, available);
      if (merged.added > 0 || merged.updated > 0) {
        savedTicketsRef.current = merged.tickets;
        if (mountedRef.current) setSavedTickets(merged.tickets);
      }
      return merged.added + merged.updated;
    },
    [setSavedTickets]
  );

  const syncWithServer = useCallback(async (): Promise<void> => {
    if (mountedRef.current) {
      setServerSync((previous) => ({
        ...previous,
        status: 'syncing',
        message: null,
      }));
    }
    try {
      await flushPendingDeletes();
      const remote = await fetchTicketArchive();
      mergeRemoteIntoTickets(remote.tickets);

      const latest = savedTicketsRef.current;
      let updatedAt = remote.updatedAt;
      let archivedCount = remote.tickets.length;

      if (latest.length > 0) {
        const remoteAfterLocal = mergeTicketArchives(
          remote.tickets.filter(
            (ticket) => !pendingDeleteIdsRef.current.has(ticket.id)
          ),
          latest
        );
        if (remoteAfterLocal.added > 0 || remoteAfterLocal.updated > 0) {
          const pushed = await pushTicketArchive(latest);
          // Mark only what was actually pushed as synced. A local change while
          // the request was in flight keeps a newer array identity and queues
          // another push from the effect below.
          lastSyncedTicketsRef.current = latest;
          mergeRemoteIntoTickets(pushed.tickets);
          updatedAt = pushed.updatedAt;
          archivedCount = Math.max(pushed.tickets.length, latest.length);
        } else {
          lastSyncedTicketsRef.current = latest;
        }
      } else {
        lastSyncedTicketsRef.current = latest;
      }

      lastKnownIdsRef.current = new Set(
        savedTicketsRef.current.map((ticket) => ticket.id)
      );
      if (mountedRef.current) {
        setServerSync({
          status: 'synced',
          message: null,
          lastSyncedAt: updatedAt,
          archivedCount: Math.max(
            archivedCount,
            savedTicketsRef.current.length
          ),
        });
      }
    } catch (error) {
      // Do not let the post-ready effect mistake a failed first sync for a
      // fresh local edit and immediately retry; local edits still mirror the
      // whole archive on the next change and through the manual sync button.
      lastSyncedTicketsRef.current = savedTicketsRef.current;
      if (mountedRef.current) {
        setServerSync((previous) => ({
          ...previous,
          status: 'error',
          message: syncErrorMessage(error),
        }));
      }
    }
  }, [flushPendingDeletes, mergeRemoteIntoTickets]);

  // Initial pull + push: restore any tickets this browser does not have yet,
  // then back up local-only slips. Runs before local edits are mirrored.
  useEffect(() => {
    let cancelled = false;
    const task = syncWithServer().then(() => {
      if (!cancelled) setServerReady(true);
    });
    syncQueueRef.current = task;
    return () => {
      cancelled = true;
    };
  }, [syncWithServer]);

  // Mirror local edits/deletions to the server once the initial merge is done.
  // Removals become explicit deletes so a deleted slip is not restored by the
  // next pull on this or another browser.
  useEffect(() => {
    const currentIds = new Set(savedTickets.map((ticket) => ticket.id));
    const removed: string[] = [];
    for (const id of lastKnownIdsRef.current) {
      if (!currentIds.has(id)) removed.push(id);
    }
    lastKnownIdsRef.current = currentIds;

    let pendingChanged = false;
    for (const id of removed) {
      if (!pendingDeleteIdsRef.current.has(id)) {
        pendingDeleteIdsRef.current.add(id);
        pendingChanged = true;
      }
    }
    // A ticket that exists locally again (e.g. imported/restored) must not be
    // deleted from the server by a stale tombstone.
    for (const id of currentIds) {
      if (pendingDeleteIdsRef.current.delete(id)) pendingChanged = true;
    }
    if (pendingChanged) persistPendingDeletes();

    if (!serverReady) return;
    const changedLocally = savedTickets !== lastSyncedTicketsRef.current;
    if (!changedLocally && removed.length === 0) return;

    const task = async (): Promise<void> => {
      if (mountedRef.current) {
        setServerSync((previous) => ({
          ...previous,
          status: 'syncing',
          message: null,
        }));
      }
      try {
        await flushPendingDeletes();
        const latest = savedTicketsRef.current;
        if (latest.length > 0) {
          const pushed = await pushTicketArchive(latest);
          lastSyncedTicketsRef.current = latest;
          mergeRemoteIntoTickets(pushed.tickets);
          lastKnownIdsRef.current = new Set(
            savedTicketsRef.current.map((ticket) => ticket.id)
          );
          if (mountedRef.current) {
            setServerSync({
              status: 'synced',
              message: null,
              lastSyncedAt: pushed.updatedAt,
              archivedCount: Math.max(
                pushed.tickets.length,
                savedTicketsRef.current.length
              ),
            });
          }
        } else {
          lastSyncedTicketsRef.current = latest;
          if (mountedRef.current) {
            setServerSync((previous) => ({
              ...previous,
              status: 'synced',
              message: null,
              lastSyncedAt: new Date().toISOString(),
              archivedCount: 0,
            }));
          }
        }
      } catch (error) {
        if (mountedRef.current) {
          setServerSync((previous) => ({
            ...previous,
            status: 'error',
            message: syncErrorMessage(error),
          }));
        }
      }
    };

    syncQueueRef.current = syncQueueRef.current.catch(() => undefined).then(task);
  }, [
    savedTickets,
    serverReady,
    flushPendingDeletes,
    mergeRemoteIntoTickets,
    persistPendingDeletes,
  ]);

  const syncToServer = useCallback((): Promise<void> => {
    const task = syncQueueRef.current
      .catch(() => undefined)
      .then(() => syncWithServer());
    syncQueueRef.current = task;
    return task;
  }, [syncWithServer]);

  // The server archive is the durable store. Don't nag about browser-local
  // storage when the server backup is working or in progress; only surface the
  // warning when the server backup is unavailable too.
  const effectiveStorageWarning =
    storageWarning && serverSync.status !== 'synced' && serverSync.status !== 'syncing'
      ? storageWarning
      : null;

  return { storageWarning: effectiveStorageWarning, serverSync, syncToServer };
}
