import os, sys, tempfile, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ["SHIPYARD_STATE"] = tempfile.mkdtemp()
from shipyard import checks, engine, evidence, roles, scheduler, worktrees


class Core(unittest.TestCase):
    def test_every_rule_has_working_controls(self):
        for name, rule in checks.RULES.items():
            self.assertEqual(rule(checks._GOOD, checks._CONTRACT), [], name)
            self.assertTrue(rule(checks._breaker(name), checks._CONTRACT), name)

    def test_compare_tolerance(self):
        self.assertTrue(engine.same({"a": [1.0]}, {"a": [1.000001]}, 1e-5))
        self.assertFalse(engine.same({"a": 1.0}, {"a": 1.1}, 1e-5))
        self.assertFalse(engine.same({"a": "x"}, {"a": "y"}, 1e-5))

    def test_path_lock(self):
        with self.assertRaises(ValueError):
            worktrees.plan([{"id": "a", "owns": ["assets/"]}, {"id": "b", "owns": ["assets/x.blend"]}])

    def test_recipe_order(self):
        with self.assertRaises(ValueError):
            engine.validate({"name": "n", "version": 1, "inputs": {"spec": 1, "contract": 1},
                             "steps": ["export"], "timeout_s": 1, "resources": {}})

    def test_signature_detects_edit(self):
        p = {"candidate": "abc"}
        sig = evidence.sign(p)
        self.assertNotEqual(sig, evidence.sign({"candidate": "abd"}))

    def test_models_never_substituted(self):
        got = roles.resolve([("Claude Sonnet 5.6", "x"), ("Claude Opus 5.6", "y")])
        self.assertIsNone(got["lead"]["model_id"])
        self.assertEqual(got["builder"]["model_id"], "y")

    def test_no_overcommit_and_gpu_refused(self):
        s = scheduler.Scheduler(Path(tempfile.mkdtemp()) / "s.json",
                                cap={"cpu": 2, "mem_mb": 4000, "gpu": 0, "vram_mb": 0, "vms": 1})
        self.assertEqual(s.request("a", "b", cpu=2, mem_mb=10), "granted")
        self.assertEqual(s.request("c", "d", cpu=1, mem_mb=10), "queued")
        self.assertEqual(s.request("g", "d", gpu=1), "refused")


if __name__ == "__main__":
    unittest.main()
