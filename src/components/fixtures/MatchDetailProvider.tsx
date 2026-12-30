import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import type { AccaLeg, Fixture, MarketOption } from '../../types/fixtures.ts';
import type {
  MatchDetailPackage,
  MatchDetailResponse,
} from '../../types/matchDetail.ts';
import { isPreMatchFixture } from '../../utils/priceQuality.ts';
import { MatchdayMatchDetailDialog } from '../slate/MatchdayMatchDetailDialog.tsx';

/**
 * One match-detail pop-up for the whole app.
 *
 * The register's fixture button established the interaction: click a fixture,
 * read the archived intelligence stack, and (on the current slate) tick its
 * markets into the ticket. Views outside the slate reuse the same dialog, but
 * read-only, because their fixtures belong to another matchday and cannot
 * join today's ticket.
 */

interface MatchDetailContextValue {
  /**
   * Opens the full match-detail stack for one fixture. Null when no provider
   * is mounted, so a component rendered in isolation stays non-interactive.
   */
  openFixture: ((fixture: Fixture) => void) | null;
}

const MatchDetailContext = createContext<MatchDetailContextValue>({
  openFixture: null,
});

export function useMatchDetail(): MatchDetailContextValue {
  return useContext(MatchDetailContext);
}

interface MatchDetailProviderProps {
  /** Reads the archived detail package for one matchday's fixtures. */
  onLoadMatchDetails: (
    dateIso: string,
    fixtureIds: string[]
  ) => Promise<MatchDetailResponse>;
  /** Matchday used when a fixture does not carry its own ISO date. */
  fallbackDateIso?: string;
  selectedLegs: AccaLeg[];
  /** Ticket controls stay available only for fixtures on the current slate. */
  onToggleMarket?: (fixture: Fixture, market: MarketOption) => void;
  onOpenTicket?: () => void;
  /** True when this fixture belongs to the current slate and can be ticketed. */
  canTicketFixture?: (fixture: Fixture) => boolean;
  children: ReactNode;
}

export function MatchDetailProvider({
  onLoadMatchDetails,
  fallbackDateIso,
  selectedLegs,
  onToggleMarket,
  onOpenTicket,
  canTicketFixture,
  children,
}: MatchDetailProviderProps) {
  const [detailFixture, setDetailFixture] = useState<Fixture | null>(null);
  const [detailArchiveFixture, setDetailArchiveFixture] =
    useState<Fixture | null>(null);
  const [detailPackage, setDetailPackage] = useState<MatchDetailPackage | null>(
    null
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const detailRequestRef = useRef(0);

  const closeFixtureDetail = useCallback(() => {
    detailRequestRef.current += 1;
    setDetailFixture(null);
    setDetailArchiveFixture(null);
    setDetailPackage(null);
    setDetailError(null);
    setDetailLoading(false);
  }, []);

  const openFixture = useCallback(
    (fixture: Fixture) => {
      const dateIso = fixture.matchDateIso || fallbackDateIso || '';
      const requestId = ++detailRequestRef.current;
      setDetailFixture(fixture);
      setDetailArchiveFixture(null);
      setDetailPackage(null);
      setDetailError(null);
      if (!dateIso) {
        setDetailLoading(false);
        setDetailError('No matchday date is available for this fixture.');
        return;
      }
      setDetailLoading(true);
      onLoadMatchDetails(dateIso, [fixture.id])
        .then((response) => {
          if (requestId !== detailRequestRef.current) return;
          setDetailArchiveFixture(
            response.fixtures.find((entry) => entry.id === fixture.id) ?? null
          );
          setDetailPackage(
            response.packages.find((entry) => entry.fixtureId === fixture.id) ??
              null
          );
        })
        .catch((error: unknown) => {
          if (requestId !== detailRequestRef.current) return;
          setDetailError(
            error instanceof Error
              ? error.message
              : 'Could not load the archived match detail.'
          );
        })
        .finally(() => {
          if (requestId === detailRequestRef.current) setDetailLoading(false);
        });
    },
    [onLoadMatchDetails, fallbackDateIso]
  );

  const value = useMemo<MatchDetailContextValue>(
    () => ({ openFixture }),
    [openFixture]
  );

  const canTicket =
    detailFixture !== null &&
    isPreMatchFixture(detailFixture) &&
    (canTicketFixture
      ? canTicketFixture(detailFixture)
      : onToggleMarket !== undefined);

  return (
    <MatchDetailContext.Provider value={value}>
      {children}
      {detailFixture && (
        <MatchdayMatchDetailDialog
          fixture={detailFixture}
          archiveFixture={detailArchiveFixture}
          detail={detailPackage}
          isLoading={detailLoading}
          error={detailError}
          selectedLegs={selectedLegs}
          onToggleMarket={canTicket ? onToggleMarket : undefined}
          onOpenTicket={canTicket ? onOpenTicket : undefined}
          onClose={closeFixtureDetail}
        />
      )}
    </MatchDetailContext.Provider>
  );
}
