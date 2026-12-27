import {
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { SavedTicket } from '../types/fixtures.ts';
import {
  applyTicketStorageEvent,
  migrateLegacyArchive,
  syncPersistedTickets,
} from '../utils/ticketArchive.ts';

/**
 * Local archive lifecycle for saved slips: one-time legacy migration, per-slip
 * writes for tickets this tab changed, and cross-tab storage events.
 */
export function useTicketArchiveSync(
  savedTickets: SavedTicket[],
  setSavedTickets: Dispatch<SetStateAction<SavedTicket[]>>,
  knownTicketIdsRef: MutableRefObject<Set<string>>
): void {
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

  // Local-only persistence: saved slips, filters and slate controls all live
  // in this browser's localStorage while the app is being tested offline.
  // One key per slip: this tab writes only the slips it changed, so a save
  // here can never overwrite a slip another tab just saved.
  useEffect(() => {
    try {
      knownTicketIdsRef.current = syncPersistedTickets(
        localStorage,
        savedTickets,
        knownTicketIdsRef.current
      );
    } catch {
      // Ignore storage quota errors.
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
}
