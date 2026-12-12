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

import base64
import json
import os
import re
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import requests
from PIL import Image, ImageDraw, ImageFont

from src.handoff.skin_color import head_crop
from src.integration.drupal_graphql import DrupalGraphQLError, mutate_drupal

# The runner name Drupal reports for jobs handed off to an agent.
AGENT_RUNNER = "agent"

# Job fields read back after every operation.
_JOB_FIELDS = "id type runner state label message request result"

# The console route that builds a hand-off job's prompt.
_PROMPT_ROUTE = "/api/handoff-prompt"

# Seconds to wait for the console to build a prompt; it calls no model.
_PROMPT_TIMEOUT = 30

# Seconds to wait while downloading one reference portrait.
_REFERENCE_TIMEOUT = 60

# A reference larger than this is refused rather than written to disk.
_REFERENCE_BYTES = 12 * 1024 * 1024

# The image tool accepts five portrait files and rejects a sixth. Originals
# are also several megabytes each, which that same call rejects, so each
# file is rewritten as a small JPEG before it is printed.
_REFERENCE_SLOTS = 5
_REFERENCE_EDGE = 768
_JPEG_QUALITY = 85

# A gap between faces that share one file, so two portraits do not blend.
_SHEET_GAP = 16

# Species whose faces are easy to swap when they share one picture.
# They keep their own file while anyone else can share the last one.
_OWN_FILE_SPECIES = frozenset({
    "human", "elf", "half-elf", "tiefling", "aasimar", "changeling",
})

# PNG signature. An image hand-off only accepts a PNG.
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"

_JOB_ID = re.compile(r"^[0-9]+$")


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
class HandoffReference:
    """One portrait an image hand-off may look at.

    Attributes:
        name: Who the portrait is of.
        url: Where the file can be downloaded.
        species: The character's species, printed on the file and used to keep similar faces apart.
        lineage: The character's lineage, printed on the file with the species.
    """

    name: str
    url: str
    species: str = ""
    lineage: str = ""


@dataclass(frozen=True)
class HandoffPrompt:
    """What a hand-off job should be worked from.

    Attributes:
        prompt: The prompt, as the local runner would have sent it.
        target_words: The target length in words. Zero for an image job.
        result: Result fields the job type stores besides the generated work.
        references: Portraits to download for an image job. Empty for a story.
    """

    prompt: str
    target_words: int
    result: Dict[str, Any]
    references: Tuple[HandoffReference, ...] = ()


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
        references=_references(body.get("references")),
    )


def _references(raw: Any) -> Tuple[HandoffReference, ...]:
    """Read the portrait list the console attached to a prompt.

    Args:
        raw: The ``references`` value from the prompt response.

    Returns:
        The portraits that have both a name and a URL.
    """
    if not isinstance(raw, list):
        return ()
    found: List[HandoffReference] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name", "")).strip()
        url = str(item.get("url", "")).strip()
        species = str(item.get("species", "")).strip()
        lineage = str(item.get("lineage", "")).strip()
        if name and url:
            found.append(HandoffReference(
                name=name, url=url, species=species, lineage=lineage,
            ))
    return tuple(found)


def _job_directory(job_id: str, directory: Optional[str]) -> Path:
    """Return the temp folder a job's image files may be written to.

    Args:
        job_id: The job id. Digits only, so it cannot escape the temp folder.
        directory: A folder the caller named, or None for the default.

    Returns:
        The folder, created if needed.

    Raises:
        HandoffError: When the job id is not digits.
    """
    if not _JOB_ID.match(job_id):
        raise HandoffError("The job id must be digits.")
    folder = Path(directory) if directory else Path(tempfile.gettempdir()) / "ddccs-handoff"
    target = folder / f"job-{job_id}"
    target.mkdir(parents=True, exist_ok=True)
    return target


def _safe_filename(name: str, index: int) -> str:
    """Return a filename that keeps the portrait's name and nothing else.

    Args:
        name: The portrait's name.
        index: Its position in the list, so two of the same name do not collide.

    Returns:
        A ``.png`` filename.
    """
    cleaned = "".join(char if char.isalnum() else "_" for char in name).strip("_")
    stem = (cleaned or "reference")[:40]
    return f"{index}-{stem}.png"


def download_references(job_id: str, directory: Optional[str] = None) -> Dict[str, Any]:
    """Download a job's likeness portraits into a temp folder.

    The session does not fetch Drupal itself. This reads the portraits the
    console listed, writes a small JPEG of each outside the repository, and
    keeps the printed list to five files so the image tool will take them.

    Args:
        job_id: The job id.
        directory: A folder to write under, or None for the system temp folder.

    Returns:
        The folder, the portraits that saved, and the names that were skipped.
        A failed download is not something to repair.
    """
    prompt = fetch_prompt(get_job(job_id))
    folder = _job_directory(job_id, directory)
    fitted: List[Dict[str, str]] = []
    skipped: List[str] = []
    for index, reference in enumerate(prompt.references, start=1):
        raw = folder / _safe_filename(reference.name, index)
        dest = raw.with_suffix(".jpg")
        try:
            _download(reference.url, raw)
            _prepare_portrait(raw, dest, reference.name, reference.species, reference.lineage)
        except HandoffError:
            skipped.append(reference.name)
            continue
        fitted.append({
            "name": reference.name,
            "path": str(dest),
            "species": reference.species,
            "lineage": reference.lineage,
        })
    return {
        "directory": str(folder),
        "references": _pack_references(fitted),
        "skipped": skipped,
    }


def _portrait_label(name: str, species: str, lineage: str) -> str:
    """The label printed on a portrait: the name, then the record.

    Args:
        name: Who the portrait is.
        species: The species field, possibly empty.
        lineage: The lineage field, possibly empty.

    Returns:
        The name, with lineage and species when the record has them.
    """
    kind = " ".join(part for part in (lineage.strip(), species.strip()) if part)
    who = name.strip() or "reference"
    return f"{who} — {kind}" if kind else who


def _prepare_portrait(raw: Path, dest: Path, name: str, species: str, lineage: str) -> None:
    """Replace a downloaded portrait with a small JPEG labelled from the record.

    Args:
        raw: The file just downloaded.
        dest: Where the JPEG is written.
        name: The person this portrait is.
        species: The species field.
        lineage: The lineage field.

    Raises:
        HandoffError: When the portrait cannot be read.
    """
    try:
        _fit_portrait(raw, dest, _portrait_label(name, species, lineage))
    except HandoffError:
        dest.unlink(missing_ok=True)
        raise
    finally:
        raw.unlink(missing_ok=True)


def _fit_portrait(source: Path, dest: Path, label: str) -> None:
    """Write one portrait as a JPEG the image tool will take.

    The file is the person's head, so a creature beside them in the
    original portrait is not sent. The image tool does not see the
    filename, so the label is printed on a bar under the picture. The
    same record always prints the same label.

    Args:
        source: The downloaded portrait.
        dest: Where the JPEG is written.
        label: The name and species to print.

    Raises:
        HandoffError: When the file is not a readable image.
    """
    try:
        with Image.open(source) as image:
            frame = head_crop(image.convert("RGB"))
            frame.thumbnail((_REFERENCE_EDGE, _REFERENCE_EDGE), Image.Resampling.LANCZOS)
            labelled = _with_name(frame, label)
            labelled.save(dest, "JPEG", quality=_JPEG_QUALITY)
    except OSError as exc:
        raise HandoffError(f"Could not prepare {source.name}: {exc}") from exc


def _with_name(frame: Image.Image, name: str) -> Image.Image:
    """Return the portrait with the label on a bar underneath.

    Args:
        frame: The fitted portrait.
        name: The label to print.

    Returns:
        A new image. The portrait itself is unchanged.
    """
    label = name.strip() or "reference"
    bar_height = max(28, frame.width // 16)
    labelled = Image.new("RGB", (frame.width, frame.height + bar_height), (0, 0, 0))
    labelled.paste(frame, (0, 0))
    draw = ImageDraw.Draw(labelled)
    font = _label_font(max(14, bar_height - 10))
    box = draw.textbbox((0, 0), label, font=font)
    text_width = box[2] - box[0]
    text_height = box[3] - box[1]
    origin_x = max(4, (frame.width - text_width) // 2)
    origin_y = frame.height + max(2, (bar_height - text_height) // 2)
    draw.text((origin_x, origin_y), label, fill=(255, 255, 255), font=font)
    return labelled


def _label_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """Return a font large enough for a name bar.

    Args:
        size: The font size in pixels.

    Returns:
        A truetype face when the machine has one, otherwise Pillow's default.
    """
    candidates = [
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"),
    ]
    windir = os.environ.get("WINDIR", "").strip()
    if windir:
        candidates.insert(0, Path(windir) / "Fonts" / "arial.ttf")
    for path in candidates:
        if path.is_file():
            return ImageFont.truetype(str(path), size)
    return ImageFont.load_default()


def _needs_own_file(item: Dict[str, str]) -> bool:
    """Whether this face is too easy to swap if it shares a picture.

    Args:
        item: One fitted portrait, with its species when the brief sent one.

    Returns:
        True for a human, an elf, a tiefling, and anyone whose species is unknown.
    """
    species = item.get("species", "").strip().lower()
    return species == "" or species in _OWN_FILE_SPECIES


def _sheet_members(fitted: List[Dict[str, str]]) -> List[Dict[str, str]]:
    """Choose who shares the last file.

    A human and a tiefling in one picture get drawn as one person. Those
    faces keep their own file. The shared file takes people who cannot be
    mistaken for each other, and only then anyone left over.

    Args:
        fitted: One small JPEG per downloaded portrait, in list order.

    Returns:
        The portraits that share the last file, in list order.
    """
    overflow = len(fitted) - (_REFERENCE_SLOTS - 1)
    distinct = [item for item in fitted if not _needs_own_file(item)]
    confusable = [item for item in fitted if _needs_own_file(item)]
    chosen: List[Dict[str, str]] = []
    for pool in (distinct, confusable):
        while pool and len(chosen) < overflow:
            chosen.append(pool.pop(0))
    return chosen


def _pack_references(fitted: List[Dict[str, str]]) -> List[Dict[str, str]]:
    """Keep every face inside the number of files the image tool accepts.

    Args:
        fitted: One small JPEG per downloaded portrait, in list order.

    Returns:
        At most five files. A longer list puts some faces side by side in
        the last file, left to right, with a gap between them.
    """
    if len(fitted) <= _REFERENCE_SLOTS:
        return fitted
    shared = {id(item) for item in _sheet_members(fitted)}
    solo = [item for item in fitted if id(item) not in shared]
    sheet = [item for item in fitted if id(item) in shared]
    return [*solo, _combine_portraits(sheet)]


def _combine_portraits(items: List[Dict[str, str]]) -> Dict[str, str]:
    """Place the remaining faces side by side in one JPEG.

    Args:
        items: The portraits that would not fit in their own files.

    Returns:
        The combined file. Its name lists the faces left to right.

    Raises:
        HandoffError: When one of those files cannot be read.
    """
    frames = _open_frames(items)
    height = max(frame.height for frame in frames)
    gaps = _SHEET_GAP * (len(frames) - 1)
    width = sum(frame.width for frame in frames) + gaps
    sheet = Image.new("RGB", (width, height), (0, 0, 0))
    offset = 0
    for frame in frames:
        top = (height - frame.height) // 2
        sheet.paste(frame, (offset, top))
        offset += frame.width + _SHEET_GAP
        frame.close()
    dest = Path(items[0]["path"]).with_name("faces.jpg")
    sheet.save(dest, "JPEG", quality=_JPEG_QUALITY)
    for item in items:
        Path(item["path"]).unlink(missing_ok=True)
    return {"name": ", ".join(item["name"] for item in items), "path": str(dest)}


def _open_frames(items: List[Dict[str, str]]) -> List[Image.Image]:
    """Open the portraits that share one file.

    Args:
        items: The portraits to place, in order.

    Returns:
        An RGB image per portrait.

    Raises:
        HandoffError: When one of them cannot be read.
    """
    frames: List[Image.Image] = []
    try:
        for item in items:
            frames.append(Image.open(item["path"]).convert("RGB"))
    except OSError as exc:
        for frame in frames:
            frame.close()
        raise HandoffError(f"Could not prepare the shared portrait: {exc}") from exc
    return frames


def _download(url: str, path: Path) -> None:
    """Save one http(s) URL to a file, refusing anything oversized.

    Args:
        url: The portrait URL.
        path: Where to write it.

    Raises:
        HandoffError: When the URL is not http(s), or the download fails.
    """
    if not url.startswith(("http://", "https://")):
        raise HandoffError(f"Refusing to download a non-http portrait: {url}")
    ca_bundle = os.environ.get("MKCERT_CA", "").strip()
    try:
        with requests.get(
            url, timeout=_REFERENCE_TIMEOUT, stream=True, verify=ca_bundle or True,
        ) as response:
            response.raise_for_status()
            _write_download(response, path, url)
    except requests.RequestException as exc:
        raise HandoffError(f"Could not download {url}: {exc}") from exc


def _write_download(response: requests.Response, path: Path, url: str) -> None:
    """Write a streamed response, refusing an empty or oversized body.

    Args:
        response: The open download.
        path: Where to write it.
        url: The URL, for the error message.

    Raises:
        HandoffError: When the body is empty, too large, or cannot be written.
    """
    size = 0
    try:
        with path.open("wb") as handle:
            for chunk in response.iter_content(chunk_size=65536):
                if not chunk:
                    continue
                size += len(chunk)
                if size > _REFERENCE_BYTES:
                    break
                handle.write(chunk)
    except OSError as exc:
        raise HandoffError(f"Could not write {path}: {exc}") from exc
    if size > _REFERENCE_BYTES:
        path.unlink(missing_ok=True)
        raise HandoffError(f"The portrait at {url} is larger than the limit.")
    if size == 0:
        path.unlink(missing_ok=True)
        raise HandoffError(f"The portrait at {url} was empty.")


_EVENT_CAP = 12
_EVENT_TITLE = 80
_EVENT_LINE = 180
_EVENT_EXCERPT = 900
_EVENT_HOURS = frozenset({"dawn", "morning", "afternoon", "dusk", "evening", "night"})


def _events_from_text(text: str) -> List[Dict[str, str]]:
    """Read the event list an agent wrote as JSON.

    Args:
        text: The completed file. An object with ``events``, or that array.

    Returns:
        Events that have a title and an excerpt, capped at twelve.

    Raises:
        HandoffError: When the file is not that JSON.
    """
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise HandoffError(
            "The event file must be JSON: an object with an events array."
        ) from exc
    raw = payload.get("events") if isinstance(payload, dict) else payload
    if not isinstance(raw, list):
        raise HandoffError("The event file must be JSON: an object with an events array.")
    events: List[Dict[str, str]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title", "")).strip()[:_EVENT_TITLE]
        excerpt = str(item.get("excerpt", "")).strip()[:_EVENT_EXCERPT]
        if not title or not excerpt:
            continue
        one_line = str(item.get("one_line", "")).strip()[:_EVENT_LINE]
        event = {"title": title, "one_line": one_line, "excerpt": excerpt}
        hour = str(item.get("time", "")).strip().lower()
        if hour in _EVENT_HOURS:
            event["time"] = hour
        events.append(event)
        if len(events) >= _EVENT_CAP:
            break
    return events


def complete_job(job_id: str, text: str, message: str = "") -> HandoffJob:
    """Complete a claimed hand-off job with the text the agent wrote.

    The stored result is the job type's own shape: the fields the console's
    prompt route reports for this job, plus ``text``. An event-finding job
    stores the JSON list on ``events`` instead, which is what the picker reads.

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
    if isinstance(prompt.result.get("events"), list):
        events = _events_from_text(text)
        count = len(events)
        summary = message.strip() or (
            f"Found {count} event(s)." if count else "No events proposed; pick a passage."
        )
        return _finish(job_id, {**prompt.result, "events": events}, summary)
    result = {**prompt.result, "text": text}
    summary = message.strip() or f"Written by the agent ({len(text)} characters)."
    return _finish(job_id, result, summary)


def complete_image(job_id: str, image_path: str, message: str = "") -> HandoffJob:
    """Complete a claimed image hand-off with a PNG the agent drew.

    The file is stored as unattached media, then the job is completed with
    the same result shape a local portrait or scene job stores. Likeness
    flags stay as the prompt route set them: a reference is not a locked face.

    Args:
        job_id: The job id.
        image_path: The PNG to store.
        message: The summary for the activity bar.

    Returns:
        The completed job.

    Raises:
        HandoffError: When the file is missing, not a PNG, or Drupal refuses it.
    """
    data = _read_png(image_path)
    prompt = fetch_prompt(get_job(job_id))
    stored = _store_image(job_id, base64.b64encode(data).decode("ascii"))
    alt = str(stored.get("alt") or prompt.result.get("alt") or "Generated image")
    result = {
        **prompt.result,
        "mediaId": stored["mediaId"],
        "imageUrl": stored.get("imageUrl"),
        "alt": alt,
    }
    summary = message.strip() or "Drawn by the agent."
    return _finish(job_id, result, summary)


def _read_png(image_path: str) -> bytes:
    """Read a PNG, refusing any other file.

    Args:
        image_path: The file path.

    Returns:
        The file bytes.

    Raises:
        HandoffError: When the file is missing or not a PNG.
    """
    path = Path(image_path)
    try:
        data = path.read_bytes()
    except OSError as exc:
        raise HandoffError(f"No such file: {image_path}") from exc
    if not data.startswith(_PNG_MAGIC):
        raise HandoffError("The image file is not a PNG.")
    return data


def _store_image(job_id: str, encoded: str) -> Dict[str, Any]:
    """Ask Drupal to store a PNG as unattached media.

    Args:
        job_id: The claimed hand-off job.
        encoded: The PNG, base64-encoded.

    Returns:
        The stored media id, URL and alt text.

    Raises:
        HandoffError: When Drupal refuses the image or returns no media id.
    """
    mutation = (
        "mutation($id: String!, $imageBase64: String!) "
        "{ storeHandoffImage(id: $id, imageBase64: $imageBase64) "
        "{ mediaId imageUrl alt } }"
    )
    try:
        data = mutate_drupal(mutation, {"id": job_id, "imageBase64": encoded})
    except DrupalGraphQLError as exc:
        raise HandoffError(str(exc)) from exc
    stored = data.get("storeHandoffImage")
    if not isinstance(stored, dict) or not str(stored.get("mediaId", "")).strip():
        raise HandoffError("Drupal stored no image for the hand-off.")
    return stored


def _finish(job_id: str, result: Dict[str, Any], message: str) -> HandoffJob:
    """Complete a claimed hand-off with a result object.

    Args:
        job_id: The job id.
        result: The job type's result shape.
        message: The summary for the activity bar.

    Returns:
        The completed job.
    """
    mutation = (
        "mutation($id: String!, $result: String!, $message: String) "
        "{ completeHandoffJob(id: $id, result: $result, message: $message) "
        f"{{ {_JOB_FIELDS} }} }}"
    )
    variables = {"id": job_id, "result": json.dumps(result), "message": message}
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
