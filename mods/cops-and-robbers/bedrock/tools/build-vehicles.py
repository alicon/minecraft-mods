"""Build the Bedrock patrol vehicles and verify their texture atlases."""

import argparse
import json
from pathlib import Path
import struct

MOD = Path(__file__).resolve().parents[2]
RESOURCES = MOD / "bedrock/resource_pack"
TARGET = RESOURCES / "models/entity/vehicle.geo.json"
PARTS = Path(__file__).with_name("vehicle-parts.json")


def bone(name, uv, box, offset):
    x, y, z, width, height, depth = box
    px, py, pz = offset
    # Java cuboids start at the top of their Y interval. Bedrock starts at the bottom.
    origin = [px + x, 22.5 - py - y - height, pz + z]
    return {
        "name": name,
        "parent": "root",
        "pivot": [px, 22.5 - py, pz],
        "cubes": [{"origin": origin, "size": [width, height, depth], "uv": uv}],
    }


def build():
    parts = json.loads(PARTS.read_text(encoding="utf-8"))
    bones = [{"name": "root", "pivot": [0, 0, 0]}]
    bones.extend(bone(**part) for part in parts)
    return {
        "format_version": "1.12.0",
        "minecraft:geometry": [{
            "description": {
                "identifier": "geometry.cops_robbers.vehicle",
                "texture_width": 160, "texture_height": 96,
                "visible_bounds_width": 5, "visible_bounds_height": 4,
                "visible_bounds_offset": [0, 1, 0],
            },
            "bones": bones,
        }],
    }


def validate_entity_atlases(vehicle):
    crew = json.loads((RESOURCES / "models/entity/crew.geo.json").read_text(encoding="utf-8"))
    dimensions = {}
    for model in (crew, vehicle):
        description = model["minecraft:geometry"][0]["description"]
        dimensions[description["identifier"]] = description["texture_width"], description["texture_height"]
    for definition in sorted((RESOURCES / "entity").glob("*.entity.json")):
        entity = json.loads(definition.read_text(encoding="utf-8"))["minecraft:client_entity"]["description"]
        expected = dimensions.get(entity["geometry"]["default"])
        if expected is None:
            continue
        texture = RESOURCES / (entity["textures"]["default"] + ".png")
        with texture.open("rb") as stream:
            header = stream.read(24)
        if len(header) != 24 or header[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR":
            raise ValueError(f"{texture.name} has no PNG dimensions")
        if struct.unpack(">II", header[16:24]) != expected:
            raise ValueError(f"{texture.name} must match its {expected[0]}×{expected[1]} Bedrock geometry atlas")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    vehicle = build()
    validate_entity_atlases(vehicle)
    data = json.dumps(vehicle, indent=2) + "\n"
    if args.check:
        if not TARGET.is_file() or TARGET.read_text(encoding="utf-8") != data:
            parser.error("Generated vehicle geometry is stale. Rerun build-vehicles.py.")
    else:
        TARGET.write_text(data, encoding="utf-8")
