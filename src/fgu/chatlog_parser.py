"""Parse a Fantasy Grounds Unity chat log into typed events, fights and scenes.

FGU appends every session of a campaign to one ``chatlog.html``: HTML
fragments, one message per ``<br />``, with entities encoded. A session starts
at a ``Session started at YYYY-MM-DD / HH:MM`` line; one date can hold several
(restarts), so the date is the unit.

The outcome of an action is on its resolution line, which follows the roll and
names both sides::

    [Attack (R)] Sorcerous Burst [13][Vaelis Orin ]-> [Giant Octopus][MISS]
    [Damage] Constrict [8][Giant Snake]-> [Orc 1][STATUS: Heavy]
    [Save] [4] [vs DC 15][Gandalf]-> [Orc 1][FAILURE]

so attacks, damage, saves and heals are read from those, and the raw roll
lines before them are skipped. Rolls with no resolution line (skill checks,
table rolls, initiative) are read from the roll line itself. Actor names can
carry a trailing space; they are trimmed everywhere.

Pure functions only: nothing here reads files except :func:`load_sessions`.
"""

import html
import re
from typing import Callable, Dict, List, NamedTuple, Optional, Pattern, Set, Tuple

from src.utils.file_io import read_text_file

# Event kinds.
KIND_INIT = "init"
KIND_ROUND = "round"
KIND_TURN = "turn"
KIND_ATTACK = "attack"
KIND_DAMAGE = "damage"
KIND_SAVE = "save"
KIND_HEAL = "heal"
KIND_CAST = "cast"
KIND_EFFECT = "effect"
KIND_SKILL = "skill"
KIND_TABLE = "table"
KIND_ITEM = "item"
KIND_REST = "rest"
KIND_WHISPER = "whisper"
KIND_CHAT = "chat"
# Table talk: chat typed under a player's account name or by the GM, not in
# character. Never told in a story.
KIND_OOC = "ooc"
# Character setup: "Trait 'Brave' added to 'Frodo'." from FGU's character
# wizard. Never told; its names tell the beat sheet who the player
# characters are when the GM rolled everyone's initiative.
KIND_SETUP = "setup"

# The host's own chat name.
GM_NAME = "GM"

# Segment kinds.
FIGHT = "fight"
SCENE = "scene"

# An initiative roll's side: a player rolled it, or the host rolled it for an
# NPC (companions and monsters alike).
SIDE_PC = "pc"
SIDE_NPC = "npc"

# Resolution outcomes that decide an attack or a save.
OUTCOMES = frozenset({
    "HIT", "MISS", "CRITICAL HIT", "AUTOMATIC MISS", "SUCCESS", "FAILURE",
    "AUTOMATIC SUCCESS", "AUTOMATIC FAILURE",
})

# Kinds that belong to a fight, and kinds that mean the table has moved on.
# Skill checks are neither: a stealth roll happens mid-fight as often as an
# investigation after it, so a skill never starts or ends a fight on its own.
COMBAT_KINDS = frozenset({
    KIND_INIT, KIND_ROUND, KIND_TURN, KIND_ATTACK, KIND_DAMAGE, KIND_SAVE,
    KIND_HEAL, KIND_CAST, KIND_EFFECT,
})
CALM_KINDS = frozenset({KIND_TABLE, KIND_ITEM, KIND_CHAT, KIND_WHISPER, KIND_REST})

# This many calm events in a row end a fight. FGU logs no end of combat.
CALM_BREAK = 3

_SESSION = re.compile(r"^Session started at (\d{4}-\d{2}-\d{2})")
_TAG = re.compile(r"<[^>]+>")
_BRACKET = re.compile(r"\[([^\]]*)\]")

_NOISE: Tuple[Pattern[str], ...] = tuple(re.compile(p) for p in (
    r"^Fantasy Grounds - v",
    r"ruleset \(\d{4}-",
    r"Copyright",
    r"Extension v\d",
    r"^Dungeons & Dragons, D&D,",
    r"^'.*' (?:connected|disconnected)$",
    r"^Setting option \(",
    r"^-{5,}",
    r"^[^:\n]+:\s*(?:Gained|Used) Inspiration$",
    # A bare die with no tag ("Gandalf:  [d100 = 28]") means nothing alone.
    r"^[^\[\]:\n]+?\s*:\s+\[[^\]]*=\s*-?\d+\]$",
))

_ACTOR = r"(?P<actor>[^\[\]:\n]+?)\s*:\s*"


class ChatEvent(NamedTuple):
    """One meaningful chat log message.

    Attributes:
        seq: Position in the session, for ordering.
        kind: One of the ``KIND_*`` values.
        actor: Who acted (the saver, for a save).
        name: The attack, spell, skill, table, item, condition or rest.
        target: Who it was aimed at (the source of the effect, for a save).
        result: The deciding outcome (``HIT``, ``FAILURE``...), the table
            result, or the initiative side.
        status: The target's status after damage (``Wounded``, ``Dying``...).
        flags: Other resolution tags, as logged.
        text: Free text: chat, whisper, or a multi-line message.
        combat_round: The round it happened in, 0 outside a round.
    """

    seq: int
    kind: str
    actor: str = ""
    name: str = ""
    target: str = ""
    result: str = ""
    status: str = ""
    flags: Tuple[str, ...] = ()
    text: str = ""
    combat_round: int = 0


class Segment(NamedTuple):
    """A fight or the scene between fights.

    Attributes:
        kind: ``FIGHT`` or ``SCENE``.
        number: 1-based, counted separately for fights and scenes.
        events: The events, in log order.
    """

    kind: str
    number: int
    events: Tuple[ChatEvent, ...]


def clean_messages(raw: str) -> List[str]:
    """Split raw chat log HTML into plain-text messages.

    Args:
        raw: The ``chatlog.html`` contents.

    Returns:
        One string per message, tags stripped and entities decoded; a
        multi-line message keeps its line breaks.
    """
    messages: List[str] = []
    for chunk in raw.split("<br />"):
        text = html.unescape(_TAG.sub("", chunk)).replace("\r\n", "\n").replace("\r", "\n")
        joined = "\n".join(line.strip() for line in text.split("\n") if line.strip())
        if joined:
            messages.append(joined)
    return messages


def split_sessions(messages: List[str]) -> Dict[str, List[str]]:
    """Group messages by session date, merging restarts on the same date.

    Args:
        messages: Output of :func:`clean_messages`.

    Returns:
        Messages per ``YYYY-MM-DD`` date, in log order. Messages before the
        first session marker are dropped.
    """
    sessions: Dict[str, List[str]] = {}
    current: Optional[str] = None
    for message in messages:
        match = _SESSION.match(message)
        if match:
            date = str(match.group(1))
            sessions.setdefault(date, [])
            current = date
        elif current is not None:
            sessions[current].append(message)
    return sessions


def _is_noise(message: str) -> bool:
    """True for banners, connection notices, settings and bare dice."""
    return any(pattern.search(message) for pattern in _NOISE)


def _strip_side(name: str) -> str:
    """Drop the ``at``/``to`` prefix FGU puts on some targets."""
    for prefix in ("at ", "to "):
        if name.startswith(prefix):
            return name[len(prefix):].strip()
    return name.strip()


def _split_outcome(tags: List[str]) -> Tuple[str, str, Tuple[str, ...]]:
    """Read the result, the status and the other flags from resolution tags."""
    result = ""
    status = ""
    flags: List[str] = []
    for tag in tags:
        if tag in OUTCOMES and not result:
            result = tag
        elif tag.startswith("STATUS: "):
            status = tag[len("STATUS: "):].strip()
        else:
            flags.append(tag)
    return result, status, tuple(flags)


def _parse_sides(rest: str) -> Tuple[str, str, str, str, Tuple[str, ...]]:
    """Read actor, target and outcome from what follows a resolution total.

    ``[vs DC 15][Gandalf]-> [Orc 1][FAILURE]`` or, with no target,
    ``[vs DC 14][Orc 1][FAILURE]``.

    Returns:
        actor, target, result, status, flags.
    """
    left, arrow, right = rest.partition("->")
    left_tags = [t.strip() for t in _BRACKET.findall(left) if not t.startswith("vs ")]
    if arrow:
        right_tags = [t.strip() for t in _BRACKET.findall(right)]
        actor = left_tags[-1] if left_tags else ""
        target = _strip_side(right_tags[0]) if right_tags else ""
        outcome_tags = right_tags[1:]
    else:
        actor = left_tags[0] if left_tags else ""
        target = ""
        outcome_tags = left_tags[1:]
    result, status, flags = _split_outcome(outcome_tags)
    return actor, target, result, status, flags


_RESOLVE = re.compile(
    r"^\[(?P<kind>Attack|Damage|Save|Heal)[^\]]*\]\s*(?P<name>[^\[]*?)\s*"
    r"\[(?P<total>-?\d+)\](?P<rest>.*)$",
    re.DOTALL,
)
_RESOLVE_KINDS = {
    "Attack": KIND_ATTACK, "Damage": KIND_DAMAGE, "Save": KIND_SAVE, "Heal": KIND_HEAL,
}


def _resolution(seq: int, match: "re.Match[str]") -> ChatEvent:
    """Build an attack, damage, save or heal event from a resolution line."""
    actor, target, result, status, flags = _parse_sides(match.group("rest"))
    return ChatEvent(
        seq=seq, kind=_RESOLVE_KINDS[match.group("kind")], actor=actor,
        name=match.group("name").strip(), target=target, result=result,
        status=status, flags=flags,
    )


def _effect(seq: int, match: "re.Match[str]") -> Optional[ChatEvent]:
    """Build a condition event; expiries and repeats are not events."""
    rest = match.group("rest")
    if "EXPIRED" in rest or "ALREADY EXISTS" in rest:
        return None
    tags = [t.strip() for t in _BRACKET.findall(rest)]
    target = next((_strip_side(t) for t in tags if t.startswith("to ")), "")
    actor = next((t[len("by "):].strip() for t in tags if t.startswith("by ")), "")
    return ChatEvent(seq=seq, kind=KIND_EFFECT, actor=actor,
                     name=match.group("name").strip(), target=target)


_Builder = Callable[[int, "re.Match[str]"], Optional[ChatEvent]]

# Decision table: the first pattern that matches decides the event. Order
# matters - the actor-prefixed roll lines come after the resolution lines,
# and typed chat comes last because it matches any "Name: text".
_RULES: Tuple[Tuple[Pattern[str], _Builder], ...] = (
    (re.compile(r"^\[ROUND (?P<n>\d+)\]$"),
     lambda s, m: ChatEvent(seq=s, kind=KIND_ROUND, name=m.group("n"))),
    (re.compile(r"^\[TURN\] (?P<actor>.+?)(?:\s{2,}.*)?$"),
     lambda s, m: ChatEvent(seq=s, kind=KIND_TURN, actor=m.group("actor").strip())),
    (re.compile(r"^(?P<name>.+?) added to '(?P<actor>[^'\n]+)'\.?(?: \(\d+\))?$"),
     lambda s, m: ChatEvent(seq=s, kind=KIND_SETUP, actor=m.group("actor").strip(),
                            name=m.group("name").strip())),
    (re.compile(r"^\[INIT\] (?P<actor>.+?)(?: \([+-]?\d+\))? \["),
     lambda s, m: ChatEvent(seq=s, kind=KIND_INIT, actor=m.group("actor").strip(),
                            result=SIDE_NPC)),
    (_RESOLVE, _resolution),
    (re.compile(r"^Effect \['(?P<name>[^;'*\]]+)[^\]]*\]\s*->\s*(?P<rest>.*)$"), _effect),
    (re.compile(r"^Item: (?P<name>.+)$"),
     lambda s, m: ChatEvent(seq=s, kind=KIND_ITEM, name=m.group("name").strip())),
    (re.compile(r"^Party taking (?P<name>(?:Long|Short) Rest)"),
     lambda s, m: ChatEvent(seq=s, kind=KIND_REST, name=m.group("name"))),
    (re.compile(r"^-> (?P<actor>[^:\n]+?)\s*:\s*(?P<text>.*)$", re.DOTALL),
     lambda s, m: ChatEvent(seq=s, kind=KIND_WHISPER, actor=m.group("actor").strip(),
                            text=m.group("text").strip())),
    (re.compile(_ACTOR + r"\[INIT\]"),
     lambda s, m: ChatEvent(seq=s, kind=KIND_INIT, actor=m.group("actor").strip(),
                            result=SIDE_PC)),
    (re.compile(_ACTOR + r"\[CAST\]\s*(?P<name>[^\[]+?)\s*(?:\[at (?P<target>[^\]]+)\])?$"),
     lambda s, m: ChatEvent(seq=s, kind=KIND_CAST, actor=m.group("actor").strip(),
                            name=m.group("name").strip(),
                            target=(m.group("target") or "").strip())),
    (re.compile(_ACTOR + r"\[(?:SKILL|CHECK)\]\s*(?P<name>[^\[]+?)\s*\["),
     lambda s, m: ChatEvent(seq=s, kind=KIND_SKILL, actor=m.group("actor").strip(),
                            name=m.group("name").strip())),
    (re.compile(_ACTOR + r"\[TABLE\]\s*(?P<name>.+?)\s*=\s*\["),
     lambda s, m: ChatEvent(seq=s, kind=KIND_TABLE, actor=m.group("actor").strip(),
                            name=m.group("name").strip())),
    # Any other tagged roll line repeats what its resolution line says.
    (re.compile(_ACTOR + r"\["), lambda s, m: None),
    (re.compile(_ACTOR + r"(?P<text>[^\[].*)$", re.DOTALL),
     lambda s, m: ChatEvent(seq=s, kind=KIND_CHAT, actor=m.group("actor").strip(),
                            text=m.group("text").strip())),
)


def classify(seq: int, message: str) -> Optional[ChatEvent]:
    """Turn one message into an event, or None for noise and repeats.

    Args:
        seq: The message's position in the session.
        message: One cleaned message.

    Returns:
        The event, or None when the message carries nothing for a story.
    """
    if _is_noise(message):
        return None
    for pattern, build in _RULES:
        match = pattern.match(message)
        if match:
            return build(seq, match)
    return None


_CONNECTED = re.compile(r"^'(?P<user>.+)' (?:connected|disconnected)$")


def account_names(messages: List[str]) -> Set[str]:
    """The players' FGU account names, from the connection notices.

    Args:
        messages: One session's messages.

    Returns:
        The account names, lower-cased (the log is not consistent about case).
    """
    names = set()
    for message in messages:
        match = _CONNECTED.match(message)
        if match:
            names.add(match.group("user").strip().casefold())
    return names


def parse_session(messages: List[str]) -> List[ChatEvent]:
    """Parse one session's messages into events.

    A table roll's result is the plain message right after it ("Treasure"),
    so that line becomes the table event's result. Chat under an account name
    or from the GM is table talk (``KIND_OOC``); chat under a character's
    name is kept as speech. Each event carries the round it fell in; a new
    round 1 starts the count again.

    Args:
        messages: One session's messages, from :func:`split_sessions`.

    Returns:
        The events, in log order.
    """
    accounts = account_names(messages) | {GM_NAME.casefold()}
    events: List[ChatEvent] = []
    combat_round = 0
    for seq, message in enumerate(messages):
        event = classify(seq, message)
        if event is not None and event.kind == KIND_CHAT and event.actor.casefold() in accounts:
            event = event._replace(kind=KIND_OOC)
        if event is None:
            last = events[-1] if events else None
            if (last is not None and last.kind == KIND_TABLE and not last.result
                    and not _is_noise(message) and "\n" not in message):
                events[-1] = last._replace(result=message.strip())
            continue
        if event.kind == KIND_ROUND:
            combat_round = int(event.name)
        elif event.kind == KIND_REST:
            combat_round = 0
        events.append(event._replace(combat_round=combat_round))
    return events


class _Segmenter:
    """Splits events into fights and scenes; see :func:`segment_session`."""

    def __init__(self) -> None:
        self.segments: List[Segment] = []
        self.current: List[ChatEvent] = []
        self.in_fight = False
        self.calm: List[ChatEvent] = []

    def close(self, kind: str) -> None:
        """Store the events gathered so far as a segment of ``kind``."""
        if self.current:
            number = 1 + sum(1 for s in self.segments if s.kind == kind)
            self.segments.append(Segment(kind, number, tuple(self.current)))
        self.current = []

    def start_fight(self) -> None:
        """Close whatever was open and begin a new fight.

        Calm events held back at the end of a previous fight become the
        scene between the two fights.
        """
        if self.in_fight:
            self.close(FIGHT)
            self.current = self.calm
            self.calm = []
        self.close(SCENE)
        self.in_fight = True

    def end_fight(self) -> None:
        """Close the fight; the calm events held back open the next scene."""
        self.close(FIGHT)
        self.in_fight = False
        self.current = self.calm
        self.calm = []

    def feed(self, event: ChatEvent, previous: Optional[ChatEvent]) -> None:
        """Place one event."""
        opens_fight = event.kind == KIND_INIT and (previous is None or previous.kind != KIND_INIT)
        if opens_fight and (not self.in_fight or self._fight_has_rounds()):
            self.start_fight()
        if not self.in_fight:
            self.current.append(event)
            return
        # Calm events and skill checks wait: more fighting pulls them back
        # into the fight, enough calm ends it.
        if event.kind not in COMBAT_KINDS:
            self.calm.append(event)
            calm_count = sum(1 for e in self.calm if e.kind in CALM_KINDS)
            if calm_count >= CALM_BREAK or event.kind == KIND_REST:
                self.end_fight()
            return
        self.current.extend(self.calm)
        self.calm = []
        self.current.append(event)

    def _fight_has_rounds(self) -> bool:
        """True once the open fight has started a round."""
        return any(e.kind == KIND_ROUND for e in self.current)

    def finish(self) -> List[Segment]:
        """Close the last segment and return them all."""
        if self.in_fight:
            self.close(FIGHT)
            self.in_fight = False
        self.current.extend(self.calm)
        self.calm = []
        self.close(SCENE)
        return self.segments


def segment_session(events: List[ChatEvent]) -> List[Segment]:
    """Split a session's events into fights and the scenes between them.

    A fight opens at an initiative roll that follows something other than
    initiative, unless a fight is open and has not reached its first round
    yet (the rest of that roll-off). It closes after ``CALM_BREAK`` calm
    events in a row (tables, items, chat, whispers; skill checks in between
    do not count) or at a rest, and those events open the next scene. Calm
    events followed by more fighting stay in the fight.

    Args:
        events: Output of :func:`parse_session`.

    Returns:
        Fights and scenes in order, each numbered within its kind.
    """
    segmenter = _Segmenter()
    previous: Optional[ChatEvent] = None
    for event in events:
        segmenter.feed(event, previous)
        previous = event
    return segmenter.finish()


def parse_chatlog(raw: str) -> Dict[str, List[ChatEvent]]:
    """Parse a whole chat log into events per session date.

    Args:
        raw: The ``chatlog.html`` contents.

    Returns:
        Events per ``YYYY-MM-DD`` date.
    """
    return {date: parse_session(messages)
            for date, messages in split_sessions(clean_messages(raw)).items()}


def load_sessions(path: str) -> Dict[str, List[ChatEvent]]:
    """Read and parse a chat log file.

    Args:
        path: Path to ``chatlog.html``.

    Returns:
        Events per session date.

    Raises:
        FileNotFoundError: When there is no file at ``path``.
    """
    raw = read_text_file(path)
    if raw is None:
        raise FileNotFoundError(f"No chat log at {path}")
    return parse_chatlog(raw)
