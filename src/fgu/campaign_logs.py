"""Find a campaign's FGU chat log and serve its sessions and beat sheets.

FGU keeps one folder per campaign under its ``campaigns`` directory, each with
a ``chatlog.html``. ``FGU_CAMPAIGNS_DIR`` in ``.env`` points at that directory
(``%APPDATA%/SmiteWorks/Fantasy Grounds/campaigns`` on Windows,
``~/.smiteworks/fgdata/campaigns`` on Linux). A console campaign maps to the
FGU folder of the same name.
"""

import os
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Union

from src.fgu.beat_sheet import build_beat_sheet, session_overview
from src.fgu.chatlog_parser import load_sessions

CAMPAIGNS_DIR_ENV = "FGU_CAMPAIGNS_DIR"
CHATLOG_NAME = "chatlog.html"


class FguLogError(Exception):
    """A campaign's chat log cannot be found or read."""


def campaigns_dir() -> Path:
    """The FGU campaigns directory from the environment.

    Raises:
        FguLogError: When ``FGU_CAMPAIGNS_DIR`` is unset or not a directory.
    """
    raw = os.getenv(CAMPAIGNS_DIR_ENV, "").strip()
    if not raw:
        raise FguLogError(f"Set {CAMPAIGNS_DIR_ENV} in .env to FGU's campaigns folder.")
    path = Path(os.path.expandvars(os.path.expanduser(raw)))
    if not path.is_dir():
        raise FguLogError(f"{CAMPAIGNS_DIR_ENV} is not a folder: {path}")
    return path


def chatlog_path(campaign: str) -> Path:
    """The chat log of the FGU campaign folder named ``campaign``.

    The name must be a plain folder name directly under the campaigns
    directory; anything that would reach outside it is refused.

    Args:
        campaign: The FGU campaign folder name.

    Returns:
        The path to its ``chatlog.html``.

    Raises:
        FguLogError: When the name is unsafe, or the campaign or its log is
            missing.
    """
    name = campaign.strip()
    if not name or name in (".", "..") or any(sep in name for sep in ("/", "\\", "\0")):
        raise FguLogError(f"Not a campaign folder name: {campaign!r}")
    root = campaigns_dir().resolve()
    folder = (root / name).resolve()
    if folder.parent != root or not folder.is_dir():
        raise FguLogError(f"FGU has no campaign folder named '{name}'.")
    log = folder / CHATLOG_NAME
    if not log.is_file():
        raise FguLogError(f"The FGU campaign '{name}' has no chat log yet.")
    return log


def list_sessions(campaign: str) -> List[Dict[str, Union[str, int]]]:
    """The sessions in a campaign's chat log that have something in them.

    Args:
        campaign: The FGU campaign folder name.

    Returns:
        Newest first: ``date``, ``fights``, ``scenes`` and ``events``.
    """
    sessions = load_sessions(str(chatlog_path(campaign)))
    rows: List[Dict[str, Union[str, int]]] = []
    for date in sorted(sessions, reverse=True):
        if sessions[date]:
            rows.append({"date": date, **session_overview(sessions[date])})
    return rows


def beat_sheet_for(
    campaign: str, date: str, fight: Optional[int] = None, party: Sequence[str] = (),
) -> str:
    """The beat sheet of one session, or one fight of it.

    Args:
        campaign: The FGU campaign folder name.
        date: The session date, ``YYYY-MM-DD``.
        fight: Only this fight (1-based), or None for the whole session.
        party: The campaign's player characters, by name.

    Returns:
        The beat sheet text. DM whispers are never included.

    Raises:
        FguLogError: When the log or the session is missing.
        ValueError: When the session has no such fight.
    """
    sessions = load_sessions(str(chatlog_path(campaign)))
    if date not in sessions:
        raise FguLogError(f"The chat log has no session on {date}.")
    return build_beat_sheet(date, sessions[date], fight, False, party)
