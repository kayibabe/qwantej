export type ModulePage = 'tickets' | 'live' | 'insights' | 'research' | 'bets' | 'tracker' | 'analytics' | 'admin'

export interface ShellNavItem {
  id: ModulePage
  label: string
  group: 'betting' | 'football' | 'evidence' | 'system'
  adminOnly?: boolean
}

export interface ShellNavGroup {
  id: ShellNavItem['group']
  label: string
  items: ShellNavItem[]
}

/**
 * Source of truth for the shell navigation. Groups are visible labels, not
 * collapsible menus, so links remain easy to scan and discover. `adminOnly`
 * is the only visibility gate here, so keep public links ungated even when a
 * page shows a Pro upgrade gate:
 *  - `tracker` stays readable by Free and Pro readers (admin tools are hidden
 *    inside the page, not the link itself).
 *  - `insights` stays visible to Free readers so the gated content is
 *    discoverable instead of looking like a missing section.
 */
export const SHELL_NAV: ShellNavItem[] = [
  { id: 'tickets', label: 'Today', group: 'betting' },
  { id: 'bets', label: 'My bets', group: 'betting', adminOnly: true },
  { id: 'tracker', label: 'Results', group: 'evidence' },
  { id: 'live', label: 'Live', group: 'football' },
  { id: 'insights', label: 'Stats & trends', group: 'football' },
  { id: 'analytics', label: 'Performance', group: 'evidence', adminOnly: true },
  { id: 'research', label: 'Strategy lab', group: 'evidence', adminOnly: true },
  { id: 'admin', label: 'Admin', group: 'system', adminOnly: true },
]

const NAV_GROUPS: Omit<ShellNavGroup, 'items'>[] = [
  { id: 'betting', label: 'BETTING' },
  { id: 'football', label: 'FOOTBALL' },
  { id: 'evidence', label: 'MODEL & EVIDENCE' },
  { id: 'system', label: 'SYSTEM' },
]

export const NAV_META: Record<ModulePage, { icon: string; hint: string }> = {
  tickets: { icon: 'sparkles', hint: 'Today’s fixtures, system picks, and accumulator tickets' },
  live: { icon: 'activity', hint: 'Live scores and match phases' },
  insights: { icon: 'chart', hint: 'League results and team trends' },
  research: { icon: 'flask', hint: 'Selection policies, market scans and strategy tests' },
  bets: { icon: 'list', hint: 'Your manually recorded bookmaker bets and results' },
  tracker: { icon: 'list', hint: 'Published picks, settled results and your bet record' },
  analytics: { icon: 'chart', hint: 'Model performance and validation' },
  admin: { icon: 'shield', hint: 'System administration' },
}

export function visibleNavItems(isInternal: boolean): ShellNavItem[] {
  return SHELL_NAV.filter(item => !item.adminOnly || isInternal)
}

export function visibleNavGroups(isInternal: boolean): ShellNavGroup[] {
  const items = visibleNavItems(isInternal)
  return NAV_GROUPS
    .map(group => ({ ...group, items: items.filter(item => item.group === group.id) }))
    .filter(group => group.items.length > 0)
}

export function bottomNavItems(isInternal: boolean, activePage: string): ShellNavItem[] {
  const visibleNav = visibleNavItems(isInternal)
  const bottomBase: ModulePage[] = isInternal ? ['tickets', 'bets', 'tracker'] : ['tickets', 'live', 'insights']
  const activeNavItem = visibleNav.find(item => item.id === activePage)
  const items = bottomBase
    .map(id => visibleNav.find(item => item.id === id))
    .filter((item): item is ShellNavItem => Boolean(item))
    .slice(0, 3)
  if (activeNavItem && !items.some(item => item.id === activeNavItem.id)) {
    items[items.length - 1] = activeNavItem
  }
  return items
}
