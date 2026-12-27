import type {
  AccaLeg,
  AccaStrategy,
  MarketTicketTierId,
  SavedTicket,
} from '../types/fixtures.ts';
import { availableStorage } from './browserStorage.ts';
import { isMarketTicketTierId } from './marketAcca.ts';
import { isAccaStrategy } from './strategy.ts';
import { readPersistedTickets } from './ticketArchive.ts';
import {
  DEFAULT_TICKET_MIN_ODDS,
  nearestTicketTarget,
} from './ticketControls.ts';
import { renameLegacyTicketName } from './ticketNaming.ts';
import { TICKET_SHAPES } from './ticketShapes.ts';
import { guardTicket, MAX_RECOMMENDED_LEGS } from './ticketGuard.ts';

const SLATE_CONTROLS_STORAGE_KEY = 'qwantej_slate_controls_v1';

export interface SlateControls {
  strategy: AccaStrategy;
  minOdds: number;
  maxLegs: number;
  marketTier: MarketTicketTierId | null;
}

export function loadLocalTickets(): SavedTicket[] {
  try {
    // One key per slip; a never-migrated single-array archive is folded in.
    const storage = availableStorage();
    if (!storage) return [];
    const tickets = readPersistedTickets(storage);
    if (!tickets) return [];
    // Slips saved before origin tracking get an origin prefix on first load.
    return renameLegacyTickets(tickets);
  } catch {
    return [];
  }
}

/** One-off provenance rename applied to slips saved before origin tracking. */
function renameLegacyTickets(tickets: SavedTicket[]): SavedTicket[] {
  return tickets.map((ticket) => {
    const renamed = renameLegacyTicketName(ticket.name);
    return renamed ? { ...ticket, name: renamed } : ticket;
  });
}

export function loadSlateControls(): SlateControls {
  const defaults: SlateControls = {
    strategy: 'balanced',
    minOdds: DEFAULT_TICKET_MIN_ODDS,
    maxLegs: 5,
    marketTier: null,
  };
  try {
    const raw = availableStorage()?.getItem(SLATE_CONTROLS_STORAGE_KEY);
    if (!raw) return defaults;
    const saved = JSON.parse(raw) as Record<string, unknown>;
    const marketTier = isMarketTicketTierId(saved.marketTier)
      ? saved.marketTier
      : null;
    // Market-tier presets own their strategy/target/leg cap; restoring a tier
    // must restore the same shape it was saved with.
    if (marketTier) {
      const shape = TICKET_SHAPES.find(
        (candidate) => candidate.marketTier === marketTier
      );
      if (shape) {
        return {
          strategy: shape.strategy,
          minOdds: shape.targetOdds,
          maxLegs: shape.maxLegs ?? defaults.maxLegs,
          marketTier,
        };
      }
    }
    return {
      strategy: isAccaStrategy(saved.strategy) ? saved.strategy : defaults.strategy,
      minOdds: nearestTicketTarget(
        typeof saved.minOdds === 'number' && Number.isFinite(saved.minOdds)
          ? saved.minOdds
          : defaults.minOdds
      ),
      maxLegs:
        typeof saved.maxLegs === 'number' && Number.isFinite(saved.maxLegs)
          ? Math.max(2, Math.min(saved.maxLegs, MAX_RECOMMENDED_LEGS))
          : defaults.maxLegs,
      marketTier: null,
    };
  } catch {
    return defaults;
  }
}

export function persistSlateControls(controls: SlateControls): void {
  try {
    availableStorage()?.setItem(
      SLATE_CONTROLS_STORAGE_KEY,
      JSON.stringify(controls)
    );
  } catch {
    // Storage unavailable; controls still work for this session.
  }
}

export function getClientLocalIsoDate(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Blantyre',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * Keep engine output intact. Leg count is decided by the target and the
 * qualified pool; the structural guard only advises on the slip, it no longer
 * trims here. Locks are still preserved by the guard's ordering rule.
 */
export function guardLegs(legs: AccaLeg[]): AccaLeg[] {
  return guardTicket(legs, { preserveLocked: true, keepAllLegs: true }).legs;
}
