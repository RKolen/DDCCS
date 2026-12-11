"""Claim, read and complete jobs handed off to an agent CLI.

A hand-off job sits on Drupal's ``dnd_handoff`` queue, which nothing in Drupal
processes. An agent CLI (tested with Claude Code) takes the processor's place:

1. ``claim_job`` - take a queued hand-off job, so no other session works it.
2. ``fetch_prompt`` - the prompt the local runner would have used, built by the
   console's own helper, so a hand-off result and a local one cannot drift.
3. ``complete_job`` / ``fail_job`` - write the outcome back, where the job
   type's own processor would have stored it.
4. ``revise_job`` - replace the text of a result still in review, when the
   operator asks the same session for changes.

Every call raises on failure rather than degrading: the agent acts on what
these return, so a silent empty result would be worse than an error.
"""

import json
import os
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List

import requests
from dotenv import load_dotenv

from src.integration.drupal_graphql import DrupalGraphQLError, mutate_drupal

# The runner name Drupal reports for jobs handed off to an agent.
AGENT_RUNNER = "agent"

# Job fields read back after every operation.
_JOB_FIELDS = "id type runner state label message request result"

# The console route that builds a hand-off job's prompt.
_PROMPT_ROUTE = "/api/handoff-prompt"

# Seconds to wait for the console to build a prompt; it calls no model.
_PROMPT_TIMEOUT = 30

_PROJECT_ROOT = Path(__file__).resolve().parents[2]


class HandoffError(Exception):
    """Raised when a hand-off operation cannot be carried out."""


@dataclass(frozen=True)
class HandoffJob:
    """One job as Drupal reports it.

    Attributes:
        job_id: The job id.
        job_type: The job type plugin id, e.g. ``dnd_story_generation``.
        runner: ``agent`` for a hand-off job, ``local`` otherwise.
        state: queued, processing, success or failure.
        label: The display name from the activity bar.
        request: The payload the job was queued with.
    """

    job_id: str
    job_type: str
    runner: str
    state: str
    label: str
    request: Dict[str, Any]


@dataclass(frozen=True)
class HandoffPrompt:
    """What a hand-off job should be worked from.

    Attributes:
        prompt: The prompt, as the local runner would have sent it.
        target_words: The target length in words.
        result: Result fields the job type stores besides the generated text.
    """

    prompt: str
    target_words: int
    result: Dict[str, Any]


def prepare_environment() -> None:
    """Load the project's settings for a hand-off run.

    An agent's shell has none of what ``start.sh`` / ``start.ps1`` export,
    so this loads ``.env`` from the project root and, when ``MKCERT_CA`` is
    unset, asks mkcert where its CA lives so the DDEV certificate verifies.
    Values already in the environment win.
    """
    load_dotenv(_PROJECT_ROOT / ".env", override=False)
    if os.environ.get("MKCERT_CA"):
        return
    mkcert = shutil.which("mkcert")
    if mkcert is None:
        return
    try:
        caroot = subprocess.run(
            [mkcert, "-CAROOT"], capture_output=True, text=True, check=True, timeout=10
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return
    ca_file = Path(caroot) / "rootCA.pem"
    if caroot and ca_file.is_file():
        os.environ["MKCERT_CA"] = str(ca_file)


def _console_url() -> str:
    """Return the console's base URL from GATSBY_HOST and GATSBY_PORT.

    Raises:
        HandoffError: When either is unset.
    """
    host = os.environ.get("GATSBY_HOST", "").strip()
    port = os.environ.get("GATSBY_PORT", "").strip()
    if not host or not port:
        raise HandoffError("GATSBY_HOST and GATSBY_PORT must be set in .env to reach the console.")
    return f"http://{host}:{port}"


def _run(operation: str, field: str, variables: Dict[str, Any]) -> Dict[str, Any]:
    """Run one job operation against Drupal and return the job it reports.

    Args:
        operation: The GraphQL document.
        field: The top-level field holding the job.
        variables: The operation variables.

    Returns:
        The job record.

    Raises:
        HandoffError: When Drupal rejects the operation or returns no job.
    """
    try:
        data = mutate_drupal(operation, variables)
    except DrupalGraphQLError as exc:
        raise HandoffError(str(exc)) from exc
    job = data.get(field)
    if not isinstance(job, dict):
        raise HandoffError(f"Drupal returned no job for {field}.")
    return job


def _to_job(record: Dict[str, Any]) -> HandoffJob:
    """Turn a Drupal job record into a HandoffJob.

    Args:
        record: The job record from GraphQL.

    Returns:
        The job, with its request decoded.
    """
    raw = record.get("request") or "{}"
    try:
        request = json.loads(raw)
    except json.JSONDecodeError:
        request = {}
    return HandoffJob(
        job_id=str(record.get("id", "")),
        job_type=str(record.get("type", "")),
        runner=str(record.get("runner", "")),
        state=str(record.get("state", "")),
        label=str(record.get("label", "")),
        request=request if isinstance(request, dict) else {},
    )


def get_job(job_id: str) -> HandoffJob:
    """Read one job.

    Args:
        job_id: The job id.

    Returns:
        The job.

    Raises:
        HandoffError: When there is no such job.
    """
    query = f"query($id: String!) {{ aiJob(id: $id) {{ {_JOB_FIELDS} }} }}"
    return _to_job(_run(query, "aiJob", {"id": job_id}))


def list_waiting() -> List[HandoffJob]:
    """List hand-off jobs that are queued or being worked.

    Returns:
        The open hand-off jobs, most recent first.

    Raises:
        HandoffError: When Drupal cannot be read.
    """
    query = (
        "query { aiJobs(states: [\"queued\", \"processing\"], limit: 50) "
        f"{{ {_JOB_FIELDS} }} }}"
    )
    try:
        data = mutate_drupal(query)
    except DrupalGraphQLError as exc:
        raise HandoffError(str(exc)) from exc
    records = data.get("aiJobs") or []
    jobs = [_to_job(record) for record in records if isinstance(record, dict)]
    return [job for job in jobs if job.runner == AGENT_RUNNER]


def claim_job(job_id: str) -> HandoffJob:
    """Claim a queued hand-off job.

    Args:
        job_id: The job id.

    Returns:
        The claimed job.

    Raises:
        HandoffError: When the job is not a queued hand-off job.
    """
    mutation = f"mutation($id: String!) {{ claimHandoffJob(id: $id) {{ {_JOB_FIELDS} }} }}"
    return _to_job(_run(mutation, "claimHandoffJob", {"id": job_id}))


def fetch_prompt(job: HandoffJob) -> HandoffPrompt:
    """Ask the console for the prompt the local runner would have used.

    Args:
        job: The job to build the prompt for.

    Returns:
        The prompt, target length and result fields.

    Raises:
        HandoffError: When the console is unreachable or cannot build it.
    """
    url = _console_url() + _PROMPT_ROUTE
    try:
        response = requests.post(
            url,
            json={"type": job.job_type, "request": job.request},
            timeout=_PROMPT_TIMEOUT,
        )
    except requests.RequestException as exc:
        raise HandoffError(f"Could not reach the console at {url}: {exc}") from exc
    try:
        body = response.json()
    except ValueError as exc:
        raise HandoffError(f"The console returned no JSON ({response.status_code}).") from exc
    if not response.ok or not isinstance(body, dict):
        error = body.get("error") if isinstance(body, dict) else None
        reason = error or response.status_code
        raise HandoffError(f"The console could not build the prompt: {reason}")
    result = body.get("result")
    return HandoffPrompt(
        prompt=str(body.get("prompt", "")),
        target_words=int(body.get("targetWords", 0) or 0),
        result=result if isinstance(result, dict) else {},
    )


def complete_job(job_id: str, text: str, message: str = "") -> HandoffJob:
    """Complete a claimed hand-off job with the text the agent wrote.

    The stored result is the job type's own shape: the fields the console's
    prompt route reports for this job, plus ``text``. That is what makes a
    completed hand-off indistinguishable from a local result in review.

    Args:
        job_id: The job id.
        text: The generated text.
        message: The summary for the activity bar.

    Returns:
        The completed job.

    Raises:
        HandoffError: When the text is empty or the job is not claimed.
    """
    text = text.strip()
    if not text:
        raise HandoffError("Refusing to complete a hand-off with empty text.")
    prompt = fetch_prompt(get_job(job_id))
    result = {**prompt.result, "text": text}
    summary = message.strip() or f"Written by the agent ({len(text)} characters)."
    mutation = (
        "mutation($id: String!, $result: String!, $message: String) "
        "{ completeHandoffJob(id: $id, result: $result, message: $message) "
        f"{{ {_JOB_FIELDS} }} }}"
    )
    variables = {"id": job_id, "result": json.dumps(result), "message": summary}
    return _to_job(_run(mutation, "completeHandoffJob", variables))


def revise_job(job_id: str, text: str, message: str = "") -> HandoffJob:
    """Replace the text of a finished hand-off result still waiting for review.

    How "Ask for changes" lands: the session that wrote the result rewrites
    it from the operator's notes. Drupal keeps every other result field and
    leaves the result pending review.

    Args:
        job_id: The job id.
        text: The rewritten text.
        message: The summary for the activity bar.

    Returns:
        The revised job.

    Raises:
        HandoffError: When the text is empty or the job is not in review.
    """
    text = text.strip()
    if not text:
        raise HandoffError("Refusing to revise a hand-off with empty text.")
    summary = message.strip() or f"Revised by the agent ({len(text)} characters)."
    mutation = (
        "mutation($id: String!, $text: String!, $message: String) "
        "{ reviseHandoffJob(id: $id, text: $text, message: $message) "
        f"{{ {_JOB_FIELDS} }} }}"
    )
    variables = {"id": job_id, "text": text, "message": summary}
    return _to_job(_run(mutation, "reviseHandoffJob", variables))


def fail_job(job_id: str, reason: str) -> HandoffJob:
    """Fail a claimed hand-off job.

    Args:
        job_id: The job id.
        reason: Why the work could not be finished.

    Returns:
        The failed job.

    Raises:
        HandoffError: When no reason is given or the job is not claimed.
    """
    reason = reason.strip()
    if not reason:
        raise HandoffError("A failed hand-off needs a reason.")
    mutation = (
        "mutation($id: String!, $reason: String!) "
        f"{{ failHandoffJob(id: $id, reason: $reason) {{ {_JOB_FIELDS} }} }}"
    )
    return _to_job(_run(mutation, "failHandoffJob", {"id": job_id, "reason": reason}))
