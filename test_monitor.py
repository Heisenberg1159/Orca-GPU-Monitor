import unittest
from monitor import parse


class MonitorTest(unittest.TestCase):
    cards = """0, GPU-a, RTX, 0, 10, 100, 30, N/A, 450, 30, 3
3, GPU-b, RTX, 92, 50, 100, 70, 330, 450, 80, 72"""

    def test_mapping(self):
        data = parse(self.cards, "GPU-b, 42, python, 50\nGPU-a, 42, python, 10")
        self.assertEqual([p["gpu"] for p in data["processes"]], [3, 0])
        self.assertEqual(data["gpus"][1]["util"], 92)
        self.assertEqual(data["gpus"][1]["bw"], 72)
        self.assertIsNone(data["gpus"][0]["power"])

    def test_empty(self):
        self.assertEqual(parse(self.cards, "")["processes"], [])

    def test_owner_and_elapsed(self):
        import os
        from unittest.mock import patch
        from monitor import own_processes
        uid = os.geteuid()
        rows = parse(self.cards, "GPU-a, 42, /bin/python, 50\nGPU-b, 43, other, 10")["processes"]
        with patch("monitor.subprocess.run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = f"42 {uid} 02:15 python\n43 {uid+1} 03:15 other"
            self.assertEqual(own_processes(rows), [
                dict(gpu=0, pid=42, name="python", mem=50, elapsed="02:15")])
