import { describe, expect, it } from 'vitest'
import { SHELL_NAV, bottomNavItems, visibleNavGroups, visibleNavItems } from './shellNav'

const ids = (items: { id: string }[]) => items.map(item => item.id)

describe('shell navigation', () => {
  it('keeps Results in the navigation for every signed-in reader', () => {
    const track = SHELL_NAV.find(item => item.id === 'tracker')
    expect(track).toBeDefined()
    expect(track?.adminOnly).toBeUndefined()
    expect(ids(visibleNavItems(false))).toContain('tracker')
    expect(ids(visibleNavItems(true))).toContain('tracker')
  })

  it('keeps Stats & trends visible for Free even though its page is Pro-gated', () => {
    const insights = SHELL_NAV.find(item => item.id === 'insights')
    expect(insights).toBeDefined()
    expect(insights?.adminOnly).toBeUndefined()
    expect(ids(visibleNavItems(false))).toContain('insights')
    expect(ids(visibleNavItems(true))).toContain('insights')
  })

  it('hides admin-only sections from non-admins', () => {
    expect(ids(visibleNavItems(false))).not.toContain('research')
    expect(ids(visibleNavItems(false))).not.toContain('analytics')
    expect(ids(visibleNavItems(false))).not.toContain('admin')
    expect(ids(visibleNavItems(true))).toEqual(ids(SHELL_NAV))
  })

  it('groups links by task without hiding them behind collapsible menus', () => {
    expect(ids(visibleNavItems(false))).toEqual(['tickets', 'tracker', 'live', 'insights'])
    expect(visibleNavItems(false).map(item => item.label)).toEqual(['Today', 'Results', 'Live', 'Stats & trends'])
    expect(visibleNavItems(false).map(item => item.label)).not.toContain('Decide')
    expect(visibleNavItems(false).map(item => item.label)).not.toContain('Strategy lab')
    expect(ids(visibleNavItems(true))).toEqual(ids(SHELL_NAV))
    expect(visibleNavItems(true).map(item => item.label)).not.toContain('Decide')
    // The product speaks in betting terms: no paper-trading or research wording
    // survives in any visible navigation label.
    expect(visibleNavItems(true).map(item => item.label)).toEqual(['Today', 'My bets', 'Results', 'Live', 'Stats & trends', 'Performance', 'Strategy lab', 'Admin'])
    expect(visibleNavItems(true).some(item => /paper|research/i.test(item.label))).toBe(false)

    expect(visibleNavGroups(false).map(group => [group.label, ids(group.items)])).toEqual([
      ['BETTING', ['tickets']],
      ['FOOTBALL', ['live', 'insights']],
      ['MODEL & EVIDENCE', ['tracker']],
    ])
    expect(visibleNavGroups(true).map(group => [group.label, ids(group.items)])).toEqual([
      ['BETTING', ['tickets', 'bets']],
      ['FOOTBALL', ['live', 'insights']],
      ['MODEL & EVIDENCE', ['tracker', 'analytics', 'research']],
      ['SYSTEM', ['admin']],
    ])
  })

  it('keeps the public bottom links and swaps in the active section', () => {
    expect(ids(bottomNavItems(false, 'tickets'))).toEqual(['tickets', 'live', 'insights'])
    expect(ids(bottomNavItems(false, 'tracker'))).toEqual(['tickets', 'live', 'tracker'])
    expect(ids(bottomNavItems(true, 'tickets'))).toEqual(['tickets', 'bets', 'tracker'])
    expect(ids(bottomNavItems(true, 'admin'))).toEqual(['tickets', 'bets', 'admin'])
  })
})
