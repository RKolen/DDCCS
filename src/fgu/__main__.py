"""Command line for FGU chat logs.

Usage (from the project root, with the project's virtualenv Python)::

    python -m src.fgu sessions <chatlog.html>
    python -m src.fgu beat-sheet <chatlog.html> --date YYYY-MM-DD [--fight N]
        [--party "Name,Name"] [--whispers]

``sessions`` lists each session date with its fight, scene and event counts.
``beat-sheet`` prints the outcome list a story is written from. Whispers are
private DM notes to one player and are left out unless ``--whispers`` is given.
"""

import argparse
import sys
from typing import List, Optional

from src.fgu.beat_sheet import build_beat_sheet, session_overview
from src.fgu.chatlog_parser import load_sessions


def _cmd_sessions(args: argparse.Namespace) -> None:
    """Print each session date with its counts."""
    for date, events in sorted(load_sessions(args.chatlog).items()):
        # A date with no events is FGU opened for prep: banners only.
        if not events:
            continue
        counts = session_overview(events)
        print(f"{date}  fights: {counts['fights']}  scenes: {counts['scenes']}  "
              f"events: {counts['events']}")


def _cmd_beat_sheet(args: argparse.Namespace) -> None:
    """Print the beat sheet for one session or fight."""
    sessions = load_sessions(args.chatlog)
    if args.date not in sessions:
        raise ValueError(f"The chat log has no session on {args.date}.")
    party = [name.strip() for name in (args.party or "").split(",") if name.strip()]
    print(build_beat_sheet(args.date, sessions[args.date], args.fight, args.whispers, party))


def _parser() -> argparse.ArgumentParser:
    """Build the argument parser."""
    parser = argparse.ArgumentParser(prog="python -m src.fgu", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    sessions = commands.add_parser("sessions", help="List the sessions in a chat log.")
    sessions.add_argument("chatlog", help="Path to the campaign's chatlog.html.")
    sessions.set_defaults(run=_cmd_sessions)

    sheet = commands.add_parser("beat-sheet", help="Print a session's beat sheet.")
    sheet.add_argument("chatlog", help="Path to the campaign's chatlog.html.")
    sheet.add_argument("--date", required=True, help="Session date, YYYY-MM-DD.")
    sheet.add_argument("--fight", type=int, help="Only this fight (1-based).")
    sheet.add_argument("--party",
                       help="Comma-separated player character names, for when the GM "
                            "rolled everyone's initiative.")
    sheet.add_argument("--whispers", action="store_true",
                       help="Keep DM whispers (private; never for shared stories).")
    sheet.set_defaults(run=_cmd_beat_sheet)
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    """Run one command.

    Args:
        argv: The arguments, without the program name. Defaults to sys.argv.

    Returns:
        0 on success, 1 when the log or session cannot be read.
    """
    args = _parser().parse_args(argv)
    # Names and items can be any Unicode; a Windows console is often cp1252.
    reconfigure = getattr(sys.stdout, "reconfigure", None)
    if callable(reconfigure):
        reconfigure(errors="replace")
    try:
        args.run(args)
    except (FileNotFoundError, ValueError) as exc:
        sys.stderr.write(f"[ERROR] {exc}\n")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
