from datetime import datetime, timezone

from app.api.v1.insights import CompetitionOption, default_competition_id


def option(comp_id: int, latest: str | None) -> CompetitionOption:
    return CompetitionOption(
        id=comp_id,
        name=f"League {comp_id}",
        country="Test",
        seasons=["2026"],
        completed_matches=10,
        latest_match_at=(
            datetime.fromisoformat(latest).replace(tzinfo=timezone.utc) if latest else None
        ),
    )


def test_default_scope_prefers_the_freshest_competition_not_alphabetical():
    competitions = [
        option(1, "2026-01-04T15:00:00"),
        option(2, "2026-12-13T18:30:00"),
        option(3, "2026-06-01T12:00:00"),
    ]

    assert default_competition_id(competitions) == 2


def test_default_scope_handles_missing_dates_and_empty_lists():
    assert default_competition_id([]) is None
    assert default_competition_id([option(7, None), option(8, None)]) == 7
    assert default_competition_id([option(7, None), option(8, "2026-12-01T10:00:00")]) == 8
