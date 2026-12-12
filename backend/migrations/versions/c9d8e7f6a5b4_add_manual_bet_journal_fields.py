"""Add manual-bet details and append-only bookmaker movement records.

Revision ID: c9d8e7f6a5b4
Revises: b7c1e2f3a4d5
"""
from alembic import op
import sqlalchemy as sa


revision = "c9d8e7f6a5b4"
down_revision = "b7c1e2f3a4d5"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Money is rounded to cents at the storage boundary instead of remaining
    # binary floating-point values.
    op.alter_column(
        "bets", "stake", existing_type=sa.Float(), type_=sa.Numeric(18, 2),
        postgresql_using="ROUND(stake::numeric, 2)",
    )
    op.alter_column(
        "bets", "potential_return", existing_type=sa.Float(), type_=sa.Numeric(18, 2),
        postgresql_using="ROUND(potential_return::numeric, 2)",
    )
    op.alter_column(
        "bets", "actual_return", existing_type=sa.Float(), type_=sa.Numeric(18, 2),
        postgresql_using="ROUND(actual_return::numeric, 2)",
    )
    op.add_column("bets", sa.Column("bookmaker", sa.String(length=128), nullable=True))
    op.add_column("bets", sa.Column("currency", sa.String(length=3), nullable=True))
    op.add_column("bets", sa.Column("placed_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("bets", sa.Column("settled_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index("ix_bets_currency", "bets", ["currency"])

    op.create_table(
        "bankroll_events",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("bet_id", sa.Integer(), sa.ForeignKey("bets.id", ondelete="SET NULL"), nullable=True),
        sa.Column("event_type", sa.String(length=32), nullable=False),
        sa.Column("amount", sa.Numeric(18, 2), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("note", sa.String(length=512), nullable=True),
    )
    op.create_index("ix_bankroll_events_user_id", "bankroll_events", ["user_id"])
    op.create_index("ix_bankroll_events_bet_id", "bankroll_events", ["bet_id"])
    op.create_index("ix_bankroll_events_currency", "bankroll_events", ["currency"])
    op.create_index(
        "ix_bankroll_events_user_currency_time",
        "bankroll_events",
        ["user_id", "currency", "occurred_at"],
    )
    op.create_index(
        "uq_bankroll_events_opening_balance",
        "bankroll_events",
        ["user_id", "currency"],
        unique=True,
        postgresql_where=sa.text("event_type = 'opening_balance'"),
    )
    # Keep the movement history append-only on PostgreSQL. SQLite test databases
    # rely on application-level insert-only usage.
    op.execute(
        """CREATE OR REPLACE FUNCTION prevent_bankroll_event_mutation() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN
          RAISE EXCEPTION 'bankroll_events is append-only';
        END; $$"""
    )
    op.execute(
        """CREATE TRIGGER bankroll_events_insert_only
        BEFORE UPDATE OR DELETE ON bankroll_events
        FOR EACH ROW EXECUTE FUNCTION prevent_bankroll_event_mutation()"""
    )


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS bankroll_events_insert_only ON bankroll_events")
    op.execute("DROP FUNCTION IF EXISTS prevent_bankroll_event_mutation()")
    op.drop_index("ix_bankroll_events_user_currency_time", table_name="bankroll_events")
    op.drop_index("uq_bankroll_events_opening_balance", table_name="bankroll_events")
    op.drop_index("ix_bankroll_events_currency", table_name="bankroll_events")
    op.drop_index("ix_bankroll_events_bet_id", table_name="bankroll_events")
    op.drop_index("ix_bankroll_events_user_id", table_name="bankroll_events")
    op.drop_table("bankroll_events")
    op.drop_index("ix_bets_currency", table_name="bets")
    op.drop_column("bets", "placed_at")
    op.drop_column("bets", "settled_at")
    op.drop_column("bets", "currency")
    op.drop_column("bets", "bookmaker")
    op.alter_column(
        "bets", "stake", existing_type=sa.Numeric(18, 2), type_=sa.Float(),
        postgresql_using="stake::double precision",
    )
    op.alter_column(
        "bets", "potential_return", existing_type=sa.Numeric(18, 2), type_=sa.Float(),
        postgresql_using="potential_return::double precision",
    )
    op.alter_column(
        "bets", "actual_return", existing_type=sa.Numeric(18, 2), type_=sa.Float(),
        postgresql_using="actual_return::double precision",
    )
