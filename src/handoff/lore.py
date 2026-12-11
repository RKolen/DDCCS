"""Setting lore for agent runs: the table's notes, then the world's wiki.

An agent writing a story looks a place up before describing it, instead of
inventing districts and streets. Lore comes in the tiers
``src.ai.campaign_world`` describes: the campaign's world notes (the table's
own version, which wins), then the campaign's lore wiki, then the machine's
default wiki. Wiki pages come from the RAG wiki client, so they are cached in
Drupal and only the page title ever reaches the wiki; a ``query`` is matched
against the cached sections locally.
"""

from typing import Any, Dict, List, Optional

from src.ai.campaign_world import CampaignWorld, WorldNote, rag_for_world
from src.ai.rag_system import WikiClient
from src.handoff.handoff_client import HandoffError

# Sections returned for a query: enough to answer one question, not a page.
_QUERY_SECTIONS = 3


def _section(section: Dict[str, str]) -> Dict[str, str]:
    """Return a section as printed: its title and text.

    Args:
        section: A parsed wiki section.

    Returns:
        The section's title and content.
    """
    return {"title": section.get("title", ""), "content": section.get("content", "")}


def _note(note: WorldNote) -> Dict[str, str]:
    """Return a world note as printed.

    Args:
        note: The note.

    Returns:
        Its name, kind and text.
    """
    return {"name": note.name, "kind": note.kind, "text": note.text}


def _no_wiki_reason(world: Optional[CampaignWorld], page: str) -> str:
    """Explain why there is no wiki to read, for the error.

    Args:
        world: The campaign's world, if one was given.
        page: The page asked for.

    Returns:
        The message.
    """
    if world is not None and world.no_lore_wiki:
        return (
            f"{world.name}'s world has no wiki and the table has no note for '{page}'. "
            "Treat it as not covered."
        )
    return "Lore lookups are off: set RAG_ENABLED=true and RAG_WIKI_BASE_URL in .env."


def lookup_lore(
    page: str,
    query: str = "",
    whole: bool = False,
    client: Optional[WikiClient] = None,
    world: Optional[CampaignWorld] = None,
) -> Dict[str, Any]:
    """Look a page up: the table's note first, then the world's wiki.

    Without ``query`` or ``whole`` the wiki part is the page's opening section
    (its infobox and summary) and the titles of the rest, so the caller can
    ask for what it needs next.

    Args:
        page: The page title, e.g. a city or a district.
        query: Words to find; returns the best-matching sections instead.
        whole: Return every section.
        client: The wiki client; defaults to the world's lore wiki.
        world: The campaign's world, for its notes and wiki; None uses the
            machine's default wiki and no notes.

    Returns:
        ``worldNote`` (the table's version, when there is one), then the
        page title, its URL, the section titles and the chosen sections.

    Raises:
        HandoffError: When neither a note nor a wiki page covers it.
    """
    note = world.note_for(page) if world is not None else None
    if client is None:
        client = rag_for_world(world).client
    data = client.fetch_page(page) if client is not None else None
    if client is None or not data or not data.get("sections"):
        if note is not None:
            return {"worldNote": _note(note), "title": note.name, "url": "",
                    "sectionTitles": [], "sections": []}
        if client is None:
            raise HandoffError(_no_wiki_reason(world, page))
        raise HandoffError(f"The wiki has no page for '{page}'. Treat it as not covered.")

    sections: List[Dict[str, str]] = data["sections"]
    if whole:
        chosen = sections
    elif query:
        chosen = [hit["section"] for hit in client.search_sections(data, query, _QUERY_SECTIONS)]
    else:
        chosen = sections[:1]
    result: Dict[str, Any] = {"worldNote": _note(note)} if note is not None else {}
    result.update({
        "title": data.get("title", page),
        "url": data.get("url", ""),
        "sectionTitles": [s.get("title", "") for s in sections],
        "sections": [_section(s) for s in chosen],
    })
    return result
