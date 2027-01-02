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
  | 'formula-research'
  | 'admin-rulebook-research'
  | 'admin-users'
  | 'admin-picks-review'
  | 'admin-card-board';

export const ACTIVE_TABS: readonly ActiveTab[] = [
  'slate',
  'acca',
  'positive-reads',
  'roi-research',
  'saved',
  'analytics',
  'ai',
  'formula-research',
  'admin-rulebook-research',
  'admin-users',
  'admin-picks-review',
  'admin-card-board',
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

export interface NavSubGroup {
  id: string;
  label: string;
  description: string;
  items: readonly NavItem[];
}

export interface NavGroup {
  id: NavGroupId;
  label: string;
  description: string;
  /** Admin-only groups sit below a divider and never render for other plans. */
  adminOnly?: boolean;
  items: readonly NavItem[];
  /** Optional nested sub-sections rendered inside the group. */
  subGroups?: readonly NavSubGroup[];
}

export interface ResolvedNavItem extends NavItem {
  /** Above the current plan: keep the item visible, but gated. */
  locked: boolean;
}

export interface ResolvedNavSubGroup extends Omit<NavSubGroup, 'items'> {
  items: readonly ResolvedNavItem[];
}

export interface ResolvedNavGroup extends Omit<NavGroup, 'items' | 'subGroups'> {
  items: readonly ResolvedNavItem[];
  subGroups?: readonly ResolvedNavSubGroup[];
}

/**
 * Destinations grouped by job-to-be-done, ordered by how often they are used.
 * Pick sources come first, then the ticket/archive record, then admin tools.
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
        description: "Today's fixtures, picks and ticket builder in one place.",
      },
      {
        id: 'ai',
        label: 'AI Desk',
        description: 'Model-ranked picks filtered by market and confidence bar.',
        minRole: 'pro',
      },
    ],
  },
  {
    id: 'tickets',
    label: 'Tickets',
    description: 'Track saved tickets and settled performance.',
    items: [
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
        id: 'admin-users',
        label: 'Users',
        description:
          'Create, edit, remove and re-plan user accounts (Free, Pro or Admin).',
        minRole: 'admin',
      },
    ],
    subGroups: [
      {
        id: 'research',
        label: 'Research',
        description: 'Research and review tools.',
        items: [
          {
            id: 'formula-research',
            label: 'Formula Research',
            description:
              'Daily matches that pass the universal model-pick formula (positive EV, positive edge, acceptable confidence).',
            minRole: 'admin',
          },
          {
            id: 'positive-reads',
            label: 'Qualifying Reads',
            description:
              "Today's qualifying picks with a positive track record (research evidence, not a recommendation).",
            minRole: 'admin',
          },
          {
            id: 'admin-rulebook-research',
            label: 'Picks Research',
            description:
              'Admin-only shadow copy of the Picks page with price-aware agent vetoes, profit truth and promotion checks.',
            minRole: 'admin',
          },
          {
            id: 'admin-picks-review',
            label: 'Picks to review',
            description:
              'Review assessed picks and their edges before promotion or demotion.',
            minRole: 'admin',
          },
          {
            id: 'admin-card-board',
            label: 'Card board',
            description:
              'Card-board fixture view (moved here temporarily for admin review).',
            minRole: 'admin',
          },
        ],
      },
    ],
  },
];

export function canAccess(role: UserRole, item: Pick<NavItem, 'minRole'>): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[item.minRole ?? 'free'];
}

/**
 * Role-aware navigation. Destinations above the user's plan are omitted so
 * Free users do not see Pro pages in their sidebar; admin-only groups are
 * removed entirely for everyone else. Direct deep links stay gated through
 * `isTabAccessible`.
 */
function resolveItems(role: UserRole, items: readonly NavItem[]): readonly ResolvedNavItem[] {
  return items
    .filter((item) => canAccess(role, item))
    .map((item) => ({ ...item, locked: false }));
}

export function navigationForRole(role: UserRole): readonly ResolvedNavGroup[] {
  return NAV_GROUPS.filter(
    (group) => !group.adminOnly || role === 'admin'
  ).map((group) => ({
    ...group,
    items: resolveItems(role, group.items),
    subGroups: group.subGroups
      ?.map((subGroup) => ({
        ...subGroup,
        items: resolveItems(role, subGroup.items),
      }))
      .filter((subGroup) => subGroup.items.length > 0),
  }));
}

/** Plan-gated destinations, in sidebar order, hidden from the current role. */
export function lockedNavItems(role: UserRole): readonly ResolvedNavItem[] {
  return NAV_GROUPS.filter(
    (group) => !group.adminOnly || role === 'admin'
  ).flatMap((group) => {
    const direct = group.items
      .filter((item) => !canAccess(role, item))
      .map((item) => ({ ...item, locked: true }));
    const nested = (group.subGroups ?? []).flatMap((subGroup) =>
      subGroup.items
        .filter((item) => !canAccess(role, item))
        .map((item) => ({ ...item, locked: true }))
    );
    return [...direct, ...nested];
  });
}

/**
 * Legacy tabs kept routable for deep links but no longer shown in the nav.
 * They still need a full nav item so deep links get a proper access gate
 * instead of falling through to the view.
 */
const LEGACY_NAV_ITEMS: Partial<Record<ActiveTab, NavItem>> = {
  acca: {
    id: 'acca',
    label: 'Ticket',
    description: 'Review and save the working ticket (now inside Matchday Slate).',
  },
  'roi-research': {
    id: 'roi-research',
    label: 'Research evidence',
    description:
      'Registry audit, pick history and historical study evidence (now in Analytics).',
    minRole: 'pro',
  },
};

export function findNavItem(tab: ActiveTab): NavItem | undefined {
  for (const group of NAV_GROUPS) {
    const item = group.items.find((entry) => entry.id === tab);
    if (item) return item;
    for (const subGroup of group.subGroups ?? []) {
      const nested = subGroup.items.find((entry) => entry.id === tab);
      if (nested) return nested;
    }
  }
  return LEGACY_NAV_ITEMS[tab];
}

export function isTabAccessible(role: UserRole, tab: ActiveTab): boolean {
  const item = findNavItem(tab);
  return item ? canAccess(role, item) : true;
}
