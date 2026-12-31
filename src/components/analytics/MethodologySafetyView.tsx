import { ShieldCheck, AlertTriangle, Clock, LineChart, BadgeCheck } from 'lucide-react';

function Card({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
        <span className="text-emerald-700">{icon}</span>
        {title}
      </h3>
      <div className="mt-2 space-y-2 text-sm leading-relaxed text-slate-700">{children}</div>
    </section>
  );
}

export function MethodologySafetyView() {
  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-emerald-200 bg-emerald-50/50 px-4 py-4">
        <p className="text-xs font-bold uppercase tracking-wide text-emerald-800">Methodology & safety</p>
        <h2 className="mt-1 text-lg font-bold text-slate-900">How QwantEj works (and what it does not promise)</h2>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-700">
          QwantEj is an evidence-led football analytics tool. It shows model probabilities, market prices, and tracked outcomes so you can make your own decision. It does <span className="font-semibold">not</span> guarantee wins, and no pick is risk-free.
        </p>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="How we price a pick" icon={<BadgeCheck className="h-4 w-4" aria-hidden="true" />}>
          <p><span className="font-semibold">Model win %</span> is the model’s estimated chance of the outcome.</p>
          <p><span className="font-semibold">Market fair % / fair odds (no-vig)</span> remove bookmaker margin from the market price so you can compare like-for-like.</p>
          <p><span className="font-semibold">Edge</span> is model win % minus market fair % (percentage points). Positive edge means the model rates the outcome higher than the no-vig market.</p>
          <p><span className="font-semibold">+EV / value</span> means the price is above fair odds. Value can still lose on any single match.</p>
        </Card>

        <Card title="How picks are graded" icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />}>
          <p><span className="font-semibold">Qualified / Model-approved</span> means the pick passed the framework checks (data, confidence, edge/value, odds freshness/market rules as applicable).</p>
          <p><span className="font-semibold">Top/Strong/Value/Lean</span> ratings are presentation labels derived from existing edge/confidence/qualification signals — they are not a guarantee.</p>
          <p><span className="font-semibold">Ticket guard</span> may block or warn when a ticket is too long, low-edge, stale, or structurally risky.</p>
        </Card>

        <Card title="CLV and the record" icon={<LineChart className="h-4 w-4" aria-hidden="true" />}>
          <p><span className="font-semibold">CLV (closing line value)</span> compares the price taken to the last pre-kickoff closing price. Beating the close is a positive signal; losing to the close is a warning.</p>
          <p><span className="font-semibold">ROI / P&amp;L</span> show settled results (what happened). Over small samples, ROI can be noisy; CLV is useful but also not a guarantee.</p>
          <p>Settled records are based on archived/captured picks and match results. Voids/pushes are handled by market rules.</p>
        </Card>

        <Card title="Freshness & provenance" icon={<Clock className="h-4 w-4" aria-hidden="true" />}>
          <p>Prices and model inputs are <span className="font-semibold">snapshots</span> captured at the time shown on the slate/match. Odds can move after capture.</p>
          <p>Always confirm the live odds, market rules, and kickoff time with your sportsbook before placing any bet.</p>
          <p>Data source: API-Football (fixtures/odds/results where available). Some markets/books may be missing or delayed.</p>
        </Card>
      </div>

      <section className="rounded-xl border border-amber-300 bg-amber-50 p-4">
        <h3 className="flex items-center gap-2 text-sm font-bold text-amber-900">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          Responsible gambling
        </h3>
        <div className="mt-2 space-y-2 text-sm leading-relaxed text-amber-900/90">
          <p><span className="font-semibold">18+ only.</span> Bet only where legal in your jurisdiction.</p>
          <p>Never stake money you cannot afford to lose. Set limits, avoid chasing losses, and take breaks.</p>
          <p>If gambling stops being fun or feels hard to control, seek local support/help services in your area.</p>
          <p className="text-xs">QwantEj provides analytics for information/entertainment purposes and is not financial advice.</p>
        </div>
      </section>
    </div>
  );
}
