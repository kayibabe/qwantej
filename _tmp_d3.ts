import 'dotenv/config';
import { getTodayFixtures } from './server/api.ts';
const r: any = await getTodayFixtures({ date: '2026-12-30' });
const v = r.body ?? r.value ?? r.data;
console.log('date', v?.date, 'displayDate', v?.displayDate);
console.log('fixtures', v?.fixtures?.length);
for(const f of (v?.fixtures ?? []).slice(0,3)){
  console.log('-', f.matchDateIso, '|', f.homeTeam, 'v', f.awayTeam, '|', f.kickoffTime);
}
