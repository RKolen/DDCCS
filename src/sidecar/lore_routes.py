"""Campaign lore route for the FastAPI sidecar.

``/lore/lookup`` answers what one campaign's world says about a page, in the
tiers ``src.ai.campaign_world`` describes: the table's world note, then the
campaign's lore wiki, then the machine's default wiki. The console's campaign
screen uses it to try a lookup after changing a wiki or a note.
"""

from fastapi import APIRouter, HTTPException

from src.ai.campaign_world import load_campaign_world, rag_for_world
from src.handoff.handoff_client import HandoffError
from src.handoff.lore import lookup_lore
from src.sidecar.models import (
    LoreLookupRequest,
    LoreLookupResponse,
    LoreSectionModel,
    WorldNoteModel,
)

router = APIRouter(prefix="/lore", tags=["lore"])


@router.post("/lookup", response_model=LoreLookupResponse)
def lore_lookup_endpoint(req: LoreLookupRequest) -> LoreLookupResponse:
    """Look a page up for one campaign's world.

    Args:
        req: The campaign and the page.

    Returns:
        The world note, if any, and the wiki page's opening section.

    Raises:
        HTTPException: 404 when the campaign cannot be read, or when neither a
            note nor the wiki covers the page.
    """
    world = load_campaign_world(req.campaign)
    if world is None:
        raise HTTPException(status_code=404, detail=f"No campaign named '{req.campaign}'.")
    try:
        result = lookup_lore(req.page, world=world)
    except HandoffError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    note = result.get("worldNote")
    return LoreLookupResponse(
        world_note=WorldNoteModel.model_validate(note) if note else None,
        wiki=rag_for_world(world).wiki_base_url if result.get("url") else "",
        title=str(result.get("title", "")),
        url=str(result.get("url", "")),
        sections=[LoreSectionModel.model_validate(s) for s in result.get("sections", [])],
    )
