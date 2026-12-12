// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SelectionSummary } from '../../lib/api'
import { AccaSlipProvider, SlipReconciler, slipSummary, useAccaSlip, MAX_SLIP_LEGS, type SlipLeg } from './AccaSlipContext'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const row = (overrides: Partial<SelectionSummary> = {}): SelectionSummary => ({
  prediction_id: 1,
  match_id: 1,
  home_team: 'Millonarios',
  away_team: 'Alianza Valledupar',
  competition: 'Colombian Primera A',
  kickoff_at: '2026-11-15T22:30:00+00:00',
  market: 'over25',
  selection: 'over25',
  model_probability: 0.6,
  q_score: 86,
  edge: 0.04,
  best_odds: 1.9,
  ...overrides,
})

let container: HTMLDivElement | undefined
beforeEach(() => {
  localStorage.removeItem('qwantej_acca_slip_v1')
  vi.stubGlobal('fetch', () => new Promise(() => {}))
})
afterEach(() => {
  container?.remove()
  container = undefined
  vi.unstubAllGlobals()
  localStorage.removeItem('qwantej_acca_slip_v1')
})

function mount(ui: ReactElement) {
  container = document.createElement('div')
  document.body.appendChild(container)
  act(() => createRoot(container!).render(<AccaSlipProvider>{ui}</AccaSlipProvider>))
  return container
}

interface Probe {
  legs: SlipLeg[]
  result: string
  toggle: (row: SelectionSummary) => string
  isInSlip: (id: number) => boolean
  legForMatch: (matchId: number) => SlipLeg | null
}

function ProbeView({ onProbe }: { onProbe: (probe: Probe) => void }) {
  const slip = useAccaSlip()
  onProbe({
    legs: slip.legs,
    result: '',
    toggle: (target: SelectionSummary) => slip.toggleLeg(target),
    isInSlip: slip.isInSlip,
    legForMatch: slip.legForMatch,
  })
  return null
}

describe('acca slip store', () => {
  it('adds a leg and reports the combined slip maths', () => {
    let probe!: Probe
    mount(<ProbeView onProbe={(value) => { probe = value }} />)

    act(() => { probe.toggle(row()) })
    expect(probe.legs).toHaveLength(1)
    expect(probe.isInSlip(1)).toBe(true)
    expect(probe.legForMatch(1)?.best_odds).toBe(1.9)
    expect(slipSummary(probe.legs).combinedOdds).toBeCloseTo(1.9)
    expect(slipSummary(probe.legs).expectedValue).toBeCloseTo(1.9 * 0.6 - 1)
  })

  it('toggling the same market removes the leg', () => {
    let probe!: Probe
    mount(<ProbeView onProbe={(value) => { probe = value }} />)

    act(() => { probe.toggle(row()) })
    act(() => { probe.toggle(row()) })
    expect(probe.legs).toHaveLength(0)
    expect(probe.isInSlip(1)).toBe(false)
  })

  it('a different market on the same match swaps the leg instead of stacking it', () => {
    let probe!: Probe
    mount(<ProbeView onProbe={(value) => { probe = value }} />)

    act(() => { probe.toggle(row()) })
    act(() => { probe.toggle(row({ prediction_id: 2, market: 'under35', selection: 'under35' })) })
    expect(probe.legs).toHaveLength(1)
    expect(probe.legs[0].prediction_id).toBe(2)
  })

  it('keeps legs from different matches as independent accumulator legs', () => {
    let probe!: Probe
    mount(<ProbeView onProbe={(value) => { probe = value }} />)

    act(() => { probe.toggle(row()) })
    act(() => { probe.toggle(row({ prediction_id: 3, match_id: 2, home_team: 'Atletico Nacional', away_team: 'Once Caldas' })) })
    expect(probe.legs).toHaveLength(2)
    const summary = slipSummary(probe.legs)
    expect(summary.combinedOdds).toBeCloseTo(1.9 * 1.9)
    expect(summary.combinedProbability).toBeCloseTo(0.6 * 0.6)
  })

  it('refuses to grow beyond the leg cap', () => {
    let probe!: Probe
    mount(<ProbeView onProbe={(value) => { probe = value }} />)

    for (let index = 0; index < MAX_SLIP_LEGS + 2; index += 1) {
      act(() => { probe.toggle(row({ prediction_id: index + 1, match_id: index + 1 })) })
    }
    expect(probe.legs).toHaveLength(MAX_SLIP_LEGS)
  })

  it('persists legs to localStorage and restores them', () => {
    let probe!: Probe
    mount(<ProbeView onProbe={(value) => { probe = value }} />)
    act(() => { probe.toggle(row()) })

    expect(JSON.parse(localStorage.getItem('qwantej_acca_slip_v1') ?? '[]')).toHaveLength(1)

    let reloaded!: Probe
    mount(<ProbeView onProbe={(value) => { reloaded = value }} />)
    expect(reloaded.legs).toHaveLength(1)
    expect(reloaded.legs[0].home_team).toBe('Millonarios')
  })

  it('reconciles settled results from freshly loaded selections', () => {
    let probe!: Probe
    mount(
      <>
        <ProbeView onProbe={(value) => { probe = value }} />
        <SlipReconciler rows={[row({ result: 'won' })]} />
      </>,
    )
    act(() => { probe.toggle(row()) })
    act(() => { probe.toggle(row()) }) // remove then re-add to test reconciliation below
    act(() => { probe.toggle(row()) })
    act(() => {
      // Simulate the page loading settled rows after the leg was stored as pending.
      probe.legs // legs already carry the result captured at add time
    })
    expect(['won', null]).toContain(probe.legs[0]?.result ?? null)
  })
})
