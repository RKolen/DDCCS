"""Condense a session's fights and scenes into a beat sheet.

The beat sheet is what a story is written from: who acted first, who hit and
who missed, who was hurt, who fell and to what, what was found and said.
Outcomes only, in words - no dice, totals or DCs - so a writer cannot change
whether something happened, only how it is told.

Sides are inferred, since the log does not mark them: player initiative rolls
and their companions (``Wolf (Gandalf)``) are the party; whoever attacks the
party or is attacked by it is an opponent; whoever attacks an opponent sides
with the party.
"""

import re
from dataclasses import dataclass, field
from typing import Callable, Dict, FrozenSet, List, Optional, Sequence, Set, Tuple

from src.fgu.chatlog_parser import (
    FIGHT,
    KIND_ATTACK,
    KIND_CAST,
    KIND_CHAT,
    KIND_DAMAGE,
    KIND_EFFECT,
    KIND_HEAL,
    KIND_INIT,
    KIND_ITEM,
    KIND_REST,
    KIND_SAVE,
    KIND_SETUP,
    KIND_SKILL,
    KIND_TABLE,
    KIND_TURN,
    KIND_WHISPER,
    SIDE_PC,
    ChatEvent,
    Segment,
    segment_session,
)

# How a damage status reads. Dying and Dead are falls, told with their cause.
STATUS_WORDS = {
    "Wounded": "is wounded",
    "Heavy": "is badly hurt",
    "Critical": "is close to falling",
}
FALLEN = frozenset({"Dying", "Dead"})

# Conditions worth a beat. Light, sneak attack and other bookkeeping effects
# are not.
CONDITIONS = frozenset({
    "Blinded", "Charmed", "Deafened", "Frightened", "Grappled", "Incapacitated",
    "Invisible", "Paralyzed", "Petrified", "Poisoned", "Prone", "Restrained",
    "Stunned", "Unconscious",
})

# FGU names a creature the players have not identified "Unidentified".
_UNIDENTIFIED = re.compile(r"^Unidentified(?: (\d+))?$")
_OWNER = re.compile(r"\(([^)]+)\)$")

# A chat line longer than this is cut, so one pasted wall of text cannot
# swamp the sheet.
_CHAT_CHARS = 300


def display_name(name: str) -> str:
    """How a combatant reads in the sheet ("Unidentified 2" -> a creature)."""
    match = _UNIDENTIFIED.match(name)
    if match is None:
        return name
    return f"unidentified creature {match.group(1)}" if match.group(1) else "unidentified creature"


def is_known_player(name: str, known: FrozenSet[str]) -> bool:
    """True when a combatant is one of the known player characters.

    Matches the whole name or the first name, so a character created as
    "Gandalf" and renamed "Gandalf the Grey" is still recognised.
    """
    folded = name.casefold().split()
    if not folded:
        return False
    for player in known:
        parts = player.casefold().split()
        if parts and (parts == folded or parts[0] == folded[0]):
            return True
    return False


def find_sides(
    events: Tuple[ChatEvent, ...], known: FrozenSet[str] = frozenset(),
) -> Tuple[Set[str], Set[str]]:
    """Work out the party side and the opposing side of a fight.

    Players are those who rolled their own initiative, plus any combatant
    matching ``known`` - which is how the party is found when the GM rolled
    everyone's initiative.

    Args:
        events: The fight's events.
        known: Player character names from elsewhere (the campaign's party,
            or FGU's character setup lines).

    Returns:
        The party side (players, companions, allies) and the opponents.
    """
    players = {e.actor for e in events if e.kind == KIND_INIT
               and (e.result == SIDE_PC or is_known_player(e.actor, known))}
    first_names = {p.split()[0] for p in players if p}
    party = set(players)
    for e in events:
        owner = _OWNER.search(e.actor) if e.kind == KIND_INIT else None
        if owner is not None and owner.group(1).split()[0] in first_names:
            party.add(e.actor)
    foes: Set[str] = set()
    blows = [e for e in events if e.kind in (KIND_ATTACK, KIND_DAMAGE)
             and e.actor and e.target and e.actor != e.target]
    changed = True
    while changed:
        changed = False
        for e in blows:
            joined = _side_of(e, party, foes)
            if joined is not None:
                side, name = joined
                side.add(name)
                changed = True
    return party, foes


def _side_of(
    blow: ChatEvent, party: Set[str], foes: Set[str],
) -> Optional[Tuple[Set[str], str]]:
    """Which side a blow puts a not-yet-placed combatant on, if any."""
    known = party | foes
    if blow.target in party and blow.actor not in known:
        return foes, blow.actor
    if blow.actor in party and blow.target not in known:
        return foes, blow.target
    if blow.target in foes and blow.actor not in known:
        return party, blow.actor
    return None


@dataclass
class _FightState:
    """What the fight beats need to remember between events.

    Attributes:
        attacked: (round, actor, name) of every attack. A cast followed by
            an attack of the same name is told by the attack, so the cast
            line is skipped.
        statuses: Each combatant's last known status.
        conditions: (condition, target) pairs already told.
    """

    attacked: FrozenSet[Tuple[int, str, str]]
    statuses: Dict[str, str] = field(default_factory=dict)
    conditions: Set[Tuple[str, str]] = field(default_factory=set)


def _fight_state(events: Tuple[ChatEvent, ...]) -> _FightState:
    """A fresh state for one fight."""
    return _FightState(attacked=frozenset(
        (e.combat_round, e.actor, e.name) for e in events if e.kind == KIND_ATTACK))


def _with(name: str) -> str:
    """" with <name>" when the action has one."""
    return f" with {name}" if name else ""


def _attack_beat(e: ChatEvent, _state: _FightState) -> Optional[str]:
    actor, target = display_name(e.actor), display_name(e.target)
    if e.result == "CRITICAL HIT":
        return f"{actor} lands a critical hit on {target}{_with(e.name)}"
    if e.result == "HIT":
        return f"{actor} hits {target}{_with(e.name)}"
    if e.result in ("MISS", "AUTOMATIC MISS"):
        return f"{actor} misses {target}{_with(e.name)}"
    return None


def _damage_beat(e: ChatEvent, state: _FightState) -> Optional[str]:
    if not e.target or e.actor == e.target:
        return None
    before = state.statuses.get(e.target, "")
    if e.status:
        state.statuses[e.target] = e.status
    actor, target = display_name(e.actor), display_name(e.target)
    cause = f"{actor}'s {e.name}" if e.name else actor
    if e.status == "Dead" and before != "Dead":
        return f"{target} is killed by {cause}"
    exceeded = any(flag.startswith("DAMAGE EXCEEDS") for flag in e.flags)
    if e.status in FALLEN and (before not in FALLEN or exceeded):
        return f"{target} falls to {cause}"
    if e.status in STATUS_WORDS and e.status != before:
        return f"{target} {STATUS_WORDS[e.status]}"
    return None


def _save_beat(e: ChatEvent, _state: _FightState) -> Optional[str]:
    actor = display_name(e.actor)
    source = f" {display_name(e.target)}" if e.target else ""
    if e.result in ("SUCCESS", "AUTOMATIC SUCCESS"):
        return f"{actor} resists{source}" if source else f"{actor} holds firm"
    if e.result in ("FAILURE", "AUTOMATIC FAILURE"):
        return f"{actor} fails to resist{source}" if source else f"{actor} gives way"
    return None


def _heal_beat(e: ChatEvent, state: _FightState) -> Optional[str]:
    if not e.target:
        return None
    before = state.statuses.get(e.target, "")
    state.statuses[e.target] = "Healthy"
    actor, target = display_name(e.actor), display_name(e.target)
    if before in FALLEN:
        return f"{actor} brings {target} back up" if e.actor else f"{target} is brought back up"
    return f"{actor} heals {target}" if e.actor else f"{target} is healed"


def _cast_beat(e: ChatEvent, state: _FightState) -> Optional[str]:
    if (e.combat_round, e.actor, e.name) in state.attacked:
        return None
    at = f" at {display_name(e.target)}" if e.target else ""
    return f"{display_name(e.actor)} casts {e.name}{at}"


def _effect_beat(e: ChatEvent, state: _FightState) -> Optional[str]:
    key = (e.name, e.target)
    if e.name not in CONDITIONS or not e.target or key in state.conditions:
        return None
    state.conditions.add(key)
    by = f" by {display_name(e.actor)}" if e.actor and e.actor != e.target else ""
    return f"{display_name(e.target)} is {e.name.lower()}{by}"


def _skill_beat(e: ChatEvent, _state: _FightState) -> Optional[str]:
    return f"{display_name(e.actor)} tries {e.name}"


_FIGHT_BEATS: Dict[str, Callable[[ChatEvent, _FightState], Optional[str]]] = {
    KIND_ATTACK: _attack_beat,
    KIND_DAMAGE: _damage_beat,
    KIND_SAVE: _save_beat,
    KIND_HEAL: _heal_beat,
    KIND_CAST: _cast_beat,
    KIND_EFFECT: _effect_beat,
    KIND_SKILL: _skill_beat,
}


def _names(names: Set[str]) -> str:
    """Sorted, readable list of combatants."""
    return ", ".join(sorted(display_name(n) for n in names)) or "none"


def _fight_outcome(party: Set[str], foes: Set[str], statuses: Dict[str, str]) -> List[str]:
    """The closing lines: who fell, who is still up, how the party ended."""
    fallen_foes = {n for n in foes if statuses.get(n) in FALLEN}
    standing_foes = foes - fallen_foes
    downed = {n for n in party if statuses.get(n) in FALLEN}
    hurt = {n for n in party if statuses.get(n) == "Heavy"}
    lines = [f"OUTCOME: fallen opponents: {_names(fallen_foes)}."]
    if standing_foes:
        lines.append(f"Opponents not seen to fall: {_names(standing_foes)}.")
    lines.append(f"Party side down at the end: {_names(downed)}." if downed
                 else "Nobody on the party side is down at the end.")
    if hurt:
        lines.append(f"Badly hurt at the end: {_names(hurt)}.")
    return lines


def fight_beats(segment: Segment, known: FrozenSet[str] = frozenset()) -> List[str]:
    """The beat lines for one fight.

    Args:
        segment: A ``FIGHT`` segment.
        known: Player character names, see :func:`find_sides`.

    Returns:
        A heading, the sides, who acted first, one block per round, and the
        outcome.
    """
    events = segment.events
    party, foes = find_sides(events, known)
    present = {e.actor for e in events if e.kind == KIND_INIT} - party - foes
    lines = [f"FIGHT {segment.number}",
             f"Party side: {_names(party)}",
             f"Opponents: {_names(foes)}"]
    if present:
        lines.append(f"Also present: {_names(present)}")
    first = next((e.actor for e in events if e.kind == KIND_TURN), "")
    if first:
        lines.append(f"{display_name(first)} acts first.")
    state = _fight_state(events)
    current_round = -1
    for e in events:
        beat = _FIGHT_BEATS[e.kind](e, state) if e.kind in _FIGHT_BEATS else None
        if beat is None:
            continue
        if e.combat_round != current_round:
            current_round = e.combat_round
            lines.append(f"Round {current_round}:" if current_round else "Before the first round:")
        lines.append(f"- {beat}")
    lines.extend(_fight_outcome(party, foes, state.statuses))
    return lines


def _table_summary(rolls: List[ChatEvent]) -> str:
    """One line for every roll on one table.

    A result that came up on most rolls ("All Is Well") is told as the
    default instead of listed roll by roll.
    """
    by_result: Dict[str, List[str]] = {}
    for e in rolls:
        by_result.setdefault(e.result or "no result logged", []).append(e.actor)
    common = max(by_result, key=lambda r: len(by_result[r]))
    quiet = common if len(by_result[common]) * 2 >= len(rolls) and len(by_result) > 1 else ""
    parts = [f"{result} ({', '.join(actors)})"
             for result, actors in by_result.items() if result != quiet]
    tail = f"; otherwise {quiet}" if quiet else ""
    return f"{rolls[0].name}: {'; '.join(parts)}{tail}"


def scene_beats(segment: Segment, include_whispers: bool = False) -> List[str]:
    """The beat lines for one scene between fights.

    Each table is summarised once, where it was first rolled; skill checks
    are gathered into one line; items, chat and rests follow in order. DM
    whispers to a player are private and dropped unless asked for.

    Args:
        segment: A ``SCENE`` segment.
        include_whispers: Keep whispers (only for a DM's own notes).

    Returns:
        A heading and the beats, or an empty list when nothing in the scene
        is worth telling.
    """
    events = segment.events
    tables: Dict[str, List[ChatEvent]] = {}
    for e in events:
        if e.kind == KIND_TABLE:
            tables.setdefault(e.name, []).append(e)
    skills = [f"{e.actor} ({e.name})" for e in events if e.kind == KIND_SKILL]
    beats: List[str] = []
    told: Set[str] = set()
    for e in events:
        beat = _scene_beat(e, include_whispers)
        if e.kind == KIND_TABLE and e.name not in told:
            told.add(e.name)
            beat = _table_summary(tables[e.name])
        elif e.kind == KIND_SKILL and "skills" not in told:
            told.add("skills")
            beat = f"Skill checks: {', '.join(skills)}"
        if beat:
            beats.append(f"- {beat}")
    return [f"SCENE {segment.number}", *beats] if beats else []


def _scene_beat(e: ChatEvent, include_whispers: bool) -> str:
    """One scene event as a beat, or empty when it is not told on its own."""
    if e.kind == KIND_ITEM:
        return f"Item found or shared: {e.name}"
    if e.kind == KIND_REST:
        return f"The party takes a {e.name.lower()}."
    if e.kind == KIND_CHAT:
        return f'{e.actor} says: "{e.text[:_CHAT_CHARS]}"'
    if e.kind == KIND_WHISPER and include_whispers:
        return f"(whisper to {e.actor}) {e.text[:_CHAT_CHARS]}"
    return ""


def build_beat_sheet(
    date: str,
    events: List[ChatEvent],
    fight: Optional[int] = None,
    include_whispers: bool = False,
    party: Sequence[str] = (),
) -> str:
    """The beat sheet for one session, or one fight of it.

    Args:
        date: The session date, for the heading.
        events: The session's events, from ``parse_session``.
        fight: Only this fight (1-based), or None for the whole session.
        include_whispers: Keep DM whispers (private; off for stories).
        party: The campaign's player characters, by name. Needed when the GM
            rolled everyone's initiative; FGU's character setup lines in the
            log are used as well.

    Returns:
        The beat sheet as plain text.

    Raises:
        ValueError: When the session has no fight with that number.
    """
    segments = segment_session(events)
    if fight is not None:
        segments = [s for s in segments if s.kind == FIGHT and s.number == fight]
        if not segments:
            raise ValueError(f"Session {date} has no fight {fight}.")
    known = frozenset(party) | {e.actor for e in events if e.kind == KIND_SETUP}
    blocks = [f"SESSION {date}"]
    for segment in segments:
        lines = (fight_beats(segment, known) if segment.kind == FIGHT
                 else scene_beats(segment, include_whispers))
        if lines:
            blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


def session_overview(events: List[ChatEvent]) -> Dict[str, int]:
    """Counts for listing a session: fights, scenes and events.

    Args:
        events: The session's events.

    Returns:
        ``fights``, ``scenes`` and ``events``.
    """
    segments = segment_session(events)
    return {
        "fights": sum(1 for s in segments if s.kind == FIGHT),
        "scenes": sum(1 for s in segments if s.kind != FIGHT),
        "events": len(events),
    }
