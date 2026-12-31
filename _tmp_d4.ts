import 'dotenv/config';
import { getTodayFixtures } from './server/api.ts';

function evalDate(date: string) {
  return getTodayFixtures({ date }).then((r: any) => {
    const v = r.body;
    const fixtures = v.fixtures ?? [];
    let qualifying = 0;
    let assessed = 0;
    for (const f of fixtures) {
      const markets = f.allMarkets ?? f.markets ?? [];
      const am = markets.filter((m:any)=>m.framework);
      if (am.length) assessed++;
      for (const m of am) {
        const fw = m.framework;
        const edge = fw?.edge ?? null;
        const ev = fw?.ev ?? null;
        const conf = fw?.confidence ?? 'Insufficient evidence';
        const status = fw?.status ?? 'NO';
        if (status === 'QUALIFIED' && edge > 0 && ev > 0 && conf !== 'Insufficient evidence') qualifying++;
      }
    }
    console.log(date, 'fixtures=', fixtures.length, 'assessed=', assessed, 'qualifying=', qualifying);
    console.log(' first3=', fixtures.slice(0,3).map((f:any)=>f.homeTeam+' v '+f.awayTeam).join(' | '));
  });
}
await evalDate('2026-04-06');
await evalDate('2026-12-30');
