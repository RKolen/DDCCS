"""Unit tests for src.handoff.lore: setting lore an agent looks up.

The wiki client is a stand-in, so no wiki and no Drupal cache are reached.
"""

from typing import Any, Dict, List
from unittest.mock import MagicMock, patch

from tests.test_helpers import import_module, setup_test_environment

setup_test_environment()

lore = import_module("src.handoff.lore")
cli = import_module("src.handoff.__main__")
HandoffError = import_module("src.handoff.handoff_client").HandoffError
_world_mod = import_module("src.ai.campaign_world")
CampaignWorld = _world_mod.CampaignWorld
_NOTE = _world_mod.WorldNote(name="The Shire", kind="location", text="Burned in the last war.")

_SECTIONS: List[Dict[str, str]] = [
    {"title": "Introduction", "content": "Region: Eriador\n\nThe Shire is a land of hobbits."},
    {"title": "Hobbiton", "content": "A village of hobbit-holes under the Hill."},
    {"title": "Bree", "content": "A town east of the Shire with an inn."},
]


def _client(page: Any = None) -> MagicMock:
    """Build a wiki client that knows one page, or none when ``page`` is falsy."""
    wiki = MagicMock()
    wiki.fetch_page.return_value = page
    wiki.search_sections.return_value = [{"section": _SECTIONS[2], "score": 1.0}]
    return wiki


def _page() -> Dict[str, Any]:
    """Return the page the stand-in client serves."""
    return {"title": "The Shire", "url": "https://wiki.test/wiki/The_Shire",
            "sections": _SECTIONS}


def test_lookup_lore_default_gives_summary_and_titles() -> None:
    """Without options: the opening section plus every section title."""
    print("\n[TEST] lookup_lore - default")
    result = lore.lookup_lore("The Shire", client=_client(_page()))
    assert result["title"] == "The Shire"
    assert result["sectionTitles"] == ["Introduction", "Hobbiton", "Bree"]
    assert [s["title"] for s in result["sections"]] == ["Introduction"]
    print("  [OK] Summary and section titles")


def test_lookup_lore_query_returns_matching_sections() -> None:
    """A query returns the sections the local search ranks best."""
    print("\n[TEST] lookup_lore - query")
    wiki = _client(_page())
    result = lore.lookup_lore("The Shire", query="inn", client=wiki)
    assert [s["title"] for s in result["sections"]] == ["Bree"]
    assert wiki.search_sections.call_args.args[1] == "inn"
    print("  [OK] Matching sections only")


def test_lookup_lore_whole_returns_every_section() -> None:
    """--all returns the whole page."""
    print("\n[TEST] lookup_lore - whole")
    result = lore.lookup_lore("The Shire", whole=True, client=_client(_page()))
    assert len(result["sections"]) == len(_SECTIONS)
    print("  [OK] Every section")


def test_lookup_lore_missing_page_is_an_error() -> None:
    """A page the wiki lacks is reported, so the agent treats it as uncovered."""
    print("\n[TEST] lookup_lore - missing page")
    try:
        lore.lookup_lore("Nowhere", client=_client(None))
    except HandoffError as exc:
        assert "Nowhere" in str(exc)
        print("  [OK] Missing page raises")
        return
    raise AssertionError("A missing page must raise HandoffError")


def test_cli_lore_off_exits_with_error() -> None:
    """With no lore wiki configured the command fails with a clear reason."""
    print("\n[TEST] cli lore - not configured")
    rag = MagicMock(client=None)
    with patch("src.handoff.__main__.prepare_environment"), \
            patch("src.handoff.lore.rag_for_world", return_value=rag):
        code = cli.main(["lore", "The Shire"])
    assert code == 1
    print("  [OK] Exit code 1")


def test_lookup_lore_world_note_comes_first() -> None:
    """The table's note is returned with the wiki page, ahead of it."""
    print("\n[TEST] lookup_lore - world note and wiki")
    world = CampaignWorld(name="Example Campaign", notes=(_NOTE,))
    result = lore.lookup_lore("The Shire", client=_client(_page()), world=world)
    assert list(result)[0] == "worldNote"
    assert result["worldNote"]["text"] == _NOTE.text
    assert result["sectionTitles"] == ["Introduction", "Hobbiton", "Bree"]
    print("  [OK] Note first, wiki after")


def test_lookup_lore_note_alone_when_wiki_lacks_page() -> None:
    """A page the wiki lacks is still covered by the table's note."""
    print("\n[TEST] lookup_lore - note only")
    world = CampaignWorld(name="Example Campaign", notes=(_NOTE,))
    result = lore.lookup_lore("the shire", client=_client(None), world=world)
    assert result["worldNote"]["name"] == "The Shire"
    assert result["sections"] == []
    print("  [OK] Note alone")


def test_lookup_lore_no_wiki_world_uses_notes_only() -> None:
    """A world with no wiki never reads one, and says so when a note is missing."""
    print("\n[TEST] lookup_lore - world with no wiki")
    world = CampaignWorld(name="Example Campaign", no_lore_wiki=True, notes=(_NOTE,))
    with patch("src.handoff.lore.rag_for_world", return_value=MagicMock(client=None)):
        assert lore.lookup_lore("The Shire", world=world)["worldNote"]["kind"] == "location"
        try:
            lore.lookup_lore("Bree", world=world)
        except HandoffError as exc:
            assert "has no wiki" in str(exc)
            print("  [OK] Notes only")
            return
    raise AssertionError("An uncovered page in a world with no wiki must raise HandoffError")


def test_cli_claim_prints_the_campaign() -> None:
    """claim names the job's campaign, for lore --campaign."""
    print("\n[TEST] cli claim - campaign")
    job = MagicMock(job_id="7", job_type="dnd_story_generation", state="processing",
                    label="Story", request={"story": {"campaignName": "Example Campaign"}})
    prompt = MagicMock(target_words=900, prompt="Write it.")
    printed: List[Any] = []
    with patch("src.handoff.__main__.prepare_environment"), \
            patch("src.handoff.__main__.get_job", return_value=job), \
            patch("src.handoff.__main__.fetch_prompt", return_value=prompt), \
            patch("src.handoff.__main__.claim_job", return_value=job), \
            patch("src.handoff.__main__._print", side_effect=printed.append):
        assert cli.main(["claim", "7"]) == 0
    assert printed[0]["campaign"] == "Example Campaign"
    print("  [OK] Campaign printed")


def run_all_tests() -> None:
    """Run every lore lookup test."""
    test_lookup_lore_default_gives_summary_and_titles()
    test_lookup_lore_query_returns_matching_sections()
    test_lookup_lore_whole_returns_every_section()
    test_lookup_lore_missing_page_is_an_error()
    test_cli_lore_off_exits_with_error()
    test_lookup_lore_world_note_comes_first()
    test_lookup_lore_note_alone_when_wiki_lacks_page()
    test_lookup_lore_no_wiki_world_uses_notes_only()
    test_cli_claim_prints_the_campaign()
    print("\n[PASS] All lore lookup tests passed.")


if __name__ == "__main__":
    run_all_tests()
