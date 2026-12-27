import 'dotenv/config';
import type { LedgerTicket } from '../src/types/ledger.ts';
import { clusteredMeanCi } from '../server/lib/selectionClv.ts';
import { readLedger } from '../server/lib/ticketLedger.ts';
import { pad, seededRandom } from './lib/cli.ts';

/**
 * Does the model's claimed edge predict the closing line?
 *
 * A model can be worse than the market on Brier and still carry information:
 * if tickets the model likes more systematically beat the close, the model
 * predicts the direction of price movement and deserves a small weight. If
 * edge and CLV are unrelated - or edge buys worse CLV - the model has no
 * forward-looking value and must stay out of the pick.
 *
 * Model edge here is joint model probability minus the joint de-vigged fair
 * probability of the same legs, in percentage points. CLV is the ledger's
 * placed-vs-close figure on the same ticket. Matchdays are the resampling unit
 * because tickets on one day share a book and a set of margins.
 *
 * Usage: npx tsx scripts/edge-clv.ts
 */

const MIN_BUCKET = 20;
const EDGE_BANDS: Array<{ label: string; min: number; max: number }> = [
  { label: 'edge < -10pp', min: Number.NEGATIVE_INFINITY, max: -10 },
  { label: 'edge -10..-5pp', min: -10, max: -5 },
  { label: 'edge -5..0pp', min: -5, max: 0 },
  { label: 'edge 0..+5pp', min: 0, max: 5 },
  { label: 'edge +5..+10pp', min: 5, max: 10 },
  { label: 'edge >= +10pp', min: 10, max: Number.POSITIVE_INFINITY },
];

interface Row {
  dateIso: string;
  edgePts: number;
  clvPct: number;
  odds: number;
  legCount: number;
  won: boolean;
}

function modelEdgePts(ticket: LedgerTicket): number | null {
  // Prefer the logged joint model probability; older tickets only kept the
  // model EV, which inverts back to the same joint probability. When neither
  // exists, rebuild the joint from the per-leg framework probabilities.
  let joint: number | null =
    typeof ticket.jointProbability === 'number'
      ? ticket.jointProbability
      : typeof ticket.ticketEv === 'number' && ticket.totalOdds > 1
        ? (ticket.ticketEv + 1) / ticket.totalOdds
        : null;
  if (
    joint === null &&
    ticket.legs.length > 0 &&
    ticket.legs.every(
      (leg) =>
        typeof leg.framework?.pModel === 'number' &&
        Number.isFinite(leg.framework.pModel)
    )
  ) {
    joint = ticket.legs.reduce(
      (product, leg) => product * (leg.framework?.pModel as number),
      1
    );
  }
  if (joint === null || !(joint > 0 && joint < 1)) return null;
  if (ticket.legs.length === 0) return null;
  let fairJoint = 1;
  for (const leg of ticket.legs) {
    const probability =
      typeof leg.framework?.pFair === 'number'
        ? leg.framework.pFair * 100
        : (leg.fairProbability ?? leg.impliedProbability);
    if (!(probability > 0)) return null;
    fairJoint *= probability / 100;
  }
  if (!(fairJoint > 0)) return null;
  return Math.round((joint - fairJoint) * 1000) / 10;
}

function pearson(xs: number[], ys: number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  const meanX = xs.reduce((sum, x) => sum + x, 0) / n;
  const meanY = ys.reduce((sum, y) => sum + y, 0) / n;
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let index = 0; index < n; index += 1) {
    const dx = xs[index] - meanX;
    const dy = ys[index] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  if (varX <= 0 || varY <= 0) return null;
  return cov / Math.sqrt(varX * varY);
}

/**
 * Matchday-clustered interval for Pearson r. Tickets on one day share a book,
 * so resampling individual tickets would understate the uncertainty.
 */
function clusterCorrelationCi(
  rows: Row[],
  iterations = 2000,
  random: () => number = Math.random
): [number, number] | null {
  const clusters = new Map<string, Row[]>();
  for (const row of rows) {
    const list = clusters.get(row.dateIso) ?? [];
    list.push(row);
    clusters.set(row.dateIso, list);
  }
  if (clusters.size < 3) return null;
  const keys = [...clusters.keys()];
  const values: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const sample: Row[] = [];
    for (let draw = 0; draw < keys.length; draw += 1) {
      sample.push(...clusters.get(keys[Math.floor(random() * keys.length)])!);
    }
    const r = pearson(
      sample.map((row) => row.edgePts),
      sample.map((row) => row.clvPct)
    );
    if (r !== null) values.push(r);
  }
  if (values.length === 0) return null;
  values.sort((a, b) => a - b);
  return [
    values[Math.floor(values.length * 0.025)],
    values[Math.floor(values.length * 0.975)],
  ];
}

function signed(value: number | null): string {
  if (value === null || Number.isNaN(value)) return '-';
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
}

async function main(): Promise<void> {
  const ledger = await readLedger();
  const decided = ledger.tickets.filter(
    (ticket) =>
      (ticket.status === 'Win' || ticket.status === 'Lost') &&
      typeof ticket.clvPct === 'number' &&
      Number.isFinite(ticket.clvPct)
  );

  const rows: Row[] = [];
  for (const ticket of decided) {
    const edgePts = modelEdgePts(ticket);
    if (edgePts === null) continue;
    rows.push({
      dateIso: ticket.dateIso,
      edgePts,
      clvPct: ticket.clvPct as number,
      odds: ticket.totalOdds,
      legCount: ticket.legCount,
      won: ticket.status === 'Win',
    });
  }

  console.log('EDGE vs CLV - does the model predict the closing line?');
  console.log(
    `${rows.length} decided tickets carry both a model edge and a closing quote ` +
      `(of ${ledger.tickets.length} total)`
  );
  const decidedAll = ledger.tickets.filter(
    (ticket) => ticket.status === 'Win' || ticket.status === 'Lost'
  );
  const withClv = decidedAll.filter(
    (ticket) => typeof ticket.clvPct === 'number'
  ).length;
  const withJoint = decidedAll.filter(
    (ticket) =>
      typeof ticket.jointProbability === 'number' ||
      typeof ticket.ticketEv === 'number'
  ).length;
  const withFairLegs = decidedAll.filter((ticket) =>
    ticket.legs.every((leg) => typeof leg.fairProbability === 'number')
  ).length;
  const withFrameworkLegs = decidedAll.filter(
    (ticket) =>
      ticket.legs.length > 0 &&
      ticket.legs.every((leg) => typeof leg.framework?.pModel === 'number')
  ).length;
  console.log(
    `coverage             : ${decidedAll.length} decided · ${withClv} with CLV · ` +
      `${withJoint} with a model joint · ${withFrameworkLegs} with framework legs · ` +
      `${withFairLegs} with fair legs`
  );

  const correlation = pearson(
    rows.map((row) => row.edgePts),
    rows.map((row) => row.clvPct)
  );
  console.log(
    `Pearson r(edge, CLV) : ${correlation === null ? 'not enough data' : correlation.toFixed(3)}`
  );
  const dates = [...new Set(rows.map((row) => row.dateIso))].sort();
  const midpoint = dates[Math.floor((dates.length - 1) / 2)] ?? '';
  const first = rows.filter((row) => row.dateIso <= midpoint);
  const second = rows.filter((row) => row.dateIso > midpoint);
  const halfOf = (list: Row[]): string => {
    const r = pearson(
      list.map((row) => row.edgePts),
      list.map((row) => row.clvPct)
    );
    return r === null
      ? `n=${list.length} not enough`
      : `n=${list.length} r=${r.toFixed(3)}`;
  };
  console.log(
    `split-half r         : H1 ${halfOf(first)} · H2 ${halfOf(second)} (split ${midpoint})`
  );
  const rCi = clusterCorrelationCi(
    rows,
    2000,
    seededRandom(`edge-clv|${rows.length}`)
  );
  console.log(
    `clustered 95% CI     : ${
      rCi ? `${rCi[0].toFixed(3)}..${rCi[1].toFixed(3)}` : 'not enough matchdays'
    }`
  );

  const strata = (title: string, groups: Map<string, Row[]>): void => {
    console.log('');
    console.log(title);
    for (const [label, list] of [...groups.entries()].sort((a, b) =>
      a[0].localeCompare(b[0])
    )) {
      if (list.length < 10) continue;
      const r = pearson(
        list.map((row) => row.edgePts),
        list.map((row) => row.clvPct)
      );
      console.log(
        `  ${label.padEnd(14)} n=${String(list.length).padStart(4)}  r=${r === null ? '-' : r.toFixed(3)}`
      );
    }
  };
  const byLegs = new Map<string, Row[]>();
  const byOdds = new Map<string, Row[]>();
  for (const row of rows) {
    const legKey = `${row.legCount} legs`;
    byLegs.set(legKey, [...(byLegs.get(legKey) ?? []), row]);
    const oddsKey = row.odds < 5 ? 'odds < 5' : row.odds < 20 ? 'odds 5-20' : 'odds 20+';
    byOdds.set(oddsKey, [...(byOdds.get(oddsKey) ?? []), row]);
  }
  strata('BY TICKET SHAPE - is the correlation just a leg-count effect?', byLegs);
  strata('BY PRICE LEVEL - or just a longshot effect?', byOdds);

  console.log('');
  console.log(
    [
      pad('edge band', 16),
      pad('n', 6, true),
      pad('mean CLV', 10, true),
      pad('95% CI', 17, true),
      pad('positive', 9, true),
      pad('ticket ROI', 11, true),
    ].join(' ')
  );
  console.log('-'.repeat(74));

  for (const band of EDGE_BANDS) {
    const list = rows.filter(
      (row) => row.edgePts >= band.min && row.edgePts < band.max
    );
    if (list.length === 0) continue;
    const mean =
      list.reduce((sum, row) => sum + row.clvPct, 0) / list.length;
    const ci =
      list.length >= MIN_BUCKET
        ? clusteredMeanCi(
            list.map((row) => ({ clusterId: row.dateIso, value: row.clvPct })),
            2000
          )
        : null;
    const positive = list.filter((row) => row.clvPct > 0).length;
    const roi =
      list.reduce((sum, row) => sum + (row.won ? row.odds : 0), 0) / list.length - 1;
    console.log(
      [
        pad(band.label, 16),
        pad(String(list.length), 6, true),
        pad(signed(mean), 10, true),
        pad(ci ? `${ci[0].toFixed(1)}..${ci[1].toFixed(1)}` : '-', 17, true),
        pad(`${positive}/${list.length}`, 9, true),
        pad(`${(roi * 100).toFixed(1)}%`, 11, true),
      ].join(' ')
    );
  }

  console.log('');
  console.log(
    'A positive correlation is the only reason to let the model influence a pick.'
  );
  console.log(
    'A flat or negative one means the claimed edge buys nothing - or worse - at the close.'
  );
}

main().catch((error) => {
  console.error('edge-clv failed', error);
  process.exitCode = 1;
});
