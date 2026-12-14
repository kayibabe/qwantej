"""Close band-mix cells left active by a retired policy.

Revision ID: d5a1c7e93b46
Revises: c9d8e7f6a5b4
"""

from alembic import op
import sqlalchemy as sa


revision = "d5a1c7e93b46"
down_revision = "c9d8e7f6a5b4"
branch_labels = None
depends_on = None


def upgrade():
    """Retire cells still marked active under a policy that no longer runs.

    Only the current POLICY_VERSION is ever evaluated, so an ``active`` row
    under any other policy version is a leftover rather than a live promotion.
    Two ``dynamic-roi-v1`` cells (n=35 at +38.3% ROI and n=48 at +21.6% ROI,
    both frozen 2026-10-18) were still reporting themselves active.

    Their evidence is untouched: ``last_sample_size`` and ``last_roi`` stay as
    recorded, and the day-by-day history remains in ``band_mix_lifecycle_events``.
    """
    bind = op.get_bind()
    if "band_mix_pair_states" not in sa.inspect(bind).get_table_names():
        return
    bind.execute(sa.text(
        "UPDATE band_mix_pair_states "
        "SET status = 'inactive', last_reason = 'SUPERSEDED_POLICY' "
        "WHERE status = 'active' "
        "AND policy_version <> 'qwant-market-h90-r350-n150-boot-v1'"
    ))


def downgrade():
    # The retired cells' original status is not recoverable from this table;
    # it was never written down anywhere else. Re-running the scan under the
    # old policy version would be required to restore it, which is not
    # supported. History lives in band_mix_lifecycle_events.
    pass
