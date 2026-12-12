"""Name the skin colour in a portrait, from the picture itself.

The same portrait always yields the same word. The brief states that word
so a scene does not replace it with a human complexion.
"""

import json
import os
import sys
from io import BytesIO
from typing import Dict, List, Optional, Tuple

import requests
from PIL import Image

from src.handoff.runtime import prepare_environment

# A face sits in the upper middle. The bottom of a file may be a caption bar.
_FACE_LEFT = 0.38
_FACE_RIGHT = 0.62
_FACE_TOP = 0.18
_FACE_BOTTOM = 0.48
_CAPTION_SHARE = 0.12
_MIN_SAMPLES = 20
# Hair and a hood fill most of the crop. The median is the face, so a
# modest share of the pixels is enough to keep that name.
_AGREE = 30
# The head sits in the upper part of a portrait. The box around it is
# wide enough for horns and ears, and short enough to leave out a
# creature standing beside the shoulders.
_HEAD_LIMIT = 0.62
_HEAD_WIN_X = 0.20
_HEAD_WIN_Y = 0.18
_HEAD_HALF = 0.28
_HEAD_ABOVE = 0.30
_HEAD_BELOW = 0.11
_HEAD_MIN = 40
_WARM_SKIN = frozenset({"fair", "tan", "red", "green"})
# Hair is the coloured pixels in the head that are not skin. Red hair
# clears a few percent. A head that is mostly dark, and not red, is black.
_RED_HAIR = 4
_DARK_HAIR = 60
_NOT_HAIR = frozenset({"fair", "tan", "grey-blue", "blue", "green"})


def _face_box(width: int, height: int) -> Tuple[int, int, int, int]:
    """Return the face crop, above any caption bar.

    Args:
        width: Portrait width in pixels.
        height: Portrait height in pixels.

    Returns:
        Left, top, right, and bottom.
    """
    usable = max(1, int(height * (1 - _CAPTION_SHARE)))
    left = int(width * _FACE_LEFT)
    right = max(left + 1, int(width * _FACE_RIGHT))
    top = int(usable * _FACE_TOP)
    bottom = max(top + 1, int(usable * _FACE_BOTTOM))
    return left, top, right, bottom


def _colour_at(
    frame: Image.Image, x_pos: int, y_pos: int
) -> Optional[Tuple[int, int, int]]:
    """Return one pixel as red, green, and blue, or None when it is not."""
    pixel = frame.getpixel((x_pos, y_pos))
    if not isinstance(pixel, tuple) or len(pixel) < 3:
        return None
    return int(pixel[0]), int(pixel[1]), int(pixel[2])


def _sampleable(pixel: Tuple[int, int, int]) -> bool:
    """Return whether a pixel is light enough to be skin rather than hair."""
    peak = max(pixel)
    if peak < 50 or peak > 245:
        return False
    red, green, blue = pixel
    saturation = (peak - min(pixel)) / peak
    return not _is_glow(red, green, blue, saturation)


def _face_samples(image: Image.Image) -> List[Tuple[int, int, int]]:
    """Return skin-candidate pixels from the upper middle of a portrait."""
    frame = image.convert("RGB")
    width, height = frame.size
    left, top, right, bottom = _face_box(width, height)
    samples: List[Tuple[int, int, int]] = []
    for y_pos in range(top, bottom, 2):
        for x_pos in range(left, right, 2):
            colour = _colour_at(frame, x_pos, y_pos)
            if colour is not None and _sampleable(colour):
                samples.append(colour)
    return samples


def _median_colour(pixels: List[Tuple[int, int, int]]) -> Tuple[int, int, int]:
    """Return the median red, green, and blue of a sample."""
    mid = len(pixels) // 2
    reds = sorted(pixel[0] for pixel in pixels)
    greens = sorted(pixel[1] for pixel in pixels)
    blues = sorted(pixel[2] for pixel in pixels)
    return reds[mid], greens[mid], blues[mid]


def skin_phrase(image: Image.Image) -> str:
    """Name the skin colour in the face of a portrait.

    Args:
        image: The portrait, caption bar included or not.

    Returns:
        A short colour name, or empty when the face cannot be read.
    """
    pixels = _face_samples(image)
    if len(pixels) < _MIN_SAMPLES:
        return ""
    phrase = _bucket(_median_colour(pixels))
    if phrase == "":
        return ""
    agreeing = sum(1 for pixel in pixels if _bucket(pixel) == phrase)
    if agreeing * 100 < len(pixels) * _AGREE:
        return ""
    return phrase


def _is_auburn(pixel: Tuple[int, int, int]) -> bool:
    """Return whether a pixel is red hair rather than skin or a backdrop."""
    red, green, blue = pixel
    if _bucket(pixel) in _NOT_HAIR:
        return False
    warm = red >= green >= blue and red >= blue + 20
    return 60 <= red <= 220 and warm


def _hair_shares(image: Image.Image) -> Tuple[int, int, int]:
    """Count sampled pixels, red-hair pixels, and near-black pixels.

    Returns:
        The sample count, the auburn count, and the dark count.
    """
    crop = head_crop(image)
    total = 0
    auburn = 0
    dark = 0
    for y_pos in range(0, crop.height, 2):
        for x_pos in range(0, crop.width, 2):
            colour = _colour_at(crop, x_pos, y_pos)
            if colour is None:
                continue
            total += 1
            if _is_auburn(colour):
                auburn += 1
            if max(colour) < 45:
                dark += 1
    return total, auburn, dark


def hair_phrase(image: Image.Image) -> str:
    """Name the hair colour in a portrait.

    Args:
        image: The portrait, caption bar included or not.

    Returns:
        ``red``, ``black``, or empty when the hair cannot be read.
    """
    total, auburn, dark = _hair_shares(image)
    if total < _MIN_SAMPLES:
        return ""
    if auburn * 100 >= total * _RED_HAIR:
        return "red"
    if dark * 100 >= total * _DARK_HAIR:
        return "black"
    return ""


def _is_glow(red: int, green: int, blue: int, saturation: float) -> bool:
    """Return whether a pixel is a saturated green glow rather than skin."""
    return min(red, blue) + 35 < green and saturation > 0.35


def _is_grey_blue(red: int, green: int, blue: int, peak: int) -> bool:
    """Return whether blue leads red and green by a small margin."""
    leads = min(red, green) <= blue
    close = blue - red < 70
    return leads and close and red > 40 and peak >= 70


def _warm_name(red: int, green: int, blue: int, peak: int) -> str:
    """Name a pixel whose strongest channel is red.

    A dark painting of a fair face is still fair. Only a pixel that is
    much redder than it is green is called red, and a muddy dark pixel
    is left unnamed.
    """
    name = ""
    if peak >= 75 and red - green < 45 and green - blue < 18:
        name = "fair"
    elif peak >= 75 and red - green < 45 and green - blue < 45:
        name = "tan"
    elif peak >= 75 and red > green + 45:
        saturation = (peak - min(red, green, blue)) / peak
        if saturation > 0.45:
            name = "red"
    return name


def _bucket(pixel: Tuple[int, int, int]) -> str:
    """Map one pixel onto a skin-colour name, or empty when it is not skin.

    Args:
        pixel: Red, green, and blue, each 0 to 255.

    Returns:
        The colour name, or empty for hair, a glow, or an unreadable pixel.
    """
    red, green, blue = pixel
    peak = max(red, green, blue)
    name = ""
    if peak >= 50 and not _is_glow(red, green, blue, (peak - min(pixel)) / peak):
        if _is_grey_blue(red, green, blue, peak):
            name = "grey-blue"
        elif blue >= max(red + 25, green) and peak >= 70:
            name = "blue"
        elif green >= max(blue, red + 12) and peak >= 60:
            name = "green"
        elif red >= max(green, blue):
            name = _warm_name(red, green, blue, peak)
    return name


def _head_pixel(pixel: Tuple[int, int, int], allow_grey_blue: bool) -> bool:
    """Return whether a pixel can belong to a head rather than a backdrop.

    Grey-blue counts only on the second pass. A flat blue glow and a
    very saturated green are magic, not a face.
    """
    peak = max(pixel)
    if peak > 210 or peak < 50:
        return False
    name = _bucket(pixel)
    if name == "green":
        saturation = (peak - min(pixel)) / peak
        return saturation <= 0.62
    if name == "grey-blue":
        return allow_grey_blue
    return name in _WARM_SKIN


def _head_points(frame: Image.Image, allow_grey_blue: bool) -> List[Tuple[int, int]]:
    """Return pixels in the upper part of a portrait that can be a head."""
    width, height = frame.size
    limit = int(height * _HEAD_LIMIT)
    points: List[Tuple[int, int]] = []
    for y_pos in range(0, limit, 4):
        for x_pos in range(0, width, 4):
            colour = _colour_at(frame, x_pos, y_pos)
            if colour is not None and _head_pixel(colour, allow_grey_blue):
                points.append((x_pos, y_pos))
    return points


def _window_rank(item: Tuple[int, int, int, int, int]) -> Tuple[int, int]:
    """Sort key: a higher patch wins, and a denser one wins a tie."""
    return item[1], -item[0]


def _count_window(
    points: List[Tuple[int, int]], left: int, top: int, win_w: int, win_h: int
) -> int:
    """Return how many head pixels fall inside one window."""
    count = 0
    right = left + win_w
    bottom = top + win_h
    for x_pos, y_pos in points:
        if left <= x_pos < right and top <= y_pos < bottom:
            count += 1
    return count


def _window_scores(
    frame: Image.Image, points: List[Tuple[int, int]]
) -> List[Tuple[int, int, int, int, int]]:
    """Score sliding windows over the head pixels.

    Each row is count, top, left, window width, and window height.
    """
    width, height = frame.size
    win_w = max(8, int(width * _HEAD_WIN_X))
    win_h = max(8, int(height * _HEAD_WIN_Y))
    step_x = max(1, win_w // 4)
    step_y = max(1, win_h // 4)
    limit = int(height * _HEAD_LIMIT)
    found: List[Tuple[int, int, int, int, int]] = []
    for top in range(0, max(1, limit - win_h), step_y):
        for left in range(0, max(1, width - win_w), step_x):
            count = _count_window(points, left, top, win_w, win_h)
            if count:
                found.append((count, top, left, win_w, win_h))
    return found


def _centre_of(
    points: List[Tuple[int, int]], left: int, top: int, win_w: int, win_h: int
) -> Optional[Tuple[int, int]]:
    """Return the median point inside one window."""
    inside = [
        point for point in points
        if left <= point[0] < left + win_w and top <= point[1] < top + win_h
    ]
    if not inside:
        return None
    xs_sorted = sorted(point[0] for point in inside)
    ys_sorted = sorted(point[1] for point in inside)
    mid = len(inside) // 2
    return xs_sorted[mid], ys_sorted[mid]


def _densest_window(
    frame: Image.Image, points: List[Tuple[int, int]]
) -> Optional[Tuple[int, int]]:
    """Return the centre of the highest dense patch of head pixels.

    When several patches are close, the higher one wins, so a hand or a
    chest does not beat the face.
    """
    found = _window_scores(frame, points)
    if not found:
        return None
    best_count = max(item[0] for item in found)
    if best_count < _HEAD_MIN:
        return None
    near = [item for item in found if item[0] >= best_count * 0.7]
    near.sort(key=_window_rank)
    _count, top, left, win_w, win_h = near[0]
    return _centre_of(points, left, top, win_w, win_h)


def _box_around(width: int, height: int, centre: Tuple[int, int]) -> Tuple[int, int, int, int]:
    """Return a head box around a face centre, with room above for horns."""
    centre_x, centre_y = centre
    half = int(width * _HEAD_HALF)
    left = max(0, centre_x - half)
    right = min(width, centre_x + half)
    top = max(0, centre_y - int(height * _HEAD_ABOVE))
    bottom = min(height, centre_y + int(height * _HEAD_BELOW))
    return left, top, right, bottom


def head_crop(image: Image.Image) -> Image.Image:
    """Crop a portrait to the person's head.

    A familiar, an owl, or another creature beside the person is left
    out. When no head can be found, the picture is returned unchanged.

    Args:
        image: The portrait as it was downloaded.

    Returns:
        The head, or the original picture when it cannot be located.
    """
    frame = image.convert("RGB")
    centre = _densest_window(frame, _head_points(frame, False))
    if centre is None:
        centre = _densest_window(frame, _head_points(frame, True))
    if centre is None:
        return frame
    width, height = frame.size
    return frame.crop(_box_around(width, height, centre))


def _colours_for_url(url: str) -> Dict[str, str]:
    """Download one portrait and name its skin and hair.

    Args:
        url: An http(s) portrait URL.

    Returns:
        ``skin`` and ``hair``. Either value is empty when it cannot be read.
    """
    empty = {"skin": "", "hair": ""}
    if not url.startswith(("http://", "https://")):
        return empty
    bundle = os.environ.get("MKCERT_CA", "").strip()
    try:
        response = requests.get(url, timeout=30, verify=bundle or True)
        response.raise_for_status()
    except requests.RequestException:
        return empty
    try:
        with Image.open(BytesIO(response.content)) as image:
            return {"skin": skin_phrase(image), "hair": hair_phrase(image)}
    except OSError:
        return empty


def main() -> None:
    """Print ``{url: {skin, hair}}`` for each portrait URL on the command line."""
    prepare_environment()
    phrases = {url: _colours_for_url(url) for url in sys.argv[1:]}
    print(json.dumps(phrases))


if __name__ == "__main__":
    main()
