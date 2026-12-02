"""Read Bedrock window text without loading the macOS Vision model."""

import json
from pathlib import Path
import sys


def read_frame(frame):
    home = Path(__file__).resolve().parent
    sys.path.insert(0, str(home / "ocr-vendor"))
    from PIL import Image
    from tesserocr import PSM, RIL, PyTessBaseAPI

    with Image.open(frame) as source:
        grey = source.convert("L")
    # HUD text and bright or dark menu labels need different contrast.
    variants = (
        (grey, 1),
        (grey.point(lambda level: 0 if level > 120 else 255), 2),
        (grey.point(lambda level: 0 if level > 180 else 255), 2),
    )
    words = []
    with PyTessBaseAPI(path=str(home / "tessdata"), lang="eng", psm=PSM.SPARSE_TEXT) as reader:
        for image, scale in variants:
            if scale > 1:
                image = image.resize((image.width * scale, image.height * scale), Image.Resampling.NEAREST)
            reader.SetImage(image)
            reader.Recognize()
            iterator = reader.GetIterator()
            if iterator is None:
                continue
            while True:
                box = iterator.BoundingBox(RIL.TEXTLINE)
                label = (iterator.GetUTF8Text(RIL.TEXTLINE) or "").strip()
                if box and label:
                    x = (box[0] + box[2]) / (2 * image.width)
                    y = (box[1] + box[3]) / (2 * image.height)
                    if not any(label.casefold() == row["text"].casefold()
                               and abs(x - row["x"]) < .035 and abs(y - row["y"]) < .025 for row in words):
                        words.append({"text": label, "x": x, "y": y})
                if not iterator.Next(RIL.TEXTLINE):
                    break
    return words


if __name__ == "__main__":
    print(json.dumps(read_frame(Path(sys.argv[1]))))
