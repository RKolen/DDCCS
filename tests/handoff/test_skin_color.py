"""Skin colour is named from the portrait, and the same picture stays the same."""

from PIL import Image

from tests.test_helpers import import_module, setup_test_environment

setup_test_environment()

skin_color = import_module("src.handoff.skin_color")


def _portrait(colour: tuple[int, int, int]) -> Image.Image:
    """A portrait of one flat colour, with a pale caption bar along the bottom."""
    image = Image.new("RGB", (200, 300), colour)
    caption = Image.new("RGB", (200, 36), (255, 255, 255))
    image.paste(caption, (0, 264))
    return image


def test_skin_phrase_names_grey_blue() -> None:
    """A blue-grey face is named grey-blue, and a caption bar does not change it."""
    print("\n[TEST] skin_phrase - grey-blue face")
    phrase = skin_color.skin_phrase(_portrait((100, 110, 150)))
    assert phrase == "grey-blue"
    assert skin_color.skin_phrase(_portrait((100, 110, 150))) == phrase
    print("  [OK] Grey-blue, and the same picture names it again")


def test_skin_phrase_names_fair() -> None:
    """A light complexion is named fair."""
    print("\n[TEST] skin_phrase - fair face")
    assert skin_color.skin_phrase(_portrait((220, 190, 175))) == "fair"
    print("  [OK] Fair")


def test_skin_phrase_ignores_a_glow() -> None:
    """A neon green glow is not a skin colour."""
    print("\n[TEST] skin_phrase - glow is empty")
    assert skin_color.skin_phrase(_portrait((40, 255, 40))) == ""
    assert skin_color.skin_phrase(_portrait((69, 66, 59))) == ""
    print("  [OK] No colour invented for a glow or a muddy crop")


def test_head_crop_drops_a_creature_beside_the_face() -> None:
    """A creature beside the person is not part of the head file."""
    print("\n[TEST] head_crop - creature left out")
    image = Image.new("RGB", (400, 520), (8, 8, 12))
    image.paste(Image.new("RGB", (150, 160), (100, 112, 150)), (125, 30))
    image.paste(Image.new("RGB", (24, 24), (255, 0, 0)), (360, 470))
    cropped = skin_color.head_crop(image)
    assert cropped.width < image.width or cropped.height < image.height
    reds = 0
    for y_pos in range(cropped.height):
        for x_pos in range(cropped.width):
            if cropped.getpixel((x_pos, y_pos)) == (255, 0, 0):
                reds += 1
    assert reds == 0
    middle = cropped.getpixel((cropped.width // 2, cropped.height // 2))
    assert isinstance(middle, tuple)
    assert middle[2] > middle[0]
    print("  [OK] Head kept, creature left out")


def test_hair_phrase_names_red_and_black() -> None:
    """Red hair and black hair are named from the picture."""
    print("\n[TEST] hair_phrase - red and black")
    red_hair = Image.new("RGB", (400, 520), (120, 50, 30))
    red_hair.paste(Image.new("RGB", (120, 120), (100, 112, 150)), (140, 80))
    black_hair = Image.new("RGB", (400, 520), (12, 10, 10))
    black_hair.paste(Image.new("RGB", (120, 120), (220, 190, 175)), (140, 80))
    assert skin_color.hair_phrase(red_hair) == "red"
    assert skin_color.hair_phrase(black_hair) == "black"
    print("  [OK] Red hair and black hair")


def test_hair_phrase_ignores_green_scales() -> None:
    """A green head with no dark hair and no red hair is left unnamed."""
    print("\n[TEST] hair_phrase - green scales")
    scales = Image.new("RGB", (400, 520), (40, 110, 50))
    assert skin_color.hair_phrase(scales) == ""
    print("  [OK] No hair colour invented")


def test_head_crop_keeps_a_picture_with_no_face() -> None:
    """A picture with nothing to crop is returned as it is."""
    print("\n[TEST] head_crop - no face")
    image = Image.new("RGB", (80, 80), (0, 0, 0))
    cropped = skin_color.head_crop(image)
    assert cropped.size == image.size
    print("  [OK] Unchanged")
