import 'dotenv/config';
import { computeMatchVerdictPerformance } from '../server/lib/matchVerdictPerformance.ts';

async function main(): Promise<void> {
  const report = await computeMatchVerdictPerformance();
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
