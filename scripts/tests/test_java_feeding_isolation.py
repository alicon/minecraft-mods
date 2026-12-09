import json
from pathlib import Path
import unittest


class JavaFeedingIsolationTest(unittest.TestCase):
    def test_disposable_feeding_profile_disables_only_structure_scenting(self):
        root = Path(__file__).resolve().parents[2]
        profile = root / "tools/playtest-harness/fixtures/java-feeding-isolation.json"
        self.assertTrue(
            profile.is_file(),
            "The disposable Java feeding fixture requires a structure scent isolation profile",
        )
        config = json.loads(profile.read_text(encoding="utf-8"))
        self.assertEqual(config, {"structureScentingEnabled": False})
        self.assertIs(config["structureScentingEnabled"], False)


if __name__ == "__main__":
    unittest.main()
