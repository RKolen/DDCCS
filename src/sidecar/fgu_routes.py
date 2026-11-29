"""FGU chat log routes for the FastAPI sidecar.

Exposes ``/fgu/sessions`` (the dated sessions in a campaign's chat log) and
``/fgu/beat-sheet`` (one session or fight as the outcome list a story is
written from). The console's "Import from FGU" uses both. The log is read from
the FGU campaign folder of the same name under ``FGU_CAMPAIGNS_DIR``.
"""

from fastapi import APIRouter, HTTPException

from src.fgu.campaign_logs import FguLogError, beat_sheet_for, list_sessions
from src.sidecar.models import (
    FguBeatSheetRequest,
    FguBeatSheetResponse,
    FguSessionModel,
    FguSessionsRequest,
    FguSessionsResponse,
)

router = APIRouter(prefix="/fgu", tags=["fgu"])


@router.post("/sessions", response_model=FguSessionsResponse)
def fgu_sessions_endpoint(req: FguSessionsRequest) -> FguSessionsResponse:
    """List the sessions in an FGU campaign's chat log.

    Args:
        req: The FGU campaign folder name.

    Returns:
        The sessions with something in them, newest first.

    Raises:
        HTTPException: 404 when the campaign or its log cannot be found.
    """
    try:
        rows = list_sessions(req.campaign)
    except FguLogError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return FguSessionsResponse(
        campaign=req.campaign,
        sessions=[FguSessionModel.model_validate(row) for row in rows],
    )


@router.post("/beat-sheet", response_model=FguBeatSheetResponse)
def fgu_beat_sheet_endpoint(req: FguBeatSheetRequest) -> FguBeatSheetResponse:
    """Build the beat sheet of one session, or one fight of it.

    Args:
        req: Campaign, date, optional fight number and the party's names.

    Returns:
        The beat sheet text; DM whispers are never included.

    Raises:
        HTTPException: 404 when the log or session is missing, 400 when the
            session has no such fight.
    """
    try:
        text = beat_sheet_for(req.campaign, req.date, req.fight, req.party)
    except FguLogError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return FguBeatSheetResponse(beat_sheet=text)
