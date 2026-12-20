import json
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import unittest

WORKER = Path(__file__).resolve().parents[1] / "freefall-brain.py"


def frame(stamp="one", label="Next"):
    return dict(stamp=stamp, text="Fixture page", app="Preview", images=[],
                elementIds=[2], controls=[dict(id=2, role="AXButton", label=label)])


class Integration(unittest.TestCase):
    def setUp(self):
        home = self.enterContext(tempfile.TemporaryDirectory())
        self.env = {"PATH": "/usr/bin:/bin", "HOME": home}
        self.worker = self.enterContext(subprocess.Popen(
            [sys.executable, "-I", "-B", "-u", WORKER], cwd="/", env=self.env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True))
        self.addCleanup(self.worker.kill)
        self.send({"task": "Show the next page"})
        self.receive("frame")

    def send(self, *messages):
        for message in messages:
            print(json.dumps(message), file=self.worker.stdin, flush=True)

    def receive(self, kind):
        line = self.worker.stdout.readline()
        self.assertTrue(line, f"expected a {kind} request")
        value = json.loads(line)
        self.assertEqual(value["type"], kind)
        return value

    def plan(self, observation):
        self.send(observation)
        return self.receive("plan")

    def finished(self, ok):
        result = self.receive("done")
        self.assertIs(result["ok"], ok)
        self.assertEqual(self.worker.wait(timeout=5), 0)
        self.assertEqual(self.worker.stdout.read(), "")
        return result["reply"]

    def test_streamed_action_and_readback(self):
        plan = self.plan(frame())
        self.assertEqual(plan["id"], 1)
        self.assertIn("Show the next page", plan["text"])
        self.assertIn("#2", plan["text"])
        self.assertIn("Next", plan["text"])
        self.assertIn("Freefall", plan["system"])
        self.send({"delta": 'say "Checking."\npre'})
        self.assertTrue(select.select([self.worker.stdout], [], [], 2)[0], "progress blocked by next delta")
        self.assertEqual(self.receive("progress")["text"], "Checking.")
        self.send({"delta": 'ss #2\npress #2\n'})
        self.assertEqual(self.receive("action"), dict(type="action", verb="el_press", args={"el": 2}, stamp="one"))
        self.send({"delta": 'done "Too early"\n'}, {"end": True}, {"ok": True})
        self.receive("frame")
        next_plan = self.plan(frame("two", "Previous"))
        self.assertEqual(next_plan["id"], 2)
        self.assertIn("Previous", next_plan["text"])
        self.assertIn("press #2 (ok", next_plan["text"])
        self.send({"delta": 'done "Next page visible."'}, {"end": True})
        self.assertEqual(self.finished(True), "Next page visible.")

    def test_live_gate_refuses_risky_control(self):
        self.plan(frame(label="Delete selected"))
        self.send({"delta": 'press #2\ndone "Removed"\n'}, {"end": True})
        self.finished(False)

    def test_decline_ends_run(self):
        self.plan(frame())
        self.send({"delta": 'press #2'}, {"end": True})
        self.receive("action")
        self.send({"ok": False})
        self.finished(False)

    def test_null_frame(self):
        self.send(None)
        self.finished(False)

    def test_no_window_then_open(self):
        self.plan(dict(stamp="initial", app="Hydra", text="No window", controls=[], images=[], elementIds=[]))
        self.send({"delta": 'open "Hydra:Entertainment"'}, {"end": True})
        self.assertIn("open_scheme_refused", self.receive("plan")["text"])
        self.send({"delta": 'open "Hydra Entertainment"'}, {"end": True})
        self.assertEqual(self.receive("action"), dict(type="action", verb="open",
                                                      args={"text": "Hydra Entertainment"}, stamp="initial"))
        self.send({"ok": True})
        self.receive("frame")
        self.send(None)
        self.finished(False)

    def test_wrong_stamp_on_duplicate(self):
        self.plan(frame())
        self.send({"delta": "press #2"}, {"end": True})
        self.receive("action")
        self.send({"ok": True})
        self.receive("frame")
        self.send(dict(changed=False, text="", stamp="other", images=[]))
        self.finished(False)

    def test_same_stamp_reuses_only_the_observed_controls(self):
        self.plan(frame())
        self.send({"delta": "press #2"}, {"end": True})
        self.receive("action")
        self.send({"ok": True})
        self.receive("frame")
        again = self.plan(dict(changed=False, text="", stamp="one", images=[]))
        self.assertIn("#2", again["text"])
        self.assertIn("Next", again["text"])
        self.assertIn("No visible screen change", again["text"])
        self.send({"delta": "press #99"}, {"end": True})
        self.assertIn("no element #99", self.receive("plan")["text"])
        self.send({"delta": "scroll 0 0 0 360"}, {"end": True})
        self.assertEqual(self.receive("action")["verb"], "scroll")
        self.send({"ok": False})
        self.finished(False)

    def test_partial_command_does_not_run_on_eof(self):
        self.plan(frame())
        self.send({"delta": "press #2"})
        self.worker.stdin.close()
        self.finished(False)

    def test_invalid_stream_end_cannot_flush_pending_input(self):
        self.plan(frame())
        self.send({"delta": "press #2"}, {"end": True, "delta": "0"})
        self.finished(False)

    def test_one_live_runner_and_restart_after_stop(self):
        def sibling():
            result = subprocess.run(self.worker.args, cwd="/", env=self.env, text=True,
                                    input='{"task":"Next"}\nnull\n', capture_output=True, timeout=5, check=True)
            return [json.loads(line)["type"] for line in result.stdout.splitlines()]

        self.assertEqual(sibling(), ["done"])
        self.worker.terminate()
        self.worker.wait(timeout=5)
        self.assertEqual(sibling(), ["frame", "done"])

    def test_rejects_click_without_image(self):
        self.plan(frame())
        self.send({"delta": "click 0 0"}, {"end": True})
        self.finished(False)

    def test_pixel_click_uses_captured_dimensions(self):
        observation = frame()
        observation.update(width=720, height=480, images=[
            dict(type="image", mediaType="image/jpeg", data="/9j/2Q==")])
        self.assertIn("720x480", self.plan(observation)["text"])
        self.send({"delta": "click 719 479"}, {"end": True})
        request = self.receive("action")
        self.assertEqual(request["verb"], "click")
        self.assertEqual(request["args"], dict(x=719, y=479, button="left", count=1))
        self.send({"ok": False})
        self.finished(False)

    def test_forged_control_not_in_visible_ids(self):
        self.send(dict(frame(), elementIds=[]))
        self.finished(False)

    def test_unicode_and_invalid_acknowledgment(self):
        self.plan(frame())
        self.send({"delta": 'type #2 "待って"'}, {"end": True})
        action = self.receive("action")
        self.assertEqual(action["args"], dict(el=2, text="待って"))
        self.send({"ok": "false"})
        self.finished(False)


if __name__ == "__main__":
    unittest.main()
