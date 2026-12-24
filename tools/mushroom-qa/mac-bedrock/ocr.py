"""Read Bedrock window text without loading the macOS Vision model."""

import json
import os
from pathlib import Path
import re
import sys


# Pixel signatures sampled at the QA profile's pinned resolution and GUI scale.
# In particular, the diagonal in Bedrock's zero is often read as an eight.
DIGITS = {
    "01110 10001 10011 10101 11001 10001 01110 00000": "0",
    "00100 01100 00100 00100 00100 00100 11111 00000": "1",
    "01110 10001 00001 00110 01000 10001 11111 00000": "2",
    "11111 10000 11110 00001 00001 10001 01110 00000": "5",
    "00110 01000 10000 11110 10001 10001 01110 00000": "6",
    "11111 10001 00001 00010 00100 00100 00100 00000": "7",
    "01110 10001 10001 01110 10001 10001 01110 00000": "8",
}


def fixture_coordinates(grey):
    """Read the pinned fixture's one/three/one-digit HUD when every cell matches."""
    rows = (302, 307, 312, 317, 321, 326, 330, 335)
    width, height = grey.size
    # At the pinned capture width, the HUD anchors verify its placement.
    if width != 2400 or height <= rows[-1]:
        return None

    pixels = grey.load()

    def glyph(x, width=5):
        columns = [round(x + 4.8 * step) for step in range(width)]
        return " ".join(
            "".join("1" if pixels[column, row] >= 160 else "0" for column in columns)
            for row in rows
        )

    if (glyph(17) != "11110 10001 11110 10000 10000 10000 10000 00000"
            or glyph(199, 1) != "0 0 1 0 0 0 1 0"
            or any(glyph(x, 1) != "0 0 0 0 0 0 1 1" for x in (257, 373))
            or "1" in glyph(431, 2)):
        return None

    digits = [DIGITS.get(glyph(x)) for x in (229, 286, 315, 344, 402)]
    if all(digits):
        return f"position: {digits[0]}, {''.join(digits[1:4])}, {digits[4]}"
    return None


def has_outline(grey, row, top, bottom, half_width):
    x, y = row["x"], row["y"]
    columns = [round(grey.width * (x + half_width * step / 4)) for step in range(-4, 5)]
    if not all(0 <= column < grey.width for column in columns):
        return False
    pixels = grey.load()

    def edge(low, high):
        return any(all(pixels[column, line] >= 210 for column in columns)
                   for line in range(max(0, int(grey.height * (y + low))),
                                     min(grey.height, int(grey.height * (y + high)))))

    return edge(*top) and edge(*bottom)


def read_frame(frame):
    home = Path(__file__).resolve().parent
    sys.path.insert(0, str(home / "ocr-vendor"))
    os.environ.setdefault("OMP_THREAD_LIMIT", "1")
    from PIL import Image, ImageOps
    from tesserocr import PSM, RIL, PyTessBaseAPI

    with Image.open(frame) as source:
        rgb = source.convert("RGB")
    grey = rgb.convert("L")
    coordinates = fixture_coordinates(grey)
    if coordinates and not frame.stem.startswith("scenario-"):
        return [{"text": coordinates, "x": .09, "y": .23}]
    with PyTessBaseAPI(path=str(home / "tessdata"), lang="eng") as reader:
        def crop(bounds):
            return grey.crop(tuple(round(n * length) for n, length in zip(bounds, grey.size * 2)))

        def read_line(image):
            reader.SetPageSegMode(PSM.SINGLE_LINE)
            reader.SetImage(ImageOps.expand(image, 12, fill=255))
            return reader.GetUTF8Text().strip().casefold()

        # Read anchored labels as single lines so the nearby panorama cannot merge with them.
        def button(bounds, threshold=None, scale=1, invert=True):
            image = crop(bounds)
            if scale != 1:
                image = image.resize((round(image.width * scale), round(image.height * scale)), Image.Resampling.LANCZOS)
            if threshold is not None:
                image = image.point(lambda level: 255 if (level >= threshold + (0 if invert else 1)) != invert else 0)
            return read_line(image)

        if frame.stem.startswith("scenario-"):
            action_bar = (.31, .73, .69, .795)
            labels = ("TEST BED READY", "TEST BED PLACED", "TEST DOG ADOPTED",
                      "TEST MEAL VERIFIED", "TEST REOPEN VERIFIED", "TEST WALK EAST", "TEST WALK SOUTH",
                      "TEST WALK WEST", "TEST WAIT FOR MUSHROOM", "TEST TRAIL SETTLING", "TEST TRAIL VERIFIED",
                      "TEST TRAIL SAVED", "TEST ERROR")
            for left, top, right, bottom, cutoff, scale in (
                (*action_bar, 170, 1),
                (*action_bar, 195, .7),
                (*action_bar, 150, 1),
                (*action_bar, None, .7),
                (.19, .797, .81, .896, 170, .7),
                (.19, .75, .81, .846, 170, .7),
                (.41, .744, .59, .783, 150, .8),
                (.38, .75, .62, .777, 130, 1),
            ):
                text = " ".join(button((left, top, right, bottom), cutoff, scale).upper().split())
                if text in labels:
                    return [{"text": text}]
            # Isolate the white glyphs and shrink the pixel font without blurring its strokes.
            ink = crop(action_bar).point(lambda level: 255 if level >= 220 else 0)
            bounds = ink.getbbox()
            if bounds:
                ink = ink.crop(bounds)
                half_size = tuple(max(1, round(length / 2)) for length in ink.size)
                ink = ink.resize(half_size, Image.Resampling.NEAREST)
                text = " ".join(read_line(ImageOps.invert(ink)).upper().split())
                if text in labels:
                    return [{"text": text}]
            # A Field Guide form hides the HUD. Require both landmarks, regardless of the paw count.
            if (button((.293, .247, .517, .296), 170, .7).startswith("paws earned:")
                    and button((.43, .568, .629, .623), 170, .7) == "next page"):
                return [{"text": "MUSHROOM FIELD GUIDE"}]
            return []

        def marked(label, x, y, swatch):
            r, g, b = rgb.getpixel((int(swatch * grey.width), int(y * grey.height)))
            return {"text": label, "x": x, "y": y, "selected": g > 1.35 * max(r, b)}

        # These known screens need only a few lines. Skip full-window OCR
        # when any anchored read identifies the rendered UI.
        # A rotating offer covers Play. Require the neutral Dismiss button
        # and the dimmed Dressing Room behind it, independent of the offer.
        if (button((.33, .776, .45, .853), 115, .7, invert=False) == "dismiss"
                and button((.752, .817, .90, .876), 45, .7, invert=False) == "dressing room"):
            return [{"text": "Dismiss", "title_notice": True}]

        # The promotional title layout moves the two central rows up.
        # Require both central labels and the fixed Dressing Room anchor.
        for play_y, settings_y in ((.535, .640), (.478, .592)):
            play_bounds = (.39, play_y - .033, .61, play_y + .034)
            settings_bounds = (.40, settings_y - .030, .60, settings_y + .029)
            title_play = any(button(play_bounds, cutoff, invert=invert) in {"play", "flay"}
                             for cutoff, invert in ((150, True), (165, False), (200, False)))
            if (title_play and any(button(settings_bounds, cutoff, invert=False) == "settings"
                                   for cutoff in (None, 150))
                    and any(button((.752, .817, .90, .876), cutoff, invert=invert) in {
                        "dressing room", "oressing foom", "dressing foom", "dressing foor",
                    } for cutoff, invert in ((None, True), (165, True), (150, False)))):
                return [marked("Play", .50, play_y, .39)]

        # Treat the dialog as modal even when pause controls are visible behind it.
        for bounds, cutoff in (((.405, .365, .595, .407), None), ((.44, .391, .56, .432), 210)):
            loading = button(bounds, cutoff)
            if re.fullmatch(r"loading[. ]*", loading):
                return [{"text": "Loading", "x": .50, "y": .41}]

        resume = button((.20, .334, .395, .389), 170)
        if (resume in {"resume game", "fiesume game"}
                and button((.20, .666, .395, .710), 170) == "save & quit"):
            return [marked(label, .294, y, .14) for label, y in (("Resume Game", .36), ("Save & Quit", .689))]
        if (any(button((.65, .245, .756, .285), cutoff, invert=False) == "crafting"
                for cutoff in (140, 180))
                and any(button((.325, .247, .465, .286), cutoff, invert=False).rstrip(" |") == "all recipes"
                        for cutoff in (None, 140))):
            return [{"text": "Crafting", "x": .70, "y": .264}]
        hud = button((.0025, .213, .182, .25), 150, .6)
        # This pinned GUI scale renders the slashed zero as @ in the stable crop.
        if re.fullmatch(r"position:\s*-?\d+,\s*-?\d+,\s*@", hud):
            return [{"text": hud.replace("@", "0"), "x": .09, "y": .23}]
        hud = button((.0025, .213, .194, .25), 150, .6)
        if re.fullmatch(r"position:\s*-?\d+,\s*-?\d+,\s*-?\d+", hud):
            return [{"text": hud, "x": .09, "y": .23}]
        words = []
        # The keyboard focus outline can cause full-window OCR to drop Worlds.
        # Require the neighboring tab and creation button before trusting the crop.
        worlds_tab = any(button((.141, .153, .250, .202), cutoff).startswith("worlds ")
                         for cutoff in (150, 175))
        if (worlds_tab and button((.44, .145, .61, .207), 175) == "realms"
                and button((.48, .246, .68, .292), 175) == "create new world"):
            words.append({"text": "Worlds", "x": .19, "y": .175})

        reader.SetPageSegMode(PSM.SPARSE_TEXT)
        for image in (grey, grey.point(lambda level: 0 if level > 180 else 255)):
            reader.SetImage(image)
            reader.Recognize()
            iterator = reader.GetIterator()
            if iterator is None:
                continue
            while True:
                box = iterator.BoundingBox(RIL.TEXTLINE)
                try:
                    label = (iterator.GetUTF8Text(RIL.TEXTLINE) or "").strip()
                except RuntimeError:  # tesserocr raises "No text returned" for an empty line
                    label = ""
                if box and label:
                    x = (box[0] + box[2]) / (2 * image.width)
                    y = (box[1] + box[3]) / (2 * image.height)
                    if not any(label.casefold() == row["text"].casefold()
                               and abs(x - row["x"]) < .035 and abs(y - row["y"]) < .025 for row in words):
                        row = {"text": label, "x": x, "y": y}
                        if label.casefold().startswith("mushroom mac "):
                            row["selected"] = has_outline(grey, row, (-.054, -.037), (.070, .089), .055)
                        words.append(row)
                if not iterator.Next(RIL.TEXTLINE):
                    break
    return words


if __name__ == "__main__":
    if sys.argv[1:] == ["--stream"]:
        for line in sys.stdin:
            print(json.dumps(read_frame(Path(json.loads(line)))), flush=True)
    else:
        print(json.dumps(read_frame(Path(sys.argv[1]))))
