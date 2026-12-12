"""Unit tests for src.handoff: the client an agent works hand-off jobs with.

No Drupal and no console: the GraphQL call and the prompt request are patched,
so these assert what the client sends and how it reads the answers.
"""

import json
import tempfile
from io import BytesIO
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import MagicMock, patch

from PIL import Image

from tests.test_helpers import import_module, setup_test_environment

setup_test_environment()

client = import_module("src.handoff.handoff_client")
cli = import_module("src.handoff.__main__")
HandoffError = client.HandoffError

_MUTATE = "src.handoff.handoff_client.mutate_drupal"
_POST = "src.handoff.handoff_client.requests.post"
_CONSOLE_ENV = {"GATSBY_HOST": "console.test", "GATSBY_PORT": "8000"}

_STORY_REQUEST: Dict[str, Any] = {
    "story": {
        "campaignName": "Example Campaign",
        "beats": "Aragorn and Frodo Baggins rest at the inn.",
        "length": "Short (800)",
    },
    "campaignId": "campaign-uuid",
    "storyNumber": 4,
}


def _record(job_id: str = "7", runner: str = "agent", state: str = "queued") -> Dict[str, Any]:
    """Build a job record the way Drupal's GraphQL reports one."""
    return {
        "id": job_id,
        "type": "dnd_story_generation",
        "runner": runner,
        "state": state,
        "label": "Story: Example Campaign #4",
        "message": None,
        "request": json.dumps(_STORY_REQUEST),
        "result": None,
    }


def _job() -> Any:
    """Build a queued hand-off job as the client holds one."""
    return client.HandoffJob(
        job_id="7", job_type="dnd_story_generation", runner="agent",
        state="queued", label="Story: Example Campaign #4", request=_STORY_REQUEST,
    )


def _prompt_response(status: int = 200) -> MagicMock:
    """Build the console's answer to a prompt request."""
    response = MagicMock(status_code=status, ok=status < 400)
    response.json.return_value = (
        {"prompt": "Write the story.", "targetWords": 800,
         "result": {"campaignId": "campaign-uuid", "storyNumber": 4}}
        if status < 400 else {"error": "Hand-off is not available for this job type yet."}
    )
    return response


def test_list_waiting_keeps_only_agent_jobs() -> None:
    """A local job in the same list is not offered to the agent."""
    print("\n[TEST] list_waiting - agent runner only")
    records = [_record("7"), _record("8", runner="local")]
    with patch(_MUTATE, return_value={"aiJobs": records}):
        jobs = client.list_waiting()
    assert [job.job_id for job in jobs] == ["7"]
    print("  [OK] Local job filtered out")


def test_claim_job_decodes_the_request() -> None:
    """The claimed job carries its request as a dict, ready for the prompt."""
    print("\n[TEST] claim_job - request decoded")
    with patch(_MUTATE, return_value={"claimHandoffJob": _record(state="processing")}):
        job = client.claim_job("7")
    assert job.state == "processing"
    assert job.request["storyNumber"] == 4
    print("  [OK] Request decoded")


def test_claim_job_surfaces_drupal_refusal() -> None:
    """A refused claim raises instead of returning an empty job."""
    print("\n[TEST] claim_job - refusal raises")
    refusal = client.DrupalGraphQLError("Job 7 is processing; it must be queued to claim it.")
    with patch(_MUTATE, side_effect=refusal):
        try:
            client.claim_job("7")
        except HandoffError as exc:
            assert "must be queued" in str(exc)
        else:
            raise AssertionError("expected HandoffError")
    print("  [OK] Drupal's reason passed through")


def test_fetch_prompt_needs_the_console_address() -> None:
    """No GATSBY_HOST/GATSBY_PORT means no guessed default URL."""
    print("\n[TEST] fetch_prompt - console address required")
    job = _job()
    with patch.dict("os.environ", {"GATSBY_HOST": "", "GATSBY_PORT": ""}), patch(_POST) as post:
        try:
            client.fetch_prompt(job)
        except HandoffError as exc:
            assert "GATSBY_HOST" in str(exc)
        else:
            raise AssertionError("expected HandoffError")
    post.assert_not_called()
    print("  [OK] Refused without calling anything")


def test_fetch_prompt_posts_type_and_request() -> None:
    """The console gets the job type and its request, nothing else."""
    print("\n[TEST] fetch_prompt - request sent")
    job = _job()
    response = _prompt_response()
    with patch.dict("os.environ", _CONSOLE_ENV), patch(_POST, return_value=response) as post:
        prompt = client.fetch_prompt(job)
    expected = {"type": "dnd_story_generation", "request": _STORY_REQUEST}
    assert post.call_args.args[0] == "http://console.test:8000/api/handoff-prompt"
    assert post.call_args.kwargs["json"] == expected
    assert prompt.target_words == 800
    print("  [OK] Prompt read back")


def test_fetch_prompt_reports_console_error() -> None:
    """A job type the console cannot build for fails with its reason."""
    print("\n[TEST] fetch_prompt - console error")
    job = _job()
    with patch.dict("os.environ", _CONSOLE_ENV), patch(_POST, return_value=_prompt_response(400)):
        try:
            client.fetch_prompt(job)
        except HandoffError as exc:
            assert "not available" in str(exc)
        else:
            raise AssertionError("expected HandoffError")
    print("  [OK] Console reason passed through")


def test_complete_job_refuses_empty_text() -> None:
    """Blank text never reaches Drupal as a finished story."""
    print("\n[TEST] complete_job - empty text refused")
    with patch(_MUTATE) as mutate:
        try:
            client.complete_job("7", "   \n")
        except HandoffError:
            pass
        else:
            raise AssertionError("expected HandoffError")
    mutate.assert_not_called()
    print("  [OK] Nothing sent")


def test_complete_job_stores_the_job_types_result_shape() -> None:
    """The result is the console's result fields plus the text."""
    print("\n[TEST] complete_job - result shape")
    answers = [{"aiJob": _record(state="processing")},
               {"completeHandoffJob": _record(state="success")}]
    with patch.dict("os.environ", _CONSOLE_ENV), \
            patch(_POST, return_value=_prompt_response()), \
            patch(_MUTATE, side_effect=answers) as mutate:
        client.complete_job("7", "  The inn was quiet.  ")
    variables = mutate.call_args.args[1]
    assert json.loads(variables["result"]) == {
        "campaignId": "campaign-uuid", "storyNumber": 4, "text": "The inn was quiet.",
    }
    assert variables["message"].startswith("Written by the agent")
    print("  [OK] campaignId, storyNumber and text stored")


def test_revise_job_sends_only_the_text() -> None:
    """A revision replaces the text; Drupal keeps the other result fields."""
    print("\n[TEST] revise_job - text sent, no prompt rebuilt")
    with patch(_POST) as post, \
            patch(_MUTATE, return_value={"reviseHandoffJob": _record(state="success")}) as mutate:
        job = client.revise_job("7", "  Frodo Baggins slept late.  ")
    post.assert_not_called()
    operation, variables = mutate.call_args.args
    assert "reviseHandoffJob" in operation
    assert variables["text"] == "Frodo Baggins slept late."
    assert variables["message"].startswith("Revised by the agent")
    assert job.state == "success"
    print("  [OK] Only the text and a summary sent")


def test_cli_revise_refuses_blank_text() -> None:
    """A blank revision file is an error, and Drupal is never called."""
    print("\n[TEST] cli revise - blank text refused")
    with patch("src.handoff.__main__.prepare_environment"), \
            patch("src.handoff.__main__.read_text_file", return_value="\n  \n"), \
            patch(_MUTATE) as mutate:
        code = cli.main(["revise", "7", "--text-file", "revised.md"])
    assert code == 1
    mutate.assert_not_called()
    print("  [OK] Exit 1, nothing sent")


def test_complete_job_stores_events_from_json() -> None:
    """An event job stores the parsed list, not the raw file as story text."""
    print("\n[TEST] complete_job - events json")
    prompt = MagicMock(status_code=200, ok=True)
    prompt.json.return_value = {
        "prompt": "List moments.",
        "targetWords": 0,
        "result": {
            "storyId": "story-1",
            "title": "Arrival",
            "review": "pending",
            "events": [],
        },
        "references": [],
    }
    text = json.dumps({
        "events": [
            {
                "title": "The door",
                "one_line": "Frodo opens it.",
                "excerpt": "Frodo opened the door.",
                "time": "night",
            },
            {
                "title": "The road",
                "one_line": "Gandalf waits.",
                "excerpt": "Gandalf waited on the road.",
                "time": "noon",
            },
            {"title": "", "excerpt": "skipped"},
        ],
    })
    answers = [
        {"aiJob": _record(state="processing")},
        {"completeHandoffJob": _record(state="success")},
    ]
    with patch.dict("os.environ", _CONSOLE_ENV), \
            patch(_POST, return_value=prompt), \
            patch(_MUTATE, side_effect=answers) as mutate:
        client.complete_job("7", text)
    stored = json.loads(mutate.call_args.args[1]["result"])
    assert stored["storyId"] == "story-1"
    assert stored["events"] == [
        {
            "title": "The door",
            "one_line": "Frodo opens it.",
            "excerpt": "Frodo opened the door.",
            "time": "night",
        },
        {
            "title": "The road",
            "one_line": "Gandalf waits.",
            "excerpt": "Gandalf waited on the road.",
        },
    ]
    assert "text" not in stored
    print("  [OK] Events stored for the picker")


def test_complete_job_refuses_events_that_are_not_json() -> None:
    """A prose file cannot stand in for the event list."""
    print("\n[TEST] complete_job - events must be json")
    prompt = MagicMock(status_code=200, ok=True)
    prompt.json.return_value = {
        "prompt": "List moments.",
        "targetWords": 0,
        "result": {"storyId": "story-1", "events": []},
        "references": [],
    }
    answers = [{"aiJob": _record(state="processing")}]
    with patch.dict("os.environ", _CONSOLE_ENV), \
            patch(_POST, return_value=prompt), \
            patch(_MUTATE, side_effect=answers) as mutate:
        try:
            client.complete_job("7", "not json")
        except HandoffError as exc:
            assert "JSON" in str(exc)
        else:
            raise AssertionError("expected HandoffError")
    assert mutate.call_count == 1
    print("  [OK] Nothing completed")


def test_fail_job_requires_a_reason() -> None:
    """A failure without a reason would leave the activity bar unexplained."""
    print("\n[TEST] fail_job - reason required")
    with patch(_MUTATE) as mutate:
        try:
            client.fail_job("7", "")
        except HandoffError:
            pass
        else:
            raise AssertionError("expected HandoffError")
    mutate.assert_not_called()
    print("  [OK] Refused without a reason")


def _png() -> bytes:
    """Return a tiny PNG the portrait fitter can read."""
    buffer = BytesIO()
    Image.new("RGB", (8, 8), (10, 20, 30)).save(buffer, "PNG")
    return buffer.getvalue()


def _image_prompt() -> MagicMock:
    """Build a portrait brief the way the console would answer."""
    response = MagicMock(status_code=200, ok=True)
    response.json.return_value = {
        "prompt": "Draw Aragorn.",
        "targetWords": 0,
        "result": {
            "characterId": "char-1",
            "alt": "Portrait of Aragorn",
            "seed": None,
            "usedReference": False,
            "review": "pending",
            "generator": "agent",
            "referenceNames": ["Aragorn"],
        },
        "references": [{"name": "Aragorn", "url": "https://portraits.test/aragorn.png"}],
    }
    return response


def test_complete_image_stores_media_and_keeps_the_agent_flags() -> None:
    """A PNG is stored first, then completed with the portrait result shape."""
    print("\n[TEST] complete_image - media merged, likeness not claimed")
    stored = {
        "mediaId": "media-1",
        "imageUrl": "https://files.test/a.png",
        "alt": "Portrait of Aragorn",
    }
    answers = [
        {"aiJob": _record(state="processing")},
        {"storeHandoffImage": stored},
        {"completeHandoffJob": _record(state="success")},
    ]
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "portrait.png"
        path.write_bytes(_png())
        with patch.dict("os.environ", _CONSOLE_ENV), \
                patch(_POST, return_value=_image_prompt()), \
                patch(_MUTATE, side_effect=answers) as mutate:
            client.complete_image("7", str(path))
    calls = mutate.call_args_list
    stored_call = calls[1]
    complete_call = calls[2]
    assert "storeHandoffImage" in stored_call.args[0]
    result = json.loads(complete_call.args[1]["result"])
    assert result["mediaId"] == "media-1"
    assert result["usedReference"] is False
    assert result["generator"] == "agent"
    assert result["referenceNames"] == ["Aragorn"]
    assert complete_call.args[1]["message"] == "Drawn by the agent."
    print("  [OK] Media stored and the agent flags kept")


def test_complete_image_refuses_a_non_png() -> None:
    """A text file must not be stored as a portrait."""
    print("\n[TEST] complete_image - non-png refused")
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "notes.txt"
        path.write_text("not a picture", encoding="utf-8")
        with patch(_MUTATE) as mutate:
            try:
                client.complete_image("7", str(path))
            except HandoffError as exc:
                assert "not a PNG" in str(exc)
            else:
                raise AssertionError("expected HandoffError")
    mutate.assert_not_called()
    print("  [OK] Nothing sent")


def test_download_references_writes_outside_and_refuses_other_schemes() -> None:
    """A non-http portrait is skipped. The command still finishes."""
    print("\n[TEST] download_references - http only")
    body = _image_prompt()
    body.json.return_value["references"] = [{"name": "Aragorn", "url": "file:///secret.png"}]
    with tempfile.TemporaryDirectory() as folder, \
            patch.dict("os.environ", _CONSOLE_ENV), \
            patch(_MUTATE, return_value={"aiJob": _record()}), \
            patch(_POST, return_value=body), \
            patch("src.handoff.handoff_client.requests.get") as get:
        saved = client.download_references("7", folder)
    get.assert_not_called()
    assert saved["references"] == []
    assert saved["skipped"] == ["Aragorn"]
    print("  [OK] file URL skipped")


def test_download_references_saves_the_portrait() -> None:
    """A listed portrait is written under the job folder and its path printed."""
    print("\n[TEST] download_references - file saved")
    response = MagicMock()
    response.__enter__.return_value = response
    response.__exit__.return_value = False
    response.raise_for_status.return_value = None
    response.iter_content.return_value = [_png()]
    env = {**_CONSOLE_ENV, "MKCERT_CA": "C:/mkcert/rootCA.pem"}
    with tempfile.TemporaryDirectory() as folder, \
            patch.dict("os.environ", env), \
            patch(_MUTATE, return_value={"aiJob": _record()}), \
            patch(_POST, return_value=_image_prompt()), \
            patch("src.handoff.handoff_client.requests.get", return_value=response) as get:
        saved = client.download_references("7", folder)
        path = Path(saved["references"][0]["path"])
        assert saved["references"][0]["name"] == "Aragorn"
        assert saved["skipped"] == []
        assert path.is_file()
        assert path.read_bytes().startswith(b"\xff\xd8")
        assert path.suffix == ".jpg"
        with Image.open(path) as saved_image:
            assert saved_image.height > 8
        assert path.parent == Path(folder) / "job-7"
        assert get.call_args.kwargs["verify"] == "C:/mkcert/rootCA.pem"
    print("  [OK] Portrait written beside the job folder")


def test_download_references_packs_a_sixth_face() -> None:
    """Six portraits stay five files, and similar species keep their own file."""
    print("\n[TEST] download_references - sixth face shares the last file")
    rows = [
        ("Aragorn", "human"),
        ("Frodo Baggins", "halfling"),
        ("Gandalf the Grey", "human"),
        ("Barliman Butterbur", "human"),
        ("Tobias Stone", "dwarf"),
        ("Extra", "dragonborn"),
    ]
    body = _image_prompt()
    body.json.return_value["references"] = [
        {"name": name, "species": species, "url": f"https://portraits.test/{index}.png"}
        for index, (name, species) in enumerate(rows, start=1)
    ]
    response = MagicMock()
    response.__enter__.return_value = response
    response.__exit__.return_value = False
    response.raise_for_status.return_value = None
    response.iter_content.return_value = [_png()]
    with tempfile.TemporaryDirectory() as folder, \
            patch.dict("os.environ", _CONSOLE_ENV), \
            patch(_MUTATE, return_value={"aiJob": _record()}), \
            patch(_POST, return_value=body), \
            patch("src.handoff.handoff_client.requests.get", return_value=response):
        saved = client.download_references("7", folder)
        printed: List[Dict[str, str]] = saved["references"]
        assert len(printed) == 5
        assert printed[-1]["name"] == "Frodo Baggins, Tobias Stone"
        solo_names = [item["name"] for item in printed[:-1]]
        assert "Aragorn" in solo_names
        assert "Gandalf the Grey" in solo_names
        sheet = Image.open(printed[-1]["path"])
        single = Image.open(printed[0]["path"])
        assert sheet.width > single.width * 2
        sheet.close()
        single.close()
        folder_path = Path(folder) / "job-7"
        assert not list(folder_path.glob("*.png"))
    print("  [OK] Six faces printed as five files")


def test_cli_claim_builds_the_prompt_before_claiming() -> None:
    """A console outage must leave the job queued, not claimed and stranded."""
    print("\n[TEST] cli claim - prompt before claim")
    with patch.dict("os.environ", _CONSOLE_ENV), \
            patch("src.handoff.__main__.prepare_environment"), \
            patch(_MUTATE, return_value={"aiJob": _record()}), \
            patch(_POST, side_effect=client.requests.RequestException("refused")), \
            patch("src.handoff.__main__.claim_job") as claim:
        code = cli.main(["claim", "7"])
    assert code == 1
    claim.assert_not_called()
    print("  [OK] Job left unclaimed")


def run_all_tests() -> None:
    """Run every hand-off client test."""
    test_list_waiting_keeps_only_agent_jobs()
    test_claim_job_decodes_the_request()
    test_claim_job_surfaces_drupal_refusal()
    test_fetch_prompt_needs_the_console_address()
    test_fetch_prompt_posts_type_and_request()
    test_fetch_prompt_reports_console_error()
    test_complete_job_refuses_empty_text()
    test_complete_job_stores_the_job_types_result_shape()
    test_complete_job_stores_events_from_json()
    test_complete_job_refuses_events_that_are_not_json()
    test_revise_job_sends_only_the_text()
    test_cli_revise_refuses_blank_text()
    test_fail_job_requires_a_reason()
    test_complete_image_stores_media_and_keeps_the_agent_flags()
    test_complete_image_refuses_a_non_png()
    test_download_references_writes_outside_and_refuses_other_schemes()
    test_download_references_saves_the_portrait()
    test_download_references_packs_a_sixth_face()
    test_cli_claim_builds_the_prompt_before_claiming()
    print("\n[PASS] All hand-off client tests passed.")


if __name__ == "__main__":
    run_all_tests()
