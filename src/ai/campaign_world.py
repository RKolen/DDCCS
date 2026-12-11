"""The world a campaign plays in: its notes and the wikis it reads.

Campaigns play in different worlds, so lore comes from three tiers, most
specific first:

1. **World notes** - the table's own version of a place, faction or topic,
   kept in Drupal where it departs from published lore. A note wins over the
   wiki wherever they disagree.
2. **The campaign's lore wiki** - set per campaign in the console. A campaign
   can instead be marked as having no wiki (a homebrew world): then only its
   notes are used, never another world's wiki.
3. **The machine default** - ``RAG_WIKI_BASE_URL`` in ``.env``, for a campaign
   that sets no wiki of its own.

The rules wiki follows the same pattern without notes: the campaign's own, or
``RAG_RULES_BASE_URL``.
"""

import functools
import logging
from dataclasses import dataclass
from typing import Any, Dict, Optional, Tuple

from src.ai.rag_system import RAGSystem, get_rag_system
from src.config.config_types import RAGConfig
from src.integration.drupal_graphql import query_drupal

logger = logging.getLogger(__name__)

_WORLD_QUERY = """
query($campaign: String!) {
  campaignWorld(campaign: $campaign) {
    name loreWikiUrl rulesWikiUrl noLoreWiki
    notes { kind name text }
  }
}
"""

# Distinct wiki pairs kept as ready RAG systems; a table has a handful.
_RAG_CACHE_SIZE = 16


@dataclass(frozen=True)
class WorldNote:
    """The table's own version of a place, faction or topic.

    Attributes:
        name: The name, as the wiki would title it.
        kind: ``location``, ``faction`` or ``topic``.
        text: The table's version.
    """

    name: str
    kind: str
    text: str


@dataclass(frozen=True)
class CampaignWorld:
    """A campaign's world settings, as Drupal stores them.

    Attributes:
        name: The campaign name.
        lore_wiki_url: The campaign's own lore wiki, or empty for the default.
        rules_wiki_url: The campaign's own rules wiki, or empty for the default.
        no_lore_wiki: True for a world with no wiki at all.
        notes: The world notes that apply to the campaign.
    """

    name: str
    lore_wiki_url: str = ""
    rules_wiki_url: str = ""
    no_lore_wiki: bool = False
    notes: Tuple[WorldNote, ...] = ()

    def note_for(self, page: str) -> Optional[WorldNote]:
        """Return the note for a page, matched on its name.

        Args:
            page: The page or topic name.

        Returns:
            The note, or None when the table has none for it.
        """
        wanted = " ".join(page.replace("_", " ").split()).casefold()
        for note in self.notes:
            if " ".join(note.name.split()).casefold() == wanted:
                return note
        return None

    def wikis(self, default_lore: str, default_rules: str) -> Tuple[str, str]:
        """Return the lore and rules wiki this campaign reads.

        Args:
            default_lore: The machine's lore wiki (``RAG_WIKI_BASE_URL``).
            default_rules: The machine's rules wiki (``RAG_RULES_BASE_URL``).

        Returns:
            ``(lore, rules)``; lore is empty for a world with no wiki.
        """
        lore = "" if self.no_lore_wiki else (self.lore_wiki_url or default_lore)
        return lore, self.rules_wiki_url or default_rules


def _to_world(record: Dict[str, Any]) -> CampaignWorld:
    """Turn a ``campaignWorld`` record into a CampaignWorld.

    Args:
        record: The GraphQL record.

    Returns:
        The world.
    """
    notes = tuple(
        WorldNote(
            name=str(note.get("name", "")),
            kind=str(note.get("kind", "")),
            text=str(note.get("text", "")),
        )
        for note in record.get("notes") or []
        if isinstance(note, dict) and note.get("text")
    )
    return CampaignWorld(
        name=str(record.get("name", "")),
        lore_wiki_url=str(record.get("loreWikiUrl") or ""),
        rules_wiki_url=str(record.get("rulesWikiUrl") or ""),
        no_lore_wiki=bool(record.get("noLoreWiki")),
        notes=notes,
    )


def load_campaign_world(campaign: str) -> Optional[CampaignWorld]:
    """Read a campaign's world from Drupal.

    Args:
        campaign: The campaign name or UUID.

    Returns:
        The world, or None when no campaign is given, none matches, or Drupal
        cannot be reached (callers then use the machine defaults).
    """
    if not campaign.strip():
        return None
    record = query_drupal(_WORLD_QUERY, {"campaign": campaign.strip()}).get("campaignWorld")
    if not isinstance(record, dict):
        logger.debug("No campaign world for %r; using the machine defaults", campaign)
        return None
    return _to_world(record)


@functools.lru_cache(maxsize=_RAG_CACHE_SIZE)
def rag_for_wikis(lore: str, rules: str, enabled: bool, cache_ttl: int) -> RAGSystem:
    """Build (once) a RAG system for one pair of wikis.

    Args:
        lore: The lore wiki base URL, or empty for none.
        rules: The rules wiki base URL, or empty for none.
        enabled: Whether RAG is on at all.
        cache_ttl: The page cache lifetime in seconds.

    Returns:
        The RAG system.
    """
    return RAGSystem(
        rag_config=RAGConfig(
            enabled=enabled, wiki_base_url=lore, rules_base_url=rules, cache_ttl=cache_ttl
        )
    )


def rag_for_world(world: Optional[CampaignWorld]) -> RAGSystem:
    """Return the RAG system that reads a world's wikis.

    Args:
        world: The campaign's world, or None for the machine defaults.

    Returns:
        The shared default system when the world changes nothing, otherwise
        a system built for the world's wikis.
    """
    base = get_rag_system()
    if world is None:
        return base
    lore, rules = world.wikis(base.wiki_base_url, base.rules_base_url)
    if (lore, rules) == (base.wiki_base_url, base.rules_base_url):
        return base
    return rag_for_wikis(lore, rules, base.enabled, base.cache_ttl)


def rag_for_campaign(campaign: Optional[str]) -> RAGSystem:
    """Return the RAG system for a campaign's wikis.

    Args:
        campaign: The campaign name or UUID, or None / empty for the defaults.

    Returns:
        The RAG system to pass as ``rag=`` to the rules and lore helpers.
    """
    return rag_for_world(load_campaign_world(campaign or ""))
