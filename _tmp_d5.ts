import 'dotenv/config';
import { getTodayFixtures } from './server/api.ts';
const r: any = await getTodayFixtures({ date: '2026-04-06' });
const v = r.body;
console.log('response.date=', v?.date);
console.log('fixtures count=', v?.fixtures?.length);
for(const f of (v?.fixtures ?? []).slice(0,5)){
  console.log('-', f.matchDateIso, '|', f.homeTeam, 'v', f.awayTeam);
}
