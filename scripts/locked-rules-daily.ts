import 'dotenv/config';
import { getLockedRulesMonitor } from '../server/lib/lockedRulesMonitor.ts';
import { getTodayIsoDate } from '../server/lib/time.ts';

function arg(name: string): string | null {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

async function main() {
  const today = getTodayIsoDate();
  const toDate = arg('to') ?? arg('date') ?? today;
  const fromDate = arg('from') ?? toDate;
  const report = await getLockedRulesMonitor({ fromDate, toDate, includeLegs: true });

  console.log(`Locked rules monitor (${report.ruleVersion}) ${fromDate}..${toDate}`);
  console.log(`Totals: ${report.totals.settled} settled, ${report.totals.wins}W-${report.totals.losses}L, hit ${report.totals.hitRate ?? '-'}%, ROI ${report.totals.roi ?? '-'}%, pnl ${report.totals.pnl.toFixed(2)}u, avgOdds ${report.totals.avgOdds ?? '-'}`);
  console.log('');
  for (const day of report.days) {
    console.log(`${day.dateIso}  picks=${day.settled}  ${day.wins}W-${day.losses}L  hit=${day.hitRate ?? '-'}%  roi=${day.roi ?? '-'}%  pnl=${day.pnl.toFixed(2)}  avgOdds=${day.avgOdds ?? '-'}`);
  }
}

main().catch((err) => {
  console.error('[locked-rules-daily]', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
