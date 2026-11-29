"""Unit tests for src.fgu.campaign_logs and the sidecar's /fgu routes.

A temporary FGU campaigns folder holds one synthetic Example Campaign chat
log; FGU_CAMPAIGNS_DIR points at it for the duration of each test.
"""

import os
import tempfile
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator
from unittest.mock import patch

from fastapi import HTTPException

from tests.test_helpers import import_module, setup_test_environment

setup_test_environment()

logs = import_module("src.fgu.campaign_logs")
routes = import_module("src.sidecar.fgu_routes")
models = import_module("src.sidecar.models")

_LOG = "<br />\n".join([
    '<a name="2026-03-01" /><b>Session started at 2026-03-01 / 18:00</b>',
    "Fantasy Grounds - v5.1.15 (2026-10-28)",
    '<a name="2026-03-07" /><b>Session started at 2026-03-07 / 18:00</b>',
    "[INIT] Gandalf the Grey (+2) [ = 14]",
    "[INIT] Orc 1 [ = 9]",
    "[ROUND 1]",
    "[TURN] Gandalf the Grey",
    "[Attack (R)] Fire Bolt [18][Gandalf the Grey]-&#62; [Orc 1][HIT]",
    "[Damage (R)] Fire Bolt [11][Gandalf the Grey]-&#62; [Orc 1][STATUS: Dying]",
    "-&#62; Gandalf the Grey: A secret for you alone.",
]) + "<br />\n"


@contextmanager
def _campaigns() -> Iterator[str]:
    """A campaigns folder with an Example Campaign log and an empty campaign,
    with FGU_CAMPAIGNS_DIR pointing at it."""
    with tempfile.TemporaryDirectory() as root:
        folder = Path(root) / "Example Campaign"
        folder.mkdir()
        (folder / "chatlog.html").write_text(_LOG, encoding="utf-8")
        (Path(root) / "No Log Yet").mkdir()
        with patch.dict(os.environ, {"FGU_CAMPAIGNS_DIR": root}):
            yield root


def test_sessions_and_beat_sheet() -> None:
    """Sessions come newest first without empty dates; the sheet drops whispers."""
    print("\n[TEST] sessions and beat sheet")
    with _campaigns():
        rows = logs.list_sessions("Example Campaign")
        # The whisper after the fight is an event in a scene of its own.
        assert rows == [{"date": "2026-03-07", "fights": 1, "scenes": 1, "events": 7}], rows
        text = logs.beat_sheet_for("Example Campaign", "2026-03-07", 1, ["Gandalf the Grey"])
        assert "Orc 1 falls to Gandalf the Grey's Fire Bolt" in text
        assert "secret" not in text, "whispers are never imported"
    print("  [OK] Sessions listed, beat sheet built")


def test_unsafe_or_missing_campaigns_are_refused() -> None:
    """Names that reach outside the folder, or have no log, are errors."""
    print("\n[TEST] unsafe and missing campaigns")
    with _campaigns():
        for name in ("..", "../Example Campaign", "Example Campaign/..", "", "Nope", "No Log Yet"):
            try:
                logs.chatlog_path(name)
            except logs.FguLogError:
                continue
            raise AssertionError(f"{name!r} must be refused")
    with patch.dict(os.environ, {"FGU_CAMPAIGNS_DIR": ""}):
        try:
            logs.campaigns_dir()
        except logs.FguLogError as exc:
            assert "FGU_CAMPAIGNS_DIR" in str(exc)
        else:
            raise AssertionError("An unset FGU_CAMPAIGNS_DIR must be reported")
    print("  [OK] Traversal, missing folders and unset config refused")


def test_routes_answer_and_map_errors() -> None:
    """The sidecar routes return the data, 404 for a missing log, 400 for a bad fight."""
    print("\n[TEST] sidecar routes")
    with _campaigns():
        listed = routes.fgu_sessions_endpoint(models.FguSessionsRequest(campaign="Example Campaign"))
        assert listed.sessions[0].date == "2026-03-07"
        sheet = routes.fgu_beat_sheet_endpoint(models.FguBeatSheetRequest(
            campaign="Example Campaign", date="2026-03-07"))
        assert sheet.beat_sheet.startswith("SESSION 2026-03-07")
        for request, status in (
            (models.FguBeatSheetRequest(campaign="Nope", date="2026-03-07"), 404),
            (models.FguBeatSheetRequest(campaign="Example Campaign", date="2026-03-07",
                                        fight=5), 400),
        ):
            try:
                routes.fgu_beat_sheet_endpoint(request)
            except HTTPException as exc:
                assert exc.status_code == status, (request, exc.status_code)
            else:
                raise AssertionError(f"Expected HTTP {status}")
    print("  [OK] Data returned, errors mapped to 404 and 400")


def run_all_tests() -> None:
    """Run every FGU campaign log test."""
    test_sessions_and_beat_sheet()
    test_unsafe_or_missing_campaigns_are_refused()
    test_routes_answer_and_map_errors()
    print("\n[PASS] All FGU campaign log tests passed.")


if __name__ == "__main__":
    run_all_tests()
