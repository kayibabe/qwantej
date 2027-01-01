import { useState } from 'react';
import { apiFetch } from '../../utils/api.ts';
import { DataCard } from '../ui/DataCard.tsx';

type Finding = { code:string; severity:'info'|'warn'|'action'; title:string; detail:string; fixtureId?:string; marketId?:string };
type TriageItem = { fixtureId:string; match:string; kickoffTime:string; action:'act'|'watch'|'pass'; score:number; topPick:string|null; reason:string };
type Report = {
  generatedAt: string; dateIso: string;
  triage: { items: TriageItem[]; summary: string };
  oddsWatcher: { findings: Finding[]; summary: string };
  portfolioRisk: { findings: Finding[]; summary: string; economics: any };
  postMatchReview: { findings: Finding[]; summary: string };
  dataQuality: { findings: Finding[]; summary: string };
  experiments: { findings: Finding[]; summary: string };
};

function Severity({ s }: { s: Finding['severity'] }) {
  const cls = s === 'action' ? 'bg-red-50 text-red-700 border-red-200' : s === 'warn' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-slate-50 text-slate-700 border-slate-200';
  return <span className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${cls}`}>{s}</span>;
}

export function AiAgentPanel({ dateIso, legs }: { dateIso: string; legs: unknown[] }) {
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setLoading(true); setError(null);
    try {
      const res = await apiFetch<Report>('/api/ai/agents/report', { method: 'POST', body: JSON.stringify({ dateIso, legs }) });
      setReport(res);
    } catch (e) { setError(e instanceof Error ? e.message : 'Failed to load agent report.'); }
    finally { setLoading(false); }
  };

  return (
    <DataCard title="AI Agents" subtitle="Triage, odds watcher, risk, post-match review, data quality, experiments" bodyClassName="px-4 py-3">
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void run()} disabled={loading} className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer">
            {loading ? 'Running agents…' : 'Run agent report'}
          </button>
          {report && <span className="text-xs text-slate-500">Generated {new Date(report.generatedAt).toLocaleString()}</span>}
        </div>
        {error && <p className="text-sm text-red-700">{error}</p>}
        {report && (
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="rounded-lg border border-slate-200 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Triage</p>
              <p className="mt-1 text-xs text-slate-600">{report.triage.summary}</p>
              <ul className="mt-2 space-y-1 text-xs">
                {report.triage.items.slice(0,8).map((i) => <li key={i.fixtureId} className="flex gap-2"><span className="font-semibold uppercase text-slate-500 w-10">{i.action}</span><span className="text-slate-800">{i.match}</span><span className="text-slate-500">{i.topPick ?? ''}</span></li>)}
              </ul>
            </div>
            {([
              ['Odds watcher', report.oddsWatcher],
              ['Portfolio risk', report.portfolioRisk],
              ['Post-match review', report.postMatchReview],
              ['Data quality', report.dataQuality],
              ['Experiments', report.experiments],
            ] as const).map(([title, block]) => (
              <div key={title} className="rounded-lg border border-slate-200 p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</p>
                <p className="mt-1 text-xs text-slate-600">{block.summary}</p>
                <ul className="mt-2 space-y-1">
                  {block.findings.slice(0,5).map((f, idx) => <li key={idx} className="flex gap-2 text-xs text-slate-700"><Severity s={f.severity} /><span><span className="font-medium">{f.title}:</span> {f.detail}</span></li>)}
                  {block.findings.length === 0 && <li className="text-xs text-slate-500">No findings.</li>}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </DataCard>
  );
}
