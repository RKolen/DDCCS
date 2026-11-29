"""Setting lore for agent runs, from the campaign-setting wiki.

An agent writing a story looks a place up before describing it, instead of
inventing districts and streets. The page comes from the RAG wiki client, so
it is cached in Drupal and only the page title ever reaches the wiki; a
``query`` is matched against the cached sections locally.
"""

from typing import Any, Dict, List, Optional

from src.ai.rag_system import WikiClient, get_rag_system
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


def lookup_lore(
    page: str,
    query: str = "",
    whole: bool = False,
    client: Optional[WikiClient] = None,
) -> Dict[str, Any]:
    """Look a page up on the campaign-setting wiki.

    Without ``query`` or ``whole`` the result is the page's opening section
    (its infobox and summary) and the titles of the rest, so the caller can
    ask for what it needs next.

    Args:
        page: The wiki page title, e.g. a city or a district.
        query: Words to find; returns the best-matching sections instead.
        whole: Return every section.
        client: The wiki client; defaults to the configured lore wiki.

    Returns:
        The page title, its URL, the section titles and the chosen sections.

    Raises:
        HandoffError: When lore lookups are not configured or the wiki has
            no such page.
    """
    if client is None:
        client = get_rag_system().client
    if client is None:
        raise HandoffError(
            "Lore lookups are off: set RAG_ENABLED=true and RAG_WIKI_BASE_URL in .env."
        )
    data = client.fetch_page(page)
    if not data or not data.get("sections"):
        raise HandoffError(f"The wiki has no page for '{page}'. Treat it as not covered.")
    sections: List[Dict[str, str]] = data["sections"]
    if whole:
        chosen = sections
    elif query:
        chosen = [hit["section"] for hit in client.search_sections(data, query, _QUERY_SECTIONS)]
    else:
        chosen = sections[:1]
    return {
        "title": data.get("title", page),
        "url": data.get("url", ""),
        "sectionTitles": [s.get("title", "") for s in sections],
        "sections": [_section(s) for s in chosen],
    }
