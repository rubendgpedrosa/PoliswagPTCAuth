"""Tests for the Linux OS-level input native host (stdlib only, no uinput)."""

import importlib.util
import io
import json
import os
import struct
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
HOST_PATH = os.path.abspath(os.path.join(HERE, "..", "native", "linux", "poliswag_os_input_host.py"))

spec = importlib.util.spec_from_file_location("poliswag_os_input_host", HOST_PATH)
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)


class KeyMappingTests(unittest.TestCase):
    def test_plain_letters_digits_and_symbols(self):
        self.assertEqual(host.key_for_char("a"), (host.PLAIN_KEYS["a"], False))
        self.assertEqual(host.key_for_char("Z"), (host.PLAIN_KEYS["z"], True))
        self.assertEqual(host.key_for_char("1"), (host.PLAIN_KEYS["1"], False))
        self.assertEqual(host.key_for_char("-"), (host.PLAIN_KEYS["-"], False))
        self.assertEqual(host.key_for_char(" "), (host.PLAIN_KEYS[" "], False))

    def test_shifted_symbols_use_the_base_key_and_shift(self):
        self.assertEqual(host.key_for_char("!"), (host.PLAIN_KEYS["1"], True))
        self.assertEqual(host.key_for_char("@"), (host.PLAIN_KEYS["2"], True))
        self.assertEqual(host.key_for_char("?"), (host.PLAIN_KEYS["/"], True))
        self.assertEqual(host.key_for_char('"'), (host.PLAIN_KEYS["'"], True))

    def test_non_ascii_and_control_characters_are_refused(self):
        self.assertIsNone(host.key_for_char("ã"))
        self.assertIsNone(host.key_for_char("\n"))
        with self.assertRaises(host.ProtocolError):
            host.validate_type_text("päss")
        with self.assertRaises(host.ProtocolError):
            host.validate_type_text("")
        with self.assertRaises(host.ProtocolError):
            host.validate_type_text("a\nb")
        host.validate_type_text("Az0!@#? ")

    def test_every_printable_ascii_character_has_a_key_mapping(self):
        missing = [chr(code) for code in range(0x20, 0x7F) if host.key_for_char(chr(code)) is None]
        self.assertEqual(missing, [])


class PointTests(unittest.TestCase):
    def test_valid_point_rounds_to_integer_pixels(self):
        self.assertEqual(
            host.validate_point({"x": 10.4, "y": 20.6, "screenWidth": 1920, "screenHeight": 1080}),
            (10, 21, 1920, 1080),
        )

    def test_out_of_bounds_or_bad_dimensions_are_rejected(self):
        bad = [
            {"x": -1, "y": 0, "screenWidth": 1920, "screenHeight": 1080},
            {"x": 1920, "y": 0, "screenWidth": 1920, "screenHeight": 1080},
            {"x": 0, "y": 1080, "screenWidth": 1920, "screenHeight": 1080},
            {"x": 0, "y": 0, "screenWidth": 0, "screenHeight": 1080},
            {"x": 0, "y": 0, "screenWidth": 1920.5, "screenHeight": 1080},
            {"x": "10", "y": 0, "screenWidth": 1920, "screenHeight": 1080},
        ]
        for message in bad:
            with self.subTest(message=message):
                with self.assertRaises(host.ProtocolError):
                    host.validate_point(message)

    def test_move_path_ends_exactly_and_stays_near_the_segment(self):
        points = host.move_path((10, 10), (300, 200), 6, rng=type("R", (), {
            "uniform": staticmethod(lambda a, b: 0.5),
        })())
        self.assertEqual(points[-1], (300, 200))
        self.assertEqual(len(points), 6)
        for x, y in points:
            self.assertGreaterEqual(x, 0)
            self.assertGreaterEqual(y, 0)


class ProtocolTests(unittest.TestCase):
    def test_message_framing_roundtrip(self):
        buf = io.BytesIO()
        host.write_message(buf, {"id": 7, "ok": True, "text": "ok"})
        buf.seek(0)
        self.assertEqual(host.read_message(buf), {"id": 7, "ok": True, "text": "ok"})
        self.assertIsNone(host.read_message(buf))

    def test_oversized_message_is_rejected(self):
        buf = io.BytesIO(struct.pack("<I", host.MAX_MESSAGE_BYTES + 1))
        with self.assertRaises(host.ProtocolError):
            host.read_message(buf)

    def test_handle_request_accepts_fixed_operations(self):
        backend = host.DryRunBackend()
        self.assertTrue(host.handle_request({"id": 1, "op": "ping"}, backend)["ok"])
        tap = host.handle_request(
            {"id": 2, "op": "tap", "x": 10, "y": 20, "screenWidth": 800, "screenHeight": 600},
            backend,
        )
        self.assertEqual(tap, {"id": 2, "ok": True, "applied": 1})
        scroll = host.handle_request(
            {"id": 3, "op": "scroll", "x": 10, "y": 20, "dx": 0, "dy": 300,
             "screenWidth": 800, "screenHeight": 600},
            backend,
        )
        self.assertTrue(scroll["ok"])
        self.assertTrue(host.handle_request({"id": 4, "op": "type", "text": "Az!"}, backend)["ok"])
        self.assertTrue(host.handle_request({"id": 5, "op": "backspace"}, backend)["ok"])

    def test_handle_request_rejects_bad_input_before_applying(self):
        backend = host.DryRunBackend()
        bad_point = host.handle_request(
            {"id": 1, "op": "tap", "x": 900, "y": 20, "screenWidth": 800, "screenHeight": 600},
            backend,
        )
        self.assertFalse(bad_point["ok"])
        self.assertEqual(bad_point["applied"], 0)
        bad_text = host.handle_request({"id": 2, "op": "type", "text": "päss"}, backend)
        self.assertFalse(bad_text["ok"])
        self.assertEqual(bad_text["applied"], 0)
        bad_op = host.handle_request({"id": 3, "op": "shell"}, backend)
        self.assertFalse(bad_op["ok"])
        self.assertEqual(bad_op["applied"], 0)

    def test_dry_run_host_roundtrip_over_stdio(self):
        proc = subprocess.Popen(
            [sys.executable, HOST_PATH, "--dry-run"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            def send(message):
                data = json.dumps(message).encode("utf-8")
                proc.stdin.write(struct.pack("<I", len(data)) + data)
                proc.stdin.flush()

            def recv():
                header = proc.stdout.read(4)
                self.assertEqual(len(header), 4)
                length = struct.unpack("<I", header)[0]
                return json.loads(proc.stdout.read(length).decode("utf-8"))

            hello = recv()
            self.assertEqual(hello["type"], "hello")
            self.assertTrue(hello["ok"])
            self.assertTrue(hello["dry_run"])
            self.assertEqual(hello["platform"], "linux")

            send({"id": 11, "op": "tap", "x": 100, "y": 200, "screenWidth": 1920, "screenHeight": 1080})
            self.assertEqual(recv(), {"id": 11, "ok": True, "applied": 1})
            send({"id": 12, "op": "type", "text": "Z"})
            self.assertEqual(recv(), {"id": 12, "ok": True, "applied": 1})
            send({"id": 13, "op": "shutdown"})
            reply = recv()
            self.assertTrue(reply["ok"])
            self.assertTrue(reply["shutdown"])
        finally:
            if proc.stdin:
                proc.stdin.close()
            proc.wait(timeout=5)
            if proc.stdout:
                proc.stdout.close()
            if proc.stderr:
                proc.stderr.close()
        self.assertEqual(proc.returncode, 0)


if __name__ == "__main__":
    unittest.main()
