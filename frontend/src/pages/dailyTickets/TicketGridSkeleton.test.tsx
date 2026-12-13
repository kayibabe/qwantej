import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TicketGridSkeleton } from './TicketGridSkeleton'

describe('TicketGridSkeleton', () => {
  it('shows one full-width placeholder for a reader with one visible tier', () => {
    const html = renderToStaticMarkup(<TicketGridSkeleton ticketCount={1} />)

    expect(html).toContain('aria-label="Loading 1 published ticket tier"')
    expect(html.match(/aria-hidden="true"/g)).toHaveLength(1)
    expect(html).toContain('w-full')
    expect(html).not.toContain('max-w-2xl')
    expect(html).not.toContain('md:grid-cols-2')
    expect(html).not.toContain('xl:grid-cols-3')
  })

  it('shows two stacked full-width placeholders for an admin who can inspect both active tiers', () => {
    const html = renderToStaticMarkup(<TicketGridSkeleton ticketCount={2} />)

    expect(html).toContain('aria-label="Loading 2 published ticket tiers"')
    expect(html.match(/aria-hidden="true"/g)).toHaveLength(2)
    expect(html).not.toContain('md:grid-cols-2')
    expect(html).not.toContain('xl:grid-cols-3')
  })

  it('clamps the placeholder count to the two active tier maximum', () => {
    const html = renderToStaticMarkup(<TicketGridSkeleton ticketCount={3} />)

    expect(html.match(/aria-hidden="true"/g)).toHaveLength(2)
  })
})
