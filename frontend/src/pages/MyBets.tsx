import { useCallback, useEffect, useState, type FormEvent } from 'react'

type BetStatus = 'pending' | 'won' | 'lost' | 'void' | 'cashout'
type Bet = {
  id: number
  created_at: string
  placed_at: string | null
  label: string
  odds: number
  stake: number
  potential_return: number
  bookmaker: string | null
  currency: string | null
  status: BetStatus
  actual_return: number | null
  profit_loss: number | null
  notes: string | null
}
type Summary = {
  total_bets: number
  unclassified_bets: number
  pending_bets: number
  settled_bets: number
  wins: number
  losses: number
  voids: number
  cashouts: number
  staked: number
  returned: number
  profit_loss: number
  roi: number | null
  hit_rate: number | null
}
type Bankroll = {
  currency: string
  app_tracked_balance: number
  pending_stake: number
  pending_bets: number
  opening_balance_recorded: boolean
  note: string
}
type BankrollEvent = {
  id: number
  event_type: string
  amount: number
  currency: string
  occurred_at: string
  note: string | null
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(typeof body.detail === 'string' ? body.detail : `Request failed (${response.status})`)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

const money = (value: number, currency: string) => {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(value)
  } catch {
    return `${currency} ${value.toFixed(2)}`
  }
}
const signedMoney = (value: number, currency: string) => `${value > 0 ? '+' : ''}${money(value, currency)}`
const percent = (value: number | null) => value == null ? '—' : `${(value * 100).toFixed(2)}%`
const nowLocal = () => {
  const now = new Date()
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset())
  return now.toISOString().slice(0, 16)
}

export default function MyBetsPage() {
  const [currency, setCurrency] = useState(() => localStorage.getItem('qwantej:bet-currency') || 'MWK')
  const [bets, setBets] = useState<Bet[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [bankroll, setBankroll] = useState<Bankroll | null>(null)
  const [events, setEvents] = useState<BankrollEvent[]>([])
  const [statusFilter, setStatusFilter] = useState('all')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [label, setLabel] = useState('')
  const [bookmaker, setBookmaker] = useState('')
  const [odds, setOdds] = useState('')
  const [stake, setStake] = useState('')
  const [placedAt, setPlacedAt] = useState(nowLocal)
  const [movementType, setMovementType] = useState<'opening_balance' | 'deposit' | 'withdrawal'>('opening_balance')
  const [movementAmount, setMovementAmount] = useState('')
  const [movementNote, setMovementNote] = useState('')
  const currencyValid = /^[A-Z]{3}$/.test(currency)

  const load = useCallback(async () => {
    if (!/^[A-Za-z]{3}$/.test(currency)) {
      setLoading(false)
      setError('Enter a three-letter currency code to load this journal.')
      setBets([])
      setSummary(null)
      setBankroll(null)
      setEvents([])
      return
    }
    setLoading(true)
    setError('')
    const params = new URLSearchParams({ currency: currency.toUpperCase(), limit: '200' })
    if (statusFilter !== 'all') params.set('status', statusFilter)
    try {
      const [betRows, totals, balance, movementRows] = await Promise.all([
        request<Bet[]>(`/api/v1/bets?${params}`),
        request<Summary>(`/api/v1/bets/summary?currency=${encodeURIComponent(currency.toUpperCase())}`),
        request<Bankroll>(`/api/v1/bets/bankroll/summary?currency=${encodeURIComponent(currency.toUpperCase())}`),
        request<BankrollEvent[]>(`/api/v1/bets/bankroll/events?currency=${encodeURIComponent(currency.toUpperCase())}`),
      ])
      setBets(betRows)
      setSummary(totals)
      setBankroll(balance)
      setEvents(movementRows)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to load your bet record')
    } finally {
      setLoading(false)
    }
  }, [currency, statusFilter])

  useEffect(() => { localStorage.setItem('qwantej:bet-currency', currency.toUpperCase()) }, [currency])
  useEffect(() => { void load() }, [load])

  async function createBet(event: FormEvent) {
    event.preventDefault()
    setSaving(true); setError(''); setNotice('')
    try {
      await request<Bet>('/api/v1/bets', {
        method: 'POST',
        body: JSON.stringify({
          label: label.trim(),
          bookmaker: bookmaker.trim(),
          odds: Number(odds),
          stake: Number(stake),
          currency: currency.toUpperCase(),
          placed_at: new Date(placedAt).toISOString(),
        }),
      })
      setLabel(''); setOdds(''); setStake(''); setPlacedAt(nowLocal())
      setNotice('Bet recorded. The app did not place or verify it with the bookmaker.')
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to record bet')
    } finally { setSaving(false) }
  }

  async function recordMovement(event: FormEvent) {
    event.preventDefault()
    setSaving(true); setError(''); setNotice('')
    try {
      await request<BankrollEvent>('/api/v1/bets/bankroll/events', {
        method: 'POST',
        body: JSON.stringify({
          event_type: movementType,
          amount: Number(movementAmount),
          currency: currency.toUpperCase(),
          note: movementNote.trim() || null,
        }),
      })
      setMovementAmount(''); setMovementNote('')
      setNotice('Movement added to the app-tracked balance.')
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to record balance movement')
    } finally { setSaving(false) }
  }

  async function settleBet(bet: Bet, status: Exclude<BetStatus, 'pending'>, actualReturn: number) {
    setSaving(true); setError(''); setNotice('')
    try {
      await request<Bet>(`/api/v1/bets/${bet.id}/settle`, {
        method: 'PATCH',
        body: JSON.stringify({ status, actual_return: actualReturn }),
      })
      setNotice(`Settlement recorded for “${bet.label}”.`)
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to settle bet')
    } finally { setSaving(false) }
  }

  const inputClass = 'min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-700/20'
  const labelClass = 'flex min-w-0 flex-col gap-1 text-sm font-medium text-slate-700'
  const summaryCards = summary ? [
    ['Realized P&L', signedMoney(summary.profit_loss, currency), summary.profit_loss >= 0 ? 'text-emerald-700' : 'text-red-600'],
    ['ROI', percent(summary.roi), 'text-slate-900'],
    ['Hit rate', percent(summary.hit_rate), 'text-slate-900'],
    ['Settled stake', money(summary.staked, currency), 'text-slate-900'],
    ['Pending bets', String(summary.pending_bets), 'text-slate-900'],
  ] : []

  return <div className="page-content space-y-5">
    <header className="space-y-2">
      <span className="text-sm font-semibold text-slate-600">Manually recorded bookmaker activity</span>
      <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">My bets</h1>
      <p className="max-w-3xl text-base leading-relaxed text-slate-600">Record bets you placed yourself, then enter the bookmaker’s final return. QwantEj does not place, verify, or settle bets on your behalf. This journal is private to the operator account.</p>
    </header>

    {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">{error}<button className="ml-3 font-semibold underline" onClick={() => void load()}>Retry</button></div>}
    {notice && <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800" role="status">{notice}</p>}
    {(summary?.unclassified_bets ?? 0) > 0 && <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900" role="note">{summary?.unclassified_bets} older journal entr{summary?.unclassified_bets === 1 ? 'y has' : 'ies have'} no currency assigned, so they are excluded from this currency view and its totals. Review the existing records before relying on the summary.</p>}

    <section className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900">
      <strong>Real-money journal, not a wallet.</strong> Entries and settlement amounts are self-reported. “App-tracked balance” is calculated only from movements recorded here; reconcile it against your bookmaker. Pending stakes are shown separately. Model results remain in Results and Performance.
    </section>

    <div className="flex flex-wrap items-end gap-3">
      <label className={`${labelClass} w-36`}>Currency (ISO code)
        <input className={inputClass} value={currency} maxLength={3} onChange={event => setCurrency(event.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3))} aria-label="Bet journal currency" />
      </label>
      <label className={`${labelClass} w-44`}>Show bets
        <select className={inputClass} value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
          <option value="all">All statuses</option><option value="pending">Pending</option><option value="won">Won</option><option value="lost">Lost</option><option value="void">Void</option><option value="cashout">Cashout</option>
        </select>
      </label>
      <button type="button" className="min-h-11 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50" onClick={() => void load()} disabled={loading}>Refresh</button>
    </div>

    {!currencyValid ? null : loading && !summary ? <div className="rounded-xl border border-slate-200 bg-white p-8 text-slate-600" role="status">Loading your bet record…</div> : <>
      {bankroll && <section className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6" aria-label="Real bet summary">
          {[
            ['App-tracked balance', money(bankroll.app_tracked_balance, currency), 'text-slate-900'],
            ['Pending stake', money(bankroll.pending_stake, currency), 'text-amber-800'],
            ...summaryCards,
          ].map(([title, value, tone]) => <div key={title} className="rounded-xl border border-slate-200 bg-white p-4"><span className="block text-sm font-medium text-slate-600">{title}</span><strong className={`mt-1 block font-mono text-lg font-bold tabular-nums ${tone}`}>{value}</strong></div>)}
        </div>
        <p className="text-sm leading-relaxed text-slate-600">{bankroll.note}{!bankroll.opening_balance_recorded && ' Record an opening balance below to establish a starting point.'}</p>
      </section>}

      <div className="grid gap-4 xl:grid-cols-2">
        <form className="space-y-3 rounded-xl border border-slate-200 bg-white p-4" onSubmit={event => void createBet(event)}>
          <div><h2 className="text-lg font-bold text-slate-900">Record a bet</h2><p className="text-sm text-slate-600">Enter the actual bookmaker and odds taken, not the model price.</p></div>
          <label className={labelClass}>Description / selection<input required maxLength={512} className={inputClass} value={label} onChange={event => setLabel(event.target.value)} placeholder="e.g. Team A to win · Match X" /></label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className={labelClass}>Bookmaker<input required maxLength={128} className={inputClass} value={bookmaker} onChange={event => setBookmaker(event.target.value)} placeholder="Bookmaker" /></label>
            <label className={labelClass}>Decimal odds taken<input required min="1.01" step="0.01" type="number" className={inputClass} value={odds} onChange={event => setOdds(event.target.value)} /></label>
            <label className={labelClass}>Stake ({currency})<input required min="0.01" step="0.01" type="number" className={inputClass} value={stake} onChange={event => setStake(event.target.value)} /></label>
          </div>
          <label className={labelClass}>When you placed it (local time)<input required type="datetime-local" className={inputClass} value={placedAt} onChange={event => setPlacedAt(event.target.value)} /></label>
          <p className="text-xs leading-relaxed text-slate-500">The app records this entry only. It does not submit a wager or confirm that it was accepted.</p>
          <button disabled={saving || !currencyValid} className="min-h-11 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">{saving ? 'Saving…' : 'Save bet'}</button>
        </form>

        <form className="space-y-3 rounded-xl border border-slate-200 bg-white p-4" onSubmit={event => void recordMovement(event)}>
          <div><h2 className="text-lg font-bold text-slate-900">Balance movements</h2><p className="text-sm text-slate-600">Record the starting amount and later bookmaker deposits or withdrawals.</p></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={labelClass}>Movement
              <select className={inputClass} value={movementType} onChange={event => setMovementType(event.target.value as typeof movementType)}>
                <option value="opening_balance" disabled={Boolean(bankroll?.opening_balance_recorded)}>Opening balance</option>
                <option value="deposit">Deposit</option><option value="withdrawal">Withdrawal</option>
              </select>
            </label>
            <label className={labelClass}>Amount ({currency})<input required min="0.01" step="0.01" type="number" className={inputClass} value={movementAmount} onChange={event => setMovementAmount(event.target.value)} /></label>
          </div>
          <label className={labelClass}>Note (optional)<input maxLength={512} className={inputClass} value={movementNote} onChange={event => setMovementNote(event.target.value)} placeholder="Bookmaker account / reconciliation note" /></label>
          <p className="text-xs leading-relaxed text-slate-500">Movement history is append-only. Check the currency before saving; different currencies are reported separately.</p>
          <button disabled={saving || !currencyValid} className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">{saving ? 'Saving…' : 'Add movement'}</button>
        </form>
      </div>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div><h2 className="text-lg font-bold text-slate-900">Bet history</h2><p className="text-sm text-slate-600">Showing up to 200 latest records in {currency}.</p></div>
          <span className="text-sm text-slate-600">{summary?.total_bets ?? 0} recorded · {summary?.settled_bets ?? 0} settled</span>
        </div>
        {!bets.length ? <div className="p-8 text-center text-sm text-slate-600">{loading ? 'Refreshing…' : statusFilter === 'all' ? 'No bets recorded in this currency yet.' : `No ${statusFilter} bets in this currency.`}</div> : <div className="divide-y divide-slate-100">
          {bets.map(bet => <BetRow key={bet.id} bet={bet} currency={currency} disabled={saving} onSettle={settleBet} />)}
        </div>}
      </section>

      <details className="rounded-xl border border-slate-200 bg-white p-4">
        <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-slate-800">Recent balance movements ({events.length})</summary>
        {!events.length ? <p className="py-3 text-sm text-slate-600">No balance movements recorded.</p> : <ul className="divide-y divide-slate-100">{events.slice(0, 20).map(item => <li key={item.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span>{item.event_type.replace(/_/g, ' ')}{item.note ? ` · ${item.note}` : ''}<small className="block text-slate-500">{new Date(item.occurred_at).toLocaleString()}</small></span><strong className="font-mono tabular-nums">{signedMoney(item.amount, currency)}</strong></li>)}</ul>}
      </details>
    </>}
  </div>
}

function BetRow({ bet, currency, disabled, onSettle }: {
  bet: Bet
  currency: string
  disabled: boolean
  onSettle: (bet: Bet, status: Exclude<BetStatus, 'pending'>, actualReturn: number) => Promise<void>
}) {
  const [status, setStatus] = useState<Exclude<BetStatus, 'pending'>>('won')
  const [actualReturn, setActualReturn] = useState(bet.potential_return.toFixed(2))
  const pending = bet.status === 'pending'
  const profit = bet.profit_loss
  return <article className="grid gap-3 px-4 py-4 lg:grid-cols-[minmax(0,1.3fr)_repeat(4,minmax(100px,.6fr))_minmax(260px,1fr)] lg:items-center">
    <div className="min-w-0"><strong className="block text-sm text-slate-900">{bet.label}</strong><span className="mt-1 block text-xs text-slate-600">{bet.bookmaker ?? 'Bookmaker not recorded'} · {bet.placed_at ? new Date(bet.placed_at).toLocaleString() : 'Placed time unavailable'}</span></div>
    <div><span className="block text-xs text-slate-500">Odds taken</span><strong className="font-mono tabular-nums">{bet.odds.toFixed(2)}</strong></div>
    <div><span className="block text-xs text-slate-500">Stake</span><strong className="font-mono tabular-nums">{money(bet.stake, currency)}</strong></div>
    <div><span className="block text-xs text-slate-500">Status</span><strong className="capitalize">{bet.status}</strong></div>
    <div><span className="block text-xs text-slate-500">{pending ? 'Potential return (not settled)' : 'Actual return'}</span><strong className="font-mono tabular-nums">{money(bet.actual_return ?? bet.potential_return, currency)}</strong>{!pending && profit != null && <small className={`block ${profit >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>P&amp;L {signedMoney(profit, currency)}</small>}</div>
    {pending ? <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void onSettle(bet, status, Number(actualReturn)) }}>
      <label className="flex flex-col gap-1 text-xs text-slate-600">Bookmaker result<select className="h-10 rounded-md border border-slate-200 bg-white px-2 text-sm" value={status} onChange={event => { const next = event.target.value as typeof status; setStatus(next); if (next === 'lost') setActualReturn('0'); if (next === 'void') setActualReturn(bet.stake.toFixed(2)); if (next === 'won') setActualReturn(bet.potential_return.toFixed(2)) }}>
        <option value="won">Won</option><option value="lost">Lost</option><option value="void">Void (full stake back)</option><option value="cashout">Cashout</option>
      </select></label>
      <label className="flex flex-col gap-1 text-xs text-slate-600">Final return ({currency})<input required min="0" step="0.01" type="number" className="h-10 w-32 rounded-md border border-slate-200 px-2 font-mono" value={actualReturn} onChange={event => setActualReturn(event.target.value)} /></label>
      <button disabled={disabled} className="min-h-10 rounded-md bg-slate-900 px-3 text-sm font-semibold text-white disabled:opacity-50">Record settlement</button>
      <small className="basis-full text-xs text-slate-500">Enter total payout including any returned stake. This is a self-reported manual settlement.</small>
    </form> : <div className="text-xs text-slate-500">Settled {bet.status}; corrections are not yet supported.</div>}
  </article>
}
