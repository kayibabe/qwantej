import { fmtMwk, fmtPercent, fmtSignedPercent } from '../../utils/format.ts';
import { pnlTone } from '../../utils/uiTone.ts';
import type { SlipAnalytics } from '../../utils/slipAnalytics.ts';
import { InfoHint, MetricCard, MetricGrid } from '../ui/DataCard.tsx';
import { signedMwk } from './format.ts';

/** Top-level KPI strip. Five cards keep the hierarchy compact on desktop. */
export function PerformanceMetrics({ analytics }: { analytics: SlipAnalytics }) {
  const settled = analytics.won + analytics.lost + analytics.voided;
  const avgPnlPerSlip = settled > 0 ? analytics.netPnl / settled : null;

  return (
    <MetricGrid>
      <MetricCard
        label="Net P&L"
        value={signedMwk(analytics.netPnl)}
        tone={pnlTone(analytics.netPnl)}
        infoKey="pnl"
        detail={
          <>
            {fmtMwk(analytics.returns)} gross returned ·{' '}
            {fmtMwk(analytics.settledStake)} settled stake
          </>
        }
      />
      <MetricCard
        label="ROI"
        value={fmtSignedPercent(analytics.roi)}
        tone={analytics.roi === null ? 'text-slate-600' : pnlTone(analytics.roi)}
        infoKey="roi"
        detail="Net P&L ÷ Win/Lost stake"
      />
      <MetricCard
        label="Hit rate"
        value={fmtPercent(analytics.hitRate)}
        detail={
          <>
            {analytics.won} won of {analytics.decided} decided ·{' '}
            {fmtPercent(analytics.voidRate)} void
            <InfoHint
              label="Hit rate"
              definition="Wins as a share of decided (Win/Lost) tickets. Void and open tickets are excluded."
              source="Settled archive · saved tickets"
            />
          </>
        }
      />
      <MetricCard
        label="Record"
        value={`${analytics.won} / ${analytics.lost} / ${analytics.voided}`}
        detail={
          <>
            Wins / losses / voids
            <InfoHint
              label="Settlement record"
              definition="Win, Lost and Void counts across saved tickets, including tickets still open elsewhere in the archive."
              source="Saved ticket settlement"
            />
          </>
        }
      />
      <MetricCard
        label="Avg P&L / ticket"
        value={avgPnlPerSlip === null ? '—' : signedMwk(avgPnlPerSlip)}
        tone={
          avgPnlPerSlip === null ? 'text-slate-600' : pnlTone(avgPnlPerSlip)
        }
        detail={
          <>
            Across {settled} settled tickets
            <InfoHint
              label="Average P&L per ticket"
              definition="Net settled profit divided by Win, Lost and Void tickets. Open tickets are excluded."
              source="Settled archive / saved tickets"
            />
          </>
        }
      />
    </MetricGrid>
  );
}
