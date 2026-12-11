"""Unit tests for src.ai.campaign_world: a campaign's notes and wikis.

Drupal is never reached: the GraphQL helper and the shared RAG system are
stand-ins.
"""

from unittest.mock import MagicMock, patch

from tests.test_helpers import import_module, setup_test_environment

setup_test_environment()

world_mod = import_module("src.ai.campaign_world")
retriever_mod = import_module("src.ai.semantic_retriever")
CampaignWorld = world_mod.CampaignWorld
WorldNote = world_mod.WorldNote

_LORE = "https://lore.example/wiki"
_RULES = "https://rules.example"
_SHIRE_NOTE = WorldNote(name="The Shire", kind="location", text="Burned in the last war.")


def test_note_for_matches_name_loosely() -> None:
    """A note matches its page whatever the case, spacing or underscores."""
    print("\n[TEST] CampaignWorld.note_for")
    world = CampaignWorld(name="Example Campaign", notes=(_SHIRE_NOTE,))
    assert world.note_for("the_shire") == _SHIRE_NOTE
    assert world.note_for("  The   Shire ") == _SHIRE_NOTE
    assert world.note_for("Bree") is None
    print("  [OK] Case, spaces and underscores ignored")


def test_wikis_campaign_url_wins_over_default() -> None:
    """The campaign's own wikis win; empty ones fall back to the defaults."""
    print("\n[TEST] CampaignWorld.wikis - tiers")
    own = CampaignWorld(name="A", lore_wiki_url="https://own.example/wiki",
                        rules_wiki_url="https://own-rules.example")
    assert own.wikis(_LORE, _RULES) == ("https://own.example/wiki", "https://own-rules.example")
    unset = CampaignWorld(name="B")
    assert unset.wikis(_LORE, _RULES) == (_LORE, _RULES)
    print("  [OK] Own wiki, else default")


def test_wikis_no_lore_wiki_never_falls_back() -> None:
    """A world with no wiki gets none, not another world's default."""
    print("\n[TEST] CampaignWorld.wikis - no wiki")
    homebrew = CampaignWorld(name="C", lore_wiki_url="https://own.example/wiki",
                             no_lore_wiki=True)
    assert homebrew.wikis(_LORE, _RULES) == ("", _RULES)
    print("  [OK] No lore wiki, rules kept")


def test_load_campaign_world_reads_record() -> None:
    """The GraphQL record becomes a world; empty notes are dropped."""
    print("\n[TEST] load_campaign_world")
    record = {"campaignWorld": {
        "name": "Example Campaign", "loreWikiUrl": _LORE, "rulesWikiUrl": None,
        "noLoreWiki": False,
        "notes": [{"kind": "location", "name": "The Shire", "text": "Burned in the last war."},
                  {"kind": "topic", "name": "Empty", "text": ""}],
    }}
    with patch.object(world_mod, "query_drupal", return_value=record) as query:
        world = world_mod.load_campaign_world("Example Campaign")
    assert world is not None
    assert world.lore_wiki_url == _LORE and world.rules_wiki_url == ""
    assert world.notes == (_SHIRE_NOTE,)
    assert query.call_args.args[1] == {"campaign": "Example Campaign"}
    print("  [OK] Record read")


def test_load_campaign_world_missing_is_none() -> None:
    """No campaign, or an unreachable Drupal, means the defaults."""
    print("\n[TEST] load_campaign_world - missing")
    with patch.object(world_mod, "query_drupal", return_value={}):
        assert world_mod.load_campaign_world("Nowhere") is None
    assert world_mod.load_campaign_world("  ") is None
    print("  [OK] None")


def test_rag_for_world_reuses_default_when_unchanged() -> None:
    """A world with the default wikis uses the shared system."""
    print("\n[TEST] rag_for_world - unchanged")
    base = MagicMock(wiki_base_url=_LORE, rules_base_url=_RULES, enabled=True, cache_ttl=60)
    with patch.object(world_mod, "get_rag_system", return_value=base):
        assert world_mod.rag_for_world(None) is base
        assert world_mod.rag_for_world(CampaignWorld(name="B")) is base
    print("  [OK] Shared system")


def test_rag_for_world_builds_once_per_wiki_pair() -> None:
    """A world with its own wiki gets its own system, built once."""
    print("\n[TEST] rag_for_world - own wiki")
    base = MagicMock(wiki_base_url=_LORE, rules_base_url=_RULES, enabled=True, cache_ttl=60)
    world = CampaignWorld(name="A", lore_wiki_url="https://own.example/wiki")
    world_mod.rag_for_wikis.cache_clear()
    with patch.object(world_mod, "get_rag_system", return_value=base), \
            patch.object(world_mod, "RAGSystem") as rag_cls:
        first = world_mod.rag_for_world(world)
        second = world_mod.rag_for_world(world)
    assert first is second
    assert rag_cls.call_count == 1
    config = rag_cls.call_args.kwargs["rag_config"]
    assert (config.wiki_base_url, config.rules_base_url) == ("https://own.example/wiki", _RULES)
    world_mod.rag_for_wikis.cache_clear()
    print("  [OK] Built once with the world's wikis")


def test_wiki_filter_limits_to_one_wiki() -> None:
    """Semantic lore is filtered to the wiki's pages; odd URLs match nothing."""
    print("\n[TEST] wiki_filter")
    assert retriever_mod.wiki_filter(_LORE + "/") == f'page_url like "{_LORE}/%"'
    assert retriever_mod.wiki_filter("") == ""
    assert retriever_mod.wiki_filter('https://x" or 1') == 'page_url == ""'
    print("  [OK] Filter expressions")


def run_all_tests() -> None:
    """Run every campaign world test."""
    test_note_for_matches_name_loosely()
    test_wikis_campaign_url_wins_over_default()
    test_wikis_no_lore_wiki_never_falls_back()
    test_load_campaign_world_reads_record()
    test_load_campaign_world_missing_is_none()
    test_rag_for_world_reuses_default_when_unchanged()
    test_rag_for_world_builds_once_per_wiki_pair()
    test_wiki_filter_limits_to_one_wiki()
    print("\n[PASS] All campaign world tests passed.")


if __name__ == "__main__":
    run_all_tests()
