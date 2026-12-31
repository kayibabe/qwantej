import type { UserRole } from './user.ts';

/** Every top-level workbench screen, shared by the nav and URL state. */
export type ActiveTab =
  | 'slate'
  | 'acca'
  | 'positive-reads'
  | 'roi-research'
  | 'saved'
  | 'analytics'
  | 'ai'
  | 'formula-research';

export const ACTIVE_TABS: readonly ActiveTab[] = [
  'slate',
  'acca',
  'positive-reads',
  'roi-research',
  'saved',
  'analytics',
  'ai',
  'formula-research',
];

export type NavGroupId = 'picks' | 'tickets' | 'admin';

/** Ordered plan rank; a higher rank unlocks every lower tier's tools. */
export const ROLE_RANK: Record<UserRole, number> = {
  free: 0,
  pro: 1,
  admin: 2,
};

export const PLAN_LABELS: Record<UserRole, string> = {
  free: 'Free',
  pro: 'Pro',
  admin: 'Admin',
};

export interface NavItem {
  id: ActiveTab;
  label: string;
  /** Plain-language hint shown on hover and inside upgrade prompts. */
  description: string;
  /** Lowest plan that can open this destination. Defaults to free. */
  minRole?: UserRole;
}

export interface NavGroup {
  id: NavGroupId;
  label: string;
  description: string;
  /** Admin-only groups sit below a divider and never render for other plans. */
  adminOnly?: boolean;
  items: readonly NavItem[];
}

export interface ResolvedNavItem extends NavItem {
  /** Above the current plan: keep the item visible, but gated. */
  locked: boolean;
}

export interface ResolvedNavGroup extends Omit<NavGroup, 'items'> {
  items: readonly ResolvedNavItem[];
}

/**
 * Destinations grouped by job-to-be-done, ordered by how often they are used.
 * Discovery feeds come first, then the working ticket and its archive, and
 * admin tools would sit in their own group at the bottom.
 */
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    id: 'picks',
    label: 'Picks',
    description: 'Find and shortlist value before building a ticket.',
    items: [
      {
        id: 'slate',
        label: 'Matchday Slate',
        description: "Today's fixtures, model prices and value picks.",
      },
      {
        id: 'ai',
        label: 'AI Desk',
        description: 'Model-ranked picks filtered by market and confidence bar.',
        minRole: 'pro',
      },
      {
        id: 'positive-reads',
        label: 'Qualifying Reads',
        description: "Today's qualifying picks with a positive track record. Review the evidence, then add picks to your ticket.",
      },
    ],
  },
  {
    id: 'tickets',
    label: 'Tickets',
    description: 'Review, save and track tickets and their results.',
    items: [
      {
        id: 'acca',
        label: 'Ticket Review',
        description: 'Review and save the working ticket.',
      },
      {
        id: 'saved',
        label: 'Saved Tickets',
        description: 'Your saved tickets and their settlement record.',
      },
      {
        id: 'analytics',
        label: 'Analytics',
        description: 'Hit rates, model performance and P&L.',
      },
    ],
  },
  {
    id: 'admin',
    label: 'Admin',
    description: 'Research and operator tools.',
    adminOnly: true,
    items: [
      {
        id: 'formula-research',
        label: 'Formula Research',
        description:
          'Daily matches that pass the universal model-pick formula (positive EV, positive edge, acceptable confidence).',
        minRole: 'admin',
      },
    ],
  },
];

export function canAccess(role: UserRole, item: Pick<NavItem, 'minRole'>): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[item.minRole ?? 'free'];
}

/**
 * Role-aware navigation. Items above the user's plan stay visible with
 * `locked: true` so Free users can discover Pro tools; admin-only groups are
 * removed entirely for everyone else.
 */
export function navigationForRole(role: UserRole): readonly ResolvedNavGroup[] {
  return NAV_GROUPS.filter(
    (group) => !group.adminOnly || role === 'admin'
  ).map((group) => ({
    ...group,
    items: group.items.map((item) => ({
      ...item,
      locked: !canAccess(role, item),
    })),
  }));
}

/** Plan-gated destinations, in sidebar order, for upgrade prompts. */
export function lockedNavItems(role: UserRole): readonly ResolvedNavItem[] {
  return navigationForRole(role).flatMap((group) =>
    group.items.filter((item) => item.locked)
  );
}

export function findNavItem(tab: ActiveTab): NavItem | undefined {
  for (const group of NAV_GROUPS) {
    const item = group.items.find((entry) => entry.id === tab);
    if (item) return item;
  }
  return undefined;
}

/** Legacy tabs kept routable for deep links but no longer shown in the nav. */
const LEGACY_MIN_ROLE: Partial<Record<ActiveTab, UserRole>> = {
  'roi-research': 'pro',
};

export function isTabAccessible(role: UserRole, tab: ActiveTab): boolean {
  const item = findNavItem(tab);
  if (item) return canAccess(role, item);
  const legacyRole = LEGACY_MIN_ROLE[tab];
  return legacyRole ? canAccess(role, { minRole: legacyRole }) : true;
}
