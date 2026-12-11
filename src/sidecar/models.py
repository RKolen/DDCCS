"""Pydantic request and response models for the query parser sidecar."""

from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field, field_validator

from src.story_images.framing import DEFAULT_ANGLE, DEFAULT_SHOT


class ParseQueryRequest(BaseModel):
    """Incoming query parse request from Drupal."""

    q: str

    @field_validator("q")
    @classmethod
    def strip_and_validate(cls, value: str) -> str:
        """Strip surrounding whitespace and reject blank queries.

        Args:
            value: Raw query string.

        Returns:
            Stripped query string.

        Raises:
            ValueError: If the query is empty after stripping.
        """
        stripped = value.strip()
        if not stripped:
            raise ValueError("q must not be empty")
        return stripped


class ParseQueryResponse(BaseModel):
    """Parsed query result returned to the caller."""

    original: str
    query: str
    inferred_type: Optional[str] = None
    confidence: float


class HealthResponse(BaseModel):
    """Health check response."""

    status: str
    ai_configured: bool


class SpotlightRequest(BaseModel):
    """Spotlight score request from the Gatsby frontend."""

    campaign_name: str
    character_names: List[str]


class SpotlightCharacterScore(BaseModel):
    """Spotlight score for a single character."""

    name: str
    score: float


class SpotlightResponse(BaseModel):
    """Spotlight scores for all requested characters."""

    campaign_name: str
    entries: List[SpotlightCharacterScore]


class BuildCharacterRequest(BaseModel):
    """Request to derive a character sheet from a class template.

    `campaign` (optional) reads that campaign's rules wiki instead of the
    machine's default (`RAG_RULES_BASE_URL`).
    """

    name: str
    class_name: str
    level: int = Field(default=1, ge=1, le=20)
    ability_scores: Optional[Dict[str, int]] = None
    subclass: Optional[str] = None
    background: str = ""
    race: str = "Human"
    subspecies: Optional[str] = None
    skills: List[str] = Field(default_factory=list)
    campaign: Optional[str] = None

    @field_validator("name", "class_name")
    @classmethod
    def strip_required(cls, value: str) -> str:
        """Strip whitespace and reject blank required identifiers.

        Args:
            value: Raw field value.

        Returns:
            The stripped value.

        Raises:
            ValueError: If the value is empty after stripping.
        """
        stripped = value.strip()
        if not stripped:
            raise ValueError("must not be empty")
        return stripped


class BuildCharacterResponse(BaseModel):
    """Derived character sheet ready for persistence.

    The ``character`` payload follows the game_data character dictionary
    shape produced by the template engine (ability scores, derived hit
    points, proficiency bonus, class features, spell slots, equipment).
    """

    character: Dict[str, Any]


class ResolveBackgroundRequest(BaseModel):
    """Request to resolve a background's granted data from the rules wiki.

    `campaign` (optional) reads that campaign's rules wiki instead of the
    machine's default (`RAG_RULES_BASE_URL`).
    """

    name: str
    campaign: Optional[str] = None

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        """Strip whitespace and reject a blank background name.

        Args:
            value: Raw background name.

        Returns:
            The stripped name.

        Raises:
            ValueError: If the name is empty after stripping.
        """
        stripped = value.strip()
        if not stripped:
            raise ValueError("name must not be empty")
        return stripped


class ResolveBackgroundResponse(BaseModel):
    """Resolved background data, or null when it could not be resolved.

    The ``background`` payload (when present) holds ability_options, feat,
    skills, tools, gold, and equipment.
    """

    background: Optional[Dict[str, Any]] = None


class SpellLookupRequest(BaseModel):
    """Request to resolve a spell's stat block from the rules wiki.

    `campaign` (optional) reads that campaign's rules wiki instead of the
    machine's default (`RAG_RULES_BASE_URL`).
    """

    name: str
    campaign: Optional[str] = None

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        """Strip whitespace and reject a blank spell name.

        Args:
            value: Raw spell name.

        Returns:
            The stripped name.

        Raises:
            ValueError: If the name is empty after stripping.
        """
        stripped = value.strip()
        if not stripped:
            raise ValueError("name must not be empty")
        return stripped


class SpellLookupResponse(BaseModel):
    """Resolved spell data, or null when the wiki has no such page.

    The ``spell`` payload (when present) holds name, level, school,
    casting_time, spell_range, components, duration, concentration,
    ritual, and description.
    """

    spell: Optional[Dict[str, Any]] = None


class SkillPlanRequest(BaseModel):
    """Request for a character's class + species/subspecies skill plan.

    `campaign` (optional) reads that campaign's rules wiki instead of the
    machine's default (`RAG_RULES_BASE_URL`).
    """

    class_name: str
    level: int = Field(default=1, ge=1, le=20)
    race: str = "Human"
    subspecies: Optional[str] = None
    campaign: Optional[str] = None


class SkillPlanResponse(BaseModel):
    """A skill plan: auto-granted skills/tools plus choice groups.

    ``granted``/``granted_tools`` are auto-proficient skill and tool names;
    ``choices`` is a list of {id, label, count, from, kind} where ``kind`` is
    one of skill/tool/skill_or_tool (an empty ``from`` means any of that kind).
    ``equipment_choices`` are the class starting-equipment groups (each {id,
    label, items:[{name, item_type}], gold} â€” take the items or the gold).
    ``subclass`` is {level, options:[names]} when the class chooses a subclass.
    ``source`` is "taxonomy" when the class plan came from the class taxonomy,
    else "template".
    """

    granted: List[str]
    granted_tools: List[str]
    granted_languages: List[str] = Field(default_factory=list)
    choices: List[Dict[str, Any]]
    equipment_choices: List[Dict[str, Any]] = Field(default_factory=list)
    subclass: Optional[Dict[str, Any]] = None
    source: str = "template"


class EquipmentDescribeRequest(BaseModel):
    """Request to resolve descriptions and types for a list of item names.

    `campaign` (optional) reads that campaign's rules wiki instead of the
    machine's default (`RAG_RULES_BASE_URL`).
    """

    names: List[str] = Field(default_factory=list)
    campaign: Optional[str] = None


class EquipmentItemInfo(BaseModel):
    """Resolved catalogue data for one item: prose description and type."""

    description: str = ""
    item_type: str = "item"


class EquipmentDescribeResponse(BaseModel):
    """Resolved equipment, keyed by the requested name.

    Names with no catalogue match are omitted from ``items``.
    """

    items: Dict[str, EquipmentItemInfo] = Field(default_factory=dict)


class TtsRequest(BaseModel):
    """Request to synthesise speech from text with a Piper voice."""

    text: str
    voice_id: str = ""
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    # Pitch shift in semitones, applied as a post-process (Piper has no pitch).
    pitch: float = Field(default=0.0, ge=-12.0, le=12.0)


class TtsVoiceEntry(BaseModel):
    """Per-character Piper voice settings for multi-voice segmentation."""

    voice_id: str
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    pitch: float = Field(default=0.0, ge=-12.0, le=12.0)


class TtsSegmentRequest(BaseModel):
    """Request to split story text into multi-voice TTS segments."""

    text: str
    # Name -> voice id string, or full entry with speed/pitch.
    character_voices: Dict[str, TtsVoiceEntry | str] = Field(default_factory=dict)
    known_characters: List[str] = Field(default_factory=list)
    known_npcs: List[str] = Field(default_factory=list)
    # Empty string means use the sidecar's default narrator voice.
    narrator_voice_id: str = ""


class TtsSegmentOut(BaseModel):
    """One speech segment ready for sequential Piper synthesis."""

    text: str
    speaker: str
    voice_id: str
    speed: float = 1.0
    pitch: float = 0.0


class TtsSegmentResponse(BaseModel):
    """Ordered speech segments for multi-voice story narration."""

    segments: List[TtsSegmentOut]


class PortraitRequest(BaseModel):
    """Request to generate a character portrait via local ComfyUI.

    ``profile`` carries the character fields the prompt builder understands
    (species, lineage, character_class, pronouns, background,
    personality_traits) plus optional ``appearance`` / ``arc_summary`` /
    ``backstory`` flavour keys.
    """

    profile: Dict[str, Any]
    # Omit to get a random seed; pass a value to reproduce a previous render.
    seed: Optional[int] = None
    # SD 1.5-class checkpoints need smaller dimensions than the SDXL defaults.
    width: Optional[int] = Field(default=None, ge=256, le=2048)
    height: Optional[int] = Field(default=None, ge=256, le=2048)
    # Explicit prompt override: when ``positive`` is set it drives generation
    # directly (the console's edited/stored prompt), and the profile is used only
    # for alt text. Empty falls back to building the prompt from the profile.
    positive: Optional[str] = None
    negative: Optional[str] = None
    # An existing portrait to keep the likeness of (IPAdapter). When set - and
    # the IPAdapter models are configured - the render is conditioned on this
    # image so it stays recognisably the same character. Omitted or unusable,
    # generation is plain text-to-image.
    reference_image_url: Optional[str] = None
    # How strongly the reference pulls the render towards the original face.
    # Capped below 1.5: past that the reference overwhelms the prompt entirely.
    identity_weight: Optional[float] = Field(default=None, ge=0.0, le=1.5)

    @field_validator("profile")
    @classmethod
    def reject_empty_profile(cls, value: Dict[str, Any]) -> Dict[str, Any]:
        """Reject an empty profile, which would yield a generic prompt.

        Args:
            value: The submitted character profile mapping.

        Returns:
            The unchanged profile mapping.

        Raises:
            ValueError: If the profile has no fields.
        """
        if not value:
            raise ValueError("profile must not be empty")
        return value


class PortraitResponse(BaseModel):
    """A generated portrait, base64-encoded for transport to Drupal."""

    image_base64: str
    # Echoed so a pleasing render can be reproduced or stored alongside the image.
    seed: int
    prompt: str
    alt: str
    # True when the render was conditioned on a reference portrait (IPAdapter).
    # Reported rather than assumed: a reference that could not be fetched or
    # uploaded degrades to text-to-image, and the console should say which it got
    # instead of promising a likeness it did not apply.
    used_reference: bool = False


class PromptRequest(BaseModel):
    """Request to build (and optionally AI-enhance) a portrait prompt."""

    profile: Dict[str, Any]
    # Existing prompt text to start from (e.g. the edited box). When omitted the
    # prompt is built from the profile.
    positive: Optional[str] = None
    # When true, an LLM expands the starting prompt into a richer one.
    enhance: bool = False


class PromptResponse(BaseModel):
    """A portrait prompt: the editable positive and the standard negative."""

    positive: str
    negative: str


class DescribeImageRequest(BaseModel):
    """Request to describe an existing image into a portrait prompt.

    ``profile`` supplies known character facts (species, lineage, class) used to
    prime the vision model so it reads fantasy features correctly.
    """

    image_url: str
    profile: Dict[str, Any] = Field(default_factory=dict)


class ArcStoryInput(BaseModel):
    """One story's text for character arc analysis, in campaign order."""

    content: str
    title: str = ""
    story_number: Optional[int] = None


class ArcAnalysisRequest(BaseModel):
    """Request to analyze a character's arc across their campaign's stories."""

    character_name: str
    campaign_name: str = ""
    stories: List[ArcStoryInput] = Field(default_factory=list)


class ArcMetricModel(BaseModel):
    """A single development metric's progression across stories."""

    label: str
    series: List[float] = Field(default_factory=list)
    direction: str = "stasis"
    obs: str = ""


class ArcRelationshipModel(BaseModel):
    """A character relationship arc."""

    target: str
    type: str = "neutral"
    strength: int = 5
    trust: int = 5
    note: str = ""


class ArcGoalModel(BaseModel):
    """A character goal and its progress."""

    description: str
    status: str = "active"
    progress: int = 0


class ArcStoryRequest(BaseModel):
    """Request to analyze a single story into one arc data point."""

    character_name: str
    content: str
    title: str = ""
    story_number: Optional[int] = None
    pronouns: str = ""


class ArcDataPointModel(BaseModel):
    """One story's arc data point (matches ArcDataPoint.to_dict)."""

    story_file: str = ""
    session_id: str = ""
    timestamp: str = ""
    metric_values: Dict[str, Any] = Field(default_factory=dict)
    observations: List[str] = Field(default_factory=list)
    key_events: List[str] = Field(default_factory=list)
    ai_analysis: str = ""


class CharacterDigestModel(BaseModel):
    """The little a model needs to reason about one character."""

    name: str
    summary: str = ""
    origin: str = ""
    faction: str = ""
    hooks: List[str] = Field(default_factory=list)


class RelationSuggestRequest(BaseModel):
    """Request one subject's relationship suggestions (one model call)."""

    subject: CharacterDigestModel
    others: List[CharacterDigestModel] = Field(default_factory=list)
    kind: str = "party"
    context: str = ""


class RelationSuggestionModel(BaseModel):
    """One suggested directed relationship between two characters."""

    source: str
    target: str
    relation_type: str = ""
    tier: int = 2
    note: str = ""


class RelationSuggestResponse(BaseModel):
    """Suggestions produced for one subject."""

    subject: str
    relations: List[RelationSuggestionModel] = Field(default_factory=list)


class RelationMergeRequest(BaseModel):
    """Request to merge per-subject batches into one deduplicated set."""

    batches: List[List[RelationSuggestionModel]] = Field(default_factory=list)


class RelationMergeResponse(BaseModel):
    """The merged, deduplicated relationship set."""

    relations: List[RelationSuggestionModel] = Field(default_factory=list)


class SessionRecapModel(BaseModel):
    """One stored session recap, as the console reads it off the campaign."""

    story_number: int = 0
    summary: str = ""


class ArcDraftRequest(BaseModel):
    """Request an arc proposal built from a campaign's played sessions."""

    campaign_name: str = ""
    recaps: List[SessionRecapModel] = Field(default_factory=list)
    party: List[str] = Field(default_factory=list)
    npcs: List[str] = Field(default_factory=list)


class ArcDraftModel(BaseModel):
    """A proposed story arc, before the operator has agreed to it."""

    title: str = ""
    premise: str = ""
    overall_plot: str = ""
    faction: str = ""
    party: List[str] = Field(default_factory=list)
    npcs: List[str] = Field(default_factory=list)


class ArcDraftResponse(BaseModel):
    """The proposed arc, or nothing when the model produced none."""

    draft: Optional[ArcDraftModel] = None


class NpcExtractRequest(BaseModel):
    """Request the NPC cast a campaign's played sessions name."""

    campaign_name: str = ""
    recaps: List[SessionRecapModel] = Field(default_factory=list)
    party: List[str] = Field(default_factory=list)
    known: List[str] = Field(default_factory=list)


class DiscoveredNpcModel(BaseModel):
    """One NPC the sessions name, matched against the roster or not."""

    name: str
    role: str = ""
    known: bool = False


class NpcExtractResponse(BaseModel):
    """The cast the sessions name; empty is a valid answer."""

    npcs: List[DiscoveredNpcModel] = Field(default_factory=list)


class ArcAggregateRequest(BaseModel):
    """Request to aggregate stored per-story data points into a full arc."""

    character_name: str
    campaign_name: str = ""
    pronouns: str = ""
    data_points: List[ArcDataPointModel] = Field(default_factory=list)


class ArcSynthesisRequest(BaseModel):
    """Request to synthesize an arc from stored per-story analysis texts."""

    character_name: str
    pronouns: str = ""
    story_texts: List[str] = Field(default_factory=list)


class ArcSynthesisResponse(BaseModel):
    """Arc synthesis from stored analyses: summary + relationships + goals."""

    summary: str = ""
    relationships: List[ArcRelationshipModel] = Field(default_factory=list)
    goals: List[ArcGoalModel] = Field(default_factory=list)


class ArcAnalysisResponse(BaseModel):
    """Structured character arc analysis result."""

    direction: str
    stage: str
    summary: str
    stories_analyzed: int
    updated_at: str
    metrics: Dict[str, ArcMetricModel] = Field(default_factory=dict)
    relationships: List[ArcRelationshipModel] = Field(default_factory=list)
    goals: List[ArcGoalModel] = Field(default_factory=list)


class StoryRosterPerson(BaseModel):
    """A campaign character the story-image endpoints may match a name against."""

    name: str = Field(..., min_length=1)
    character_id: str = Field(default="", description="Drupal UUID when known")
    portrait_url: str = Field(default="")
    appearance: str = Field(default="")
    is_npc: bool = False


class StoryEventsRequest(BaseModel):
    """Request key visual moments from a story body."""

    body: str
    title: str = ""
    roster: List[StoryRosterPerson] = Field(default_factory=list)

    @field_validator("body")
    @classmethod
    def reject_empty_body(cls, value: str) -> str:
        """Reject a blank story, which would yield no events.

        Args:
            value: The submitted body.

        Returns:
            The stripped body.

        Raises:
            ValueError: If the body is empty after stripping.
        """
        stripped = value.strip()
        if not stripped:
            raise ValueError("body must not be empty")
        return stripped


class StoryEventModel(BaseModel):
    """One selectable moment extracted from a story."""

    title: str
    one_line: str = ""
    excerpt: str = ""


class StoryEventsResponse(BaseModel):
    """Key visual moments, empty when none were found."""

    events: List[StoryEventModel] = Field(default_factory=list)


class StoryScenePerson(BaseModel):
    """Someone the operator left in the shot, with optional likeness."""

    name: str = Field(..., min_length=1)
    character_id: str = Field(default="", description="Drupal UUID when matched")
    portrait_url: str = Field(default="")
    appearance: str = Field(default="")
    is_npc: bool = False
    use_likeness: bool = False
    action: str = Field(
        default="", description="what this person is doing in this shot"
    )
    known: bool = False


class StoryLimb(BaseModel):
    """One joint of a staged skeleton, in the figure's own layout units.

    ``x`` is from the figure's centre and ``y`` from the top of its box, both
    as fractions of the box, so a move survives the figure being walked
    further back and shrunk.
    """

    joint: str = Field(..., min_length=1, description="e.g. r_wrist, l_knee")
    x: float
    y: float


class StoryPlacement(BaseModel):
    """Where one character stands, as the console's staging editor sets it."""

    name: str = Field(..., min_length=1)
    lateral: float = Field(
        default=0.5, ge=0.0, le=1.0,
        description="0 at the left edge of the frame, 1 at the right",
    )
    depth: float = Field(
        default=1.0, ge=1.0, le=3.0,
        description="1 at the front of the scene, larger further back",
    )
    pose: str = Field(default="", description="stance, or empty to choose one")
    facing: str = Field(
        default="",
        description="which way this one character is turned; empty lets the "
                    "stance decide. Per character, not per scene: one angle "
                    "for the cast cannot say a group walks away while "
                    "someone follows them",
    )
    toward: str = Field(
        default="",
        description="left|right: which way along the frame that turn points. "
                    "Empty is right. Facing alone cannot say it, so a cast "
                    "all set to profile faced the same way",
    )
    order: int = Field(
        default=0, ge=0,
        description="who wins an overlap: 1 is painted last and comes out "
                    "whole. 0 lets depth decide. Separate from depth because "
                    "apparent size is not distance - a halfling at the front "
                    "is smaller than an orc at the back",
    )
    # A list, not a map: the render goes through Drupal's job payload, and
    # PHP re-encodes an empty JSON object as [], which a map would reject.
    limbs: List[StoryLimb] = Field(
        default_factory=list,
        description="joints the operator dragged, placed after the turn",
    )
    skeleton: List[StoryLimb] = Field(
        default_factory=list,
        description="every draggable joint as drawn, on responses",
    )
    # Filled on the way out only. The console hit-tests a drag against the
    # box the staging produced, so returning it beside the numbers that made
    # it saves the editor from reimplementing the layout in TypeScript.
    box: List[int] = Field(
        default_factory=list,
        description="left, top, width, height in canvas pixels, on responses",
    )


class StoryStageRequest(BaseModel):
    """Ask for the skeleton preview of a staging, before any render."""

    people: List[StoryScenePerson] = Field(default_factory=list)
    placements: List[StoryPlacement] = Field(default_factory=list)
    shot: str = Field(default=DEFAULT_SHOT, description="wide|full|medium|close")


class StoryStageResponse(BaseModel):
    """The skeleton canvas and the staging it was drawn from."""

    image_base64: str
    width: int
    height: int
    placements: List[StoryPlacement] = Field(default_factory=list)
    poses: List[str] = Field(default_factory=list)
    facings: List[str] = Field(default_factory=list)
    towards: List[str] = Field(default_factory=list)


class StorySceneOption(BaseModel):
    """One named setting or mood the console can offer."""

    name: str
    description: str


class StoryStagingResponse(BaseModel):
    """The staging vocabulary, so the console need not hardcode it."""

    settings: List[StorySceneOption] = Field(default_factory=list)
    moods: List[StorySceneOption] = Field(default_factory=list)


class StorySceneRequest(BaseModel):
    """Request a scene illustration of one selected event."""

    excerpt: str
    title: str = ""
    roster: List[StoryRosterPerson] = Field(default_factory=list)
    people: List[StoryScenePerson] = Field(default_factory=list)
    seed: Optional[int] = None
    shot: str = Field(default=DEFAULT_SHOT, description="wide|full|medium|close")
    angle: str = Field(
        default=DEFAULT_ANGLE, description="front|three_quarter|side|behind"
    )
    regions: bool = Field(
        default=False,
        description="Paint each character in their own masked region",
    )
    # The shot analysis writes a setting and a mood of its own. These
    # override it when the operator has an opinion, and are left empty when
    # they do not - so a scene nobody has staged still renders.
    setting: str = Field(
        default="",
        description="a named setting, or free text used as the place",
    )
    mood: str = Field(
        default="", description="a named mood, or free text used as the tone"
    )
    placements: List[StoryPlacement] = Field(
        default_factory=list,
        description="staging from the preview; empty means evenly spaced",
    )

    @field_validator("excerpt")
    @classmethod
    def reject_empty_excerpt(cls, value: str) -> str:
        """Reject a blank excerpt, which would yield a generic scene.

        Args:
            value: The submitted excerpt.

        Returns:
            The stripped excerpt.

        Raises:
            ValueError: If the excerpt is empty after stripping.
        """
        stripped = value.strip()
        if not stripped:
            raise ValueError("excerpt must not be empty")
        return stripped


class StorySceneResponse(BaseModel):
    """A generated scene, base64-encoded for transport to Drupal."""

    image_base64: str
    seed: int
    prompt: str
    alt: str
    setting: str = ""
    action: str = ""
    mood: str = ""
    used_ipadapter: int = 0
    lead_faces: List[str] = Field(default_factory=list)
    swapped_faces: List[str] = Field(default_factory=list)
    people: List[StoryScenePerson] = Field(default_factory=list)


class FguSessionsRequest(BaseModel):
    """Which FGU campaign's chat log to list."""

    campaign: str


class FguSessionModel(BaseModel):
    """One session date in an FGU chat log."""

    date: str
    fights: int
    scenes: int
    events: int


class FguSessionsResponse(BaseModel):
    """The sessions with something in them, newest first."""

    campaign: str
    sessions: List[FguSessionModel]


class FguBeatSheetRequest(BaseModel):
    """One session (or one fight of it) to turn into a beat sheet."""

    campaign: str
    date: str
    fight: Optional[int] = None
    party: List[str] = Field(default_factory=list)


class FguBeatSheetResponse(BaseModel):
    """The beat sheet text, whispers excluded."""

    beat_sheet: str


class LoreLookupRequest(BaseModel):
    """A page to look up for one campaign's world."""

    campaign: str
    page: str

    @field_validator("campaign", "page")
    @classmethod
    def strip_required(cls, value: str) -> str:
        """Strip whitespace and reject a blank campaign or page.

        Args:
            value: Raw value.

        Returns:
            The stripped value.

        Raises:
            ValueError: If the value is empty after stripping.
        """
        stripped = value.strip()
        if not stripped:
            raise ValueError("must not be empty")
        return stripped


class LoreSectionModel(BaseModel):
    """One wiki section."""

    title: str = ""
    content: str = ""


class WorldNoteModel(BaseModel):
    """The table's own version of a place, faction or topic."""

    name: str
    kind: str
    text: str


class LoreLookupResponse(BaseModel):
    """What the campaign's world says about a page.

    ``world_note`` is the table's version and wins over the wiki. ``wiki`` is
    the wiki the page came from (empty when only the note covered it).
    """

    world_note: Optional[WorldNoteModel] = None
    wiki: str = ""
    title: str = ""
    url: str = ""
    sections: List[LoreSectionModel] = Field(default_factory=list)


class ErrorResponse(BaseModel):
    """Shared error envelope returned by all sidecar endpoints on failure."""

    error: str
    detail: str
