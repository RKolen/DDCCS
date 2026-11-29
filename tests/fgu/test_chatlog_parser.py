"""Unit tests for src.fgu: FGU chat log parsing and the beat sheet.

The log below is synthetic, in the format FGU writes (HTML fragments, one
message per <br />, encoded entities), with Example Campaign names only.
"""

from tests.test_helpers import import_module, setup_test_environment

setup_test_environment()

parser = import_module("src.fgu.chatlog_parser")
sheet = import_module("src.fgu.beat_sheet")
cli = import_module("src.fgu.__main__")

_LINES = [
    '<a name="2026-01-10" /><b>Session started at 2026-01-10 / 18:00</b>',
    "Fantasy Grounds - v5.1.15 (2026-10-28)",
    "Core RPG ruleset (2026-10-06)&#10;Copyright 2026 Smiteworks USA, LLC",
    '<a name="2026-01-12" /><b>Session started at 2026-01-12 / 19:00</b>',
    "&#39;player1&#39; connected",
    "Aragorn: [TABLE] Road Events =  [d100 = 14]",
    "All Is Quiet",
    "Frodo Baggins: [TABLE] Road Events =  [d100 = 88]",
    "Lost Coin Purse",
    "Gandalf the Grey : [TABLE] Road Events =  [d100 = 30]",
    "All Is Quiet",
    "Frodo Baggins:  [d100 = 28]",
    "player1: brb, getting a drink",
    "GM: ok",
    "Gandalf the Grey: Gained Inspiration",
    "Aragorn: We make camp here.",
    "-&#62; Frodo Baggins: You feel the Ring grow heavy.",
    "Item: Lembas Bread",
    "Aragorn: [INIT] [d20+3 = 18]",
    "[INIT] Orc 1 (+1) [ = 9]",
    "[INIT] Wolf (Gandalf) (+2) [ = 7]",
    "[INIT] Barliman Butterbur [ = 4]",
    "Gandalf the Grey : [INIT] [d20+1 = 12]",
    "Frodo Baggins: [INIT] [d20+4 = 15]",
    "[ROUND 1]",
    "[TURN] Aragorn",
    "Aragorn: [ATTACK (M)] Longsword [d20+6 = 20]",
    "[Attack (M)] Longsword [20][Aragorn]-&#62; [Orc 1][HIT]",
    "Aragorn: [DAMAGE (M)] Longsword[TYPE: slashing (1d8+4=9)] [d8+4 = 9]",
    "[Damage (M)] Longsword [9][Aragorn]-&#62; [Orc 1][STATUS: Heavy]",
    "[TURN] Frodo Baggins    Prone",
    "Frodo Baggins: [SKILL] Stealth[PROF] [d20+6 = 19]",
    "Gandalf the Grey : [CAST] Fire Bolt[at Unidentified]",
    "Gandalf the Grey : [ATTACK (R)] Fire Bolt[MOD:INT] [d20+7 = 5]",
    "[Attack (R)] Fire Bolt [5][Gandalf the Grey ]-&#62; [Unidentified][MISS]",
    "Unidentified: [ATTACK (M)] Club [d20+4 = 25]",
    "[Attack (M)] Club [25][Unidentified]-&#62; [Frodo Baggins][CRITICAL HIT]",
    "[Damage (M)] Club [12][Unidentified]-&#62; [Frodo Baggins][STATUS: Dying]",
    "Effect [&#39;Prone&#39;]-&#62; [to Frodo Baggins][by Unidentified]",
    "Effect [&#39;Prone&#39;] -&#62; [ALREADY EXISTS] [on Frodo Baggins]",
    "[Save] [9] [vs DC 13][Orc 1]-&#62; [Gandalf the Grey ][FAILURE]",
    "[Damage] Fire Aura [5][Orc 1]-&#62; [Orc 1]",
    "[ROUND 2]",
    "[TURN] Wolf (Gandalf)",
    "[Attack (M)] Bite [17][Wolf (Gandalf)]-&#62; [Unidentified][HIT]",
    "[Damage] Bite [8][Wolf (Gandalf)]-&#62; [Unidentified][DAMAGE EXCEEDS HIT POINTS BY 2][STATUS: Dying]",
    "[Heal] [10] [Aragorn]-&#62; [to Frodo Baggins]",
    "Item: Orc Cleaver",
    "Frodo Baggins: [SKILL] Investigation [d20+2 = 15]",
    "Item: Map Fragment",
    "Aragorn: This map shows the old road.",
    "Party taking Long Rest.",
]
_LOG = "<br />\n".join(_LINES) + "<br />\n"


def _session():
    """Return the events of the session with play in it."""
    sessions = parser.parse_chatlog(_LOG)
    return sessions["2026-01-12"]


def test_sessions_split_by_date_and_banners_dropped() -> None:
    """A date with only banners has no events; the played date has them."""
    print("\n[TEST] sessions split by date")
    sessions = parser.parse_chatlog(_LOG)
    assert sorted(sessions) == ["2026-01-10", "2026-01-12"]
    assert not sessions["2026-01-10"], "banner-only session must be empty"
    print("  [OK] Two dates, banners and connections dropped")


def test_tables_get_their_result_line() -> None:
    """A table roll takes the plain line after it as its result."""
    print("\n[TEST] table results")
    tables = [e for e in _session() if e.kind == parser.KIND_TABLE]
    assert [(e.actor, e.result) for e in tables] == [
        ("Aragorn", "All Is Quiet"),
        ("Frodo Baggins", "Lost Coin Purse"),
        ("Gandalf the Grey", "All Is Quiet"),
    ]
    print("  [OK] Results attached, trailing actor space trimmed")


def test_chat_is_split_into_speech_and_table_talk() -> None:
    """Account-name and GM chat are table talk; character chat is speech."""
    print("\n[TEST] chat vs table talk")
    events = _session()
    ooc = [e.actor for e in events if e.kind == parser.KIND_OOC]
    chat = [e.text for e in events if e.kind == parser.KIND_CHAT]
    assert ooc == ["player1", "GM"]
    assert chat == ["We make camp here.", "This map shows the old road."]
    assert not any("Inspiration" in e.text for e in events)
    print("  [OK] Speech kept, table talk and inspiration lines set aside")


def test_resolution_lines_carry_both_sides() -> None:
    """Attacks, damage, saves and heals read actor, target and outcome."""
    print("\n[TEST] resolution lines")
    events = _session()
    crit = next(e for e in events if e.kind == parser.KIND_ATTACK and e.name == "Club")
    assert (crit.actor, crit.target, crit.result) == ("Unidentified", "Frodo Baggins", "CRITICAL HIT")
    fall = next(e for e in events if e.kind == parser.KIND_DAMAGE and e.name == "Bite")
    assert fall.status == "Dying" and any(f.startswith("DAMAGE EXCEEDS") for f in fall.flags)
    save = next(e for e in events if e.kind == parser.KIND_SAVE)
    assert (save.actor, save.target, save.result) == ("Orc 1", "Gandalf the Grey", "FAILURE")
    heal = next(e for e in events if e.kind == parser.KIND_HEAL)
    assert (heal.actor, heal.target) == ("Aragorn", "Frodo Baggins")
    assert crit.combat_round == 1 and fall.combat_round == 2
    print("  [OK] Sides, outcomes, statuses and rounds")


def test_initiative_sides_and_repeated_effects() -> None:
    """Player and NPC initiative are told apart; repeat effects are skipped."""
    print("\n[TEST] initiative and effects")
    events = _session()
    sides = {e.actor: e.result for e in events if e.kind == parser.KIND_INIT}
    assert sides["Aragorn"] == parser.SIDE_PC and sides["Orc 1"] == parser.SIDE_NPC
    prone = [e for e in events if e.kind == parser.KIND_EFFECT]
    assert len(prone) == 1 and prone[0].target == "Frodo Baggins"
    print("  [OK] Sides read, ALREADY EXISTS dropped")


def test_segments_scene_fight_scene() -> None:
    """Calm before the fight is a scene; items and a rest after it end it."""
    print("\n[TEST] segmentation")
    segments = parser.segment_session(_session())
    assert [(s.kind, s.number) for s in segments] == [
        (parser.SCENE, 1), (parser.FIGHT, 1), (parser.SCENE, 2),
    ]
    fight_kinds = {e.kind for e in segments[1].events}
    assert parser.KIND_ITEM not in fight_kinds, "post-fight items belong to the next scene"
    assert parser.KIND_SKILL in fight_kinds, "the mid-fight stealth roll stays in the fight"
    print("  [OK] Scene, fight, scene")


def test_beat_sheet_tells_outcomes_without_numbers() -> None:
    """The fight beats name who did what to whom, with no dice or totals."""
    print("\n[TEST] fight beats")
    text = sheet.build_beat_sheet("2026-01-12", _session())
    assert "Aragorn acts first." in text
    assert "Aragorn hits Orc 1 with Longsword" in text
    assert "unidentified creature lands a critical hit on Frodo Baggins with Club" in text
    assert "Frodo Baggins falls to unidentified creature's Club" in text
    assert "unidentified creature falls to Wolf (Gandalf)'s Bite" in text
    assert "Aragorn brings Frodo Baggins back up" in text
    assert "Gandalf the Grey casts Fire Bolt" not in text, "the attack tells the cast"
    assert "Orc 1 is badly hurt" in text
    assert "Fire Aura" not in text, "self-damage is an FGU targeting slip"
    for digit_text in ("20", "d20", "DC"):
        assert digit_text not in text.replace("2026-01-12", ""), digit_text
    print("  [OK] Outcomes told, numbers left out")


def test_beat_sheet_sides_and_outcome() -> None:
    """Companions join the party, attackers of the party are opponents."""
    print("\n[TEST] sides and outcome")
    text = sheet.build_beat_sheet("2026-01-12", _session())
    assert "Party side: Aragorn, Frodo Baggins, Gandalf the Grey, Wolf (Gandalf)" in text
    assert "Opponents: Orc 1, unidentified creature" in text
    assert "Also present: Barliman Butterbur" in text
    assert "Opponents not seen to fall: Orc 1." in text
    assert "Nobody on the party side is down at the end." in text, "Frodo was brought back up"
    print("  [OK] Sides and outcome")


def test_scene_beats_and_privacy() -> None:
    """Scenes summarise tables and drop whispers and table talk by default."""
    print("\n[TEST] scene beats")
    text = sheet.build_beat_sheet("2026-01-12", _session())
    assert "Road Events: Lost Coin Purse (Frodo Baggins); otherwise All Is Quiet" in text
    assert "Item found or shared: Map Fragment" in text
    assert 'Aragorn says: "We make camp here."' in text
    assert "The party takes a long rest." in text
    assert "Ring grow heavy" not in text and "brb" not in text
    private = sheet.build_beat_sheet("2026-01-12", _session(), include_whispers=True)
    assert "(whisper to Frodo Baggins) You feel the Ring grow heavy." in private
    print("  [OK] Tables, items, speech; whispers only on request")


def test_single_fight_and_missing_fight() -> None:
    """--fight limits the sheet; an unknown fight number is an error."""
    print("\n[TEST] single fight")
    text = sheet.build_beat_sheet("2026-01-12", _session(), fight=1)
    assert "FIGHT 1" in text and "SCENE" not in text
    try:
        sheet.build_beat_sheet("2026-01-12", _session(), fight=2)
    except ValueError as exc:
        assert "no fight 2" in str(exc)
        print("  [OK] One fight, and a clear error for a missing one")
        return
    raise AssertionError("A missing fight must raise ValueError")


_GM_ROLLED = "<br />\n".join([
    '<a name="2026-02-01" /><b>Session started at 2026-02-01 / 18:00</b>',
    "Trait &#39;Brave&#39; added to &#39;Frodo&#39;.",
    "Proficiency &#39;Weapon: Simple&#39; added to &#39;Frodo&#39;.",
    "Maximum hit points for first Rogue level added to &#39;Frodo&#39;. (8)",
    "[INIT] Frodo Baggins (+3) [ = 12]",
    "[INIT] Aragorn (+5) [ = 15]",
    "[INIT] Orc 1 [ = 9]",
    "[ROUND 1]",
    "[TURN] Aragorn",
    "[Attack (M)] Longsword [19][Aragorn]-&#62; [Orc 1][HIT]",
    "[Damage (M)] Longsword [12][Aragorn]-&#62; [Orc 1][STATUS: Dying]",
]) + "<br />\n"


def test_gm_rolled_initiative_uses_setup_lines_and_party() -> None:
    """With every initiative rolled by the GM, setup lines and --party find the party."""
    print("\n[TEST] GM-rolled initiative")
    events = parser.parse_chatlog(_GM_ROLLED)["2026-02-01"]
    assert [e.actor for e in events if e.kind == parser.KIND_SETUP] == ["Frodo"] * 3
    text = sheet.build_beat_sheet("2026-02-01", events)
    assert "added to" not in text, "setup lines are never told"
    assert "Party side: Frodo Baggins\n" in text, "first-name match from the setup lines"
    assert "Opponents: Aragorn, Orc 1" not in text
    with_party = sheet.build_beat_sheet("2026-02-01", events, party=["Aragorn"])
    assert "Party side: Aragorn, Frodo Baggins" in with_party
    assert "Opponents: Orc 1" in with_party
    assert "fallen opponents: Orc 1." in with_party
    print("  [OK] Party from setup lines and from an explicit list")


def test_cli_missing_log_exits_with_error() -> None:
    """The command fails cleanly when there is no chat log."""
    print("\n[TEST] cli missing log")
    assert cli.main(["sessions", "no/such/chatlog.html"]) == 1
    print("  [OK] Exit code 1")


def run_all_tests() -> None:
    """Run every FGU chat log test."""
    test_sessions_split_by_date_and_banners_dropped()
    test_tables_get_their_result_line()
    test_chat_is_split_into_speech_and_table_talk()
    test_resolution_lines_carry_both_sides()
    test_initiative_sides_and_repeated_effects()
    test_segments_scene_fight_scene()
    test_beat_sheet_tells_outcomes_without_numbers()
    test_beat_sheet_sides_and_outcome()
    test_scene_beats_and_privacy()
    test_single_fight_and_missing_fight()
    test_gm_rolled_initiative_uses_setup_lines_and_party()
    test_cli_missing_log_exits_with_error()
    print("\n[PASS] All FGU chat log tests passed.")


if __name__ == "__main__":
    run_all_tests()
