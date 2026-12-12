"""Command line for working hand-off jobs from an agent CLI.

Usage (from the project root, with the project's virtualenv Python)::

    python -m src.handoff list
    python -m src.handoff claim <job id>
    python -m src.handoff complete <job id> --text-file <path> [--message <text>]
    python -m src.handoff complete <job id> --image-file <path> [--message <text>]
    python -m src.handoff revise <job id> --text-file <path> [--message <text>]
    python -m src.handoff references <job id> [--dir <folder>]
    python -m src.handoff fail <job id> --reason <text>
    python -m src.handoff lore <page> [--campaign <name>] [--query <words> | --all]

``claim`` prints the job and the prompt to work it from as JSON. ``lore``
prints what is known about a place for the campaign's world: the table's own
note on it (which wins), then the wiki page - its summary and section titles,
the sections matching ``--query``, or all of it. Output is ASCII-escaped JSON
so it survives any console encoding.
"""

import argparse
import json
import sys
from typing import Any, Dict, List, Optional

from src.ai.campaign_world import load_campaign_world
from src.handoff.handoff_client import (
    HandoffError,
    HandoffJob,
    claim_job,
    complete_image,
    complete_job,
    download_references,
    fail_job,
    fetch_prompt,
    get_job,
    list_waiting,
    revise_job,
)
from src.handoff.lore import lookup_lore
from src.handoff.runtime import prepare_environment
from src.utils.file_io import read_text_file


def _job_summary(job: HandoffJob) -> Dict[str, Any]:
    """Return the parts of a job worth printing.

    Args:
        job: The job.

    Returns:
        A JSON-ready summary.
    """
    return {"id": job.job_id, "type": job.job_type, "state": job.state, "label": job.label}


def _job_campaign(job: HandoffJob) -> str:
    """Return the campaign a job is for, as ``lore --campaign`` takes it.

    Args:
        job: The job.

    Returns:
        The campaign name (or its UUID when only that is known), or empty.
    """
    for holder in (job.request, job.request.get("story")):
        if isinstance(holder, dict):
            for key in ("campaignName", "campaignId"):
                value = holder.get(key)
                if isinstance(value, str) and value.strip():
                    return value.strip()
    return ""


def _print(data: Any) -> None:
    """Print data as ASCII-escaped JSON.

    Args:
        data: Anything json can encode.
    """
    print(json.dumps(data, indent=2))


def _cmd_list(_args: argparse.Namespace) -> None:
    """Print the open hand-off jobs."""
    _print([_job_summary(job) for job in list_waiting()])


def _cmd_claim(args: argparse.Namespace) -> None:
    """Claim a job and print it with its prompt.

    The prompt is built before the claim. Building it changes nothing, so if
    the console is down the job is still queued and can be claimed later; the
    other way round, a failed prompt left a claimed job nobody was working.
    """
    prompt = fetch_prompt(get_job(args.job_id))
    job = claim_job(args.job_id)
    _print({
        "job": _job_summary(job),
        "campaign": _job_campaign(job),
        "targetWords": prompt.target_words,
        "prompt": prompt.prompt,
        "references": [{"name": item.name, "url": item.url} for item in prompt.references],
    })


def _read_text(path: str) -> str:
    """Read the result text an agent wrote to a file.

    Args:
        path: The file path.

    Returns:
        The file's text.

    Raises:
        HandoffError: When the file does not exist.
    """
    text = read_text_file(path)
    if text is None:
        raise HandoffError(f"No such file: {path}")
    return text


def _cmd_complete(args: argparse.Namespace) -> None:
    """Complete a claimed job with a text file or a PNG."""
    if args.image_file:
        job = complete_image(args.job_id, args.image_file, args.message or "")
    else:
        job = complete_job(args.job_id, _read_text(args.text_file), args.message or "")
    _print(_job_summary(job))


def _cmd_references(args: argparse.Namespace) -> None:
    """Download a job's likeness portraits and print their paths."""
    _print(download_references(args.job_id, args.dir))


def _cmd_revise(args: argparse.Namespace) -> None:
    """Replace the text of a job in review with the text in a file."""
    text = _read_text(args.text_file)
    _print(_job_summary(revise_job(args.job_id, text, args.message or "")))


def _cmd_fail(args: argparse.Namespace) -> None:
    """Fail a claimed job with a reason."""
    _print(_job_summary(fail_job(args.job_id, args.reason)))


def _cmd_lore(args: argparse.Namespace) -> None:
    """Print setting lore for a page: the table's note, then the wiki."""
    world = None
    if args.campaign:
        world = load_campaign_world(args.campaign)
        if world is None:
            raise HandoffError(f"No campaign named '{args.campaign}' could be read from Drupal.")
    _print(lookup_lore(args.page, query=args.query or "", whole=args.all, world=world))


def _parser() -> argparse.ArgumentParser:
    """Build the argument parser.

    Returns:
        The parser, with one subcommand per operation.
    """
    parser = argparse.ArgumentParser(prog="python -m src.handoff", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    commands.add_parser("list", help="List open hand-off jobs.").set_defaults(run=_cmd_list)

    claim = commands.add_parser("claim", help="Claim a job and print its prompt.")
    claim.add_argument("job_id")
    claim.set_defaults(run=_cmd_claim)

    complete = commands.add_parser("complete", help="Complete a claimed job.")
    complete.add_argument("job_id")
    written = complete.add_mutually_exclusive_group(required=True)
    written.add_argument("--text-file", help="UTF-8 file holding the result text.")
    written.add_argument("--image-file", help="PNG the agent drew for a portrait or a scene.")
    complete.add_argument("--message", help="Summary for the activity bar.")
    complete.set_defaults(run=_cmd_complete)

    revise = commands.add_parser("revise", help="Rewrite the text of a job in review.")
    revise.add_argument("job_id")
    revise.add_argument("--text-file", required=True, help="UTF-8 file holding the revised text.")
    revise.add_argument("--message", help="Summary for the activity bar.")
    revise.set_defaults(run=_cmd_revise)

    references = commands.add_parser("references", help="Download a job's likeness portraits.")
    references.add_argument("job_id")
    references.add_argument(
        "--dir",
        help="Folder to write under. Defaults to the system temp folder.",
    )
    references.set_defaults(run=_cmd_references)

    fail = commands.add_parser("fail", help="Fail a claimed job.")
    fail.add_argument("job_id")
    fail.add_argument("--reason", required=True, help="Why the work could not be finished.")
    fail.set_defaults(run=_cmd_fail)

    lore = commands.add_parser("lore", help="Look a place or topic up for a campaign's world.")
    lore.add_argument("page", help="Wiki page title, e.g. a city or a district.")
    lore.add_argument(
        "--campaign",
        help="The job's campaign: its world notes and its own wiki. Omit for the default wiki.",
    )
    pick = lore.add_mutually_exclusive_group()
    pick.add_argument("--query", help="Words to find; prints the best-matching sections.")
    pick.add_argument("--all", action="store_true", help="Print every section.")
    lore.set_defaults(run=_cmd_lore)

    return parser


def main(argv: Optional[List[str]] = None) -> int:
    """Run one hand-off command.

    Args:
        argv: The arguments, without the program name. Defaults to sys.argv.

    Returns:
        The process exit code: 0 on success, 1 on a hand-off error.
    """
    args = _parser().parse_args(argv)
    prepare_environment()
    try:
        args.run(args)
    except HandoffError as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
