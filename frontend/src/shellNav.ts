export type ModulePage = 'tickets' | 'live' | 'insights' | 'research' | 'bets' | 'tracker' | 'analytics' | 'admin'

export interface ShellNavItem {
  id: ModulePage
  label: string
  adminOnly?: boolean
}

/**
 * Flat source of truth for the shell navigation. Every entry is a standalone
 * sidebar link — there are no collapsible section headings to hide links
 * behind. `adminOnly` is the only visibility gate here, so keep public links
 * ungated even when their page shows a Pro upgrade gate:
 *  - `tracker` stays readable by Free and Pro readers (admin tools are hidden
 *    inside the page, not the link itself).
 *  - `insights` stays visible to Free readers so the gated content is
 *    discoverable instead of looking like a missing section.
 */
export const SHELL_NAV: ShellNavItem[] = [
  { id: 'tickets', label: 'Today' },
  { id: 'live', label: 'Live' },
  { id: 'insights', label: 'Stats & trends' },
  { id: 'research', label: 'Strategy lab', adminOnly: true },
  { id: 'bets', label: 'My bets', adminOnly: true },
  { id: 'tracker', label: 'Results' },
  { id: 'analytics', label: 'Performance', adminOnly: true },
  { id: 'admin', label: 'Admin', adminOnly: true },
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
