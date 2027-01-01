import 'dotenv/config';
import { buildAiAgentReport } from '../server/lib/aiAgentDesk.ts';

const dateIso = process.argv[2] && /^\d{4}-\d{2}-\d{2}$/.test(process.argv[2])
  ? process.argv[2]
  : new Date().toISOString().slice(0, 10);

async function main(): Promise<void> {
  const report = await buildAiAgentReport(dateIso, []);
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
