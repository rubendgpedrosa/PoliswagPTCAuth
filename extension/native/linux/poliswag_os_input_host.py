#!/usr/bin/env python3
"""PoliswagPTCAuth Linux OS-level input native host.

Chrome starts this process through Native Messaging (stdin/stdout, 4-byte
little-endian length followed by JSON). It creates two uinput devices:

  * an absolute pointer covering the logical desktop, with left/right/middle
    buttons and wheel axes;
  * a keyboard for the fixed US-layout key set used by the login form.

Events are injected by the kernel, so they reach Chrome as real trusted input
with real screen coordinates, including on Wayland where XTest cannot reach
native Wayland windows. This is a prototype: Linux only, one focused login
window, a US keyboard layout and a single logical desktop layout.

This process never reads credentials, files, the clipboard or shell commands.
It only accepts the fixed input operations listed in handle_request(). Text is
validated as printable ASCII and never logged.
"""

import errno
import fcntl
import json
import math
import os
import random
import signal
import struct
import sys
import time

HOST_NAME = "com.poliswag.ptcauth.os_input"
PROTOCOL_VERSION = 1
MAX_MESSAGE_BYTES = 1 << 20

# Linux input event codes (see linux/input-event-codes.h and linux/uinput.h).
EV_SYN = 0x00
EV_KEY = 0x01
EV_REL = 0x02
EV_ABS = 0x03
SYN_REPORT = 0x00
REL_HWHEEL = 0x06
REL_WHEEL = 0x08
ABS_X = 0x00
ABS_Y = 0x01
BTN_LEFT = 0x110
BTN_RIGHT = 0x111
BTN_MIDDLE = 0x112
INPUT_PROP_DIRECT = 0x01

UINPUT_IOCTL_BASE = ord("U")
_UI_SET_EVBIT = 100
_UI_SET_KEYBIT = 101
_UI_SET_RELBIT = 102
_UI_SET_ABSBIT = 103
_UI_SET_PROPBIT = 110
_UI_DEV_SETUP = 3
_UI_ABS_SETUP = 4
_UI_DEV_CREATE = 1
_UI_DEV_DESTROY = 2


def _iow(nr, size):
    return (1 << 30) | (size << 16) | (UINPUT_IOCTL_BASE << 8) | nr


def _io(nr):
    return (UINPUT_IOCTL_BASE << 8) | nr


UI_SET_EVBIT = _iow(_UI_SET_EVBIT, 4)
UI_SET_KEYBIT = _iow(_UI_SET_KEYBIT, 4)
UI_SET_RELBIT = _iow(_UI_SET_RELBIT, 4)
UI_SET_ABSBIT = _iow(_UI_SET_ABSBIT, 4)
UI_SET_PROPBIT = _iow(_UI_SET_PROPBIT, 4)
UI_DEV_SETUP = _iow(_UI_DEV_SETUP, 92)      # struct uinput_setup
UI_ABS_SETUP = _iow(_UI_ABS_SETUP, 28)      # struct uinput_abs_setup
UI_DEV_CREATE = _io(_UI_DEV_CREATE)
UI_DEV_DESTROY = _io(_UI_DEV_DESTROY)

# Linux key codes for a US layout. InputSim sends printable ASCII one char per
# request; the desktop keyboard layout must be US for the characters to match.
KEY_LEFTSHIFT = 42
KEY_BACKSPACE = 14
PLAIN_KEYS = {
    "1": 2, "2": 3, "3": 4, "4": 5, "5": 6,
    "6": 7, "7": 8, "8": 9, "9": 10, "0": 11,
    "-": 12, "=": 13,
    "q": 16, "w": 17, "e": 18, "r": 19, "t": 20,
    "y": 21, "u": 22, "i": 23, "o": 24, "p": 25,
    "[": 26, "]": 27,
    "a": 30, "s": 31, "d": 32, "f": 33, "g": 34,
    "h": 35, "j": 36, "k": 37, "l": 38,
    ";": 39, "'": 40, "`": 41, "\\": 43,
    "z": 44, "x": 45, "c": 46, "v": 47, "b": 48,
    "n": 49, "m": 50,
    ",": 51, ".": 52, "/": 53,
    " ": 57,
}
SHIFTED_KEYS = {
    "!": "1", "@": "2", "#": "3", "$": "4", "%": "5",
    "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
    "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\",
    ":": ";", '"': "'", "<": ",", ">": ".", "?": "/", "~": "`",
}
ALL_KEY_CODES = sorted(set(PLAIN_KEYS.values()) | {KEY_LEFTSHIFT, KEY_BACKSPACE})

POINTER_KEYS = (BTN_LEFT, BTN_RIGHT, BTN_MIDDLE)
POINTER_RELS = (REL_WHEEL, REL_HWHEEL)
POINTER_NAME = "Poliswag OS Input Pointer"
KEYBOARD_NAME = "Poliswag OS Input Keyboard"

# A compositor may coalesce a motion and a button press into one frame; a press
# delivered in the same frame as motion can land at the previous position.
PRESS_SETTLE_SECONDS = 0.18
PRESS_HOLD_SECONDS = 0.04
DEVICE_SETTLE_SECONDS = 0.4
MAX_SCREEN_DIM = 32768
MAX_TYPE_TEXT = 256


class HostError(Exception):
    """A user-visible native-host error (never includes typed text)."""


class ProtocolError(Exception):
    """A malformed or unsafe input command."""


def key_for_char(ch):
    """Return (linux_keycode, shift) for a printable US-layout character."""
    if len(ch) != 1:
        return None
    if "a" <= ch <= "z":
        return PLAIN_KEYS[ch], False
    if "A" <= ch <= "Z":
        return PLAIN_KEYS[ch.lower()], True
    shifted = SHIFTED_KEYS.get(ch)
    if shifted is not None:
        return PLAIN_KEYS[shifted], True
    code = PLAIN_KEYS.get(ch)
    if code is not None:
        return code, False
    return None


def validate_type_text(text):
    if not isinstance(text, str) or not text or len(text) > MAX_TYPE_TEXT:
        raise ProtocolError("text must be a non-empty ASCII string of at most 256 characters")
    for ch in text:
        if not (0x20 <= ord(ch) <= 0x7E) or key_for_char(ch) is None:
            raise ProtocolError("only printable US-layout ASCII can be typed through the OS host")


def _number(value, name):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ProtocolError(f"{name} must be a number")
    if not math.isfinite(value):
        raise ProtocolError(f"{name} must be finite")
    return float(value)


def _dimension(msg, name):
    value = _number(msg.get(name), name)
    rounded = int(round(value))
    if abs(value - rounded) > 1e-6 or not (1 <= rounded <= MAX_SCREEN_DIM):
        raise ProtocolError(f"{name} must be an integer between 1 and {MAX_SCREEN_DIM}")
    return rounded


def validate_point(msg):
    width = _dimension(msg, "screenWidth")
    height = _dimension(msg, "screenHeight")
    x = int(round(_number(msg.get("x"), "x")))
    y = int(round(_number(msg.get("y"), "y")))
    if not (0 <= x < width and 0 <= y < height):
        raise ProtocolError("point is outside the reported screen")
    return x, y, width, height


def move_path(start, end, steps, rng=None):
    """Points from start to end inclusive, with a small curved control point.

    The final point is always exact. Coordinates are rounded to integers.
    """
    rng = rng or random
    sx, sy = start
    ex, ey = end
    steps = max(1, int(steps))
    cx = (sx + ex) / 2 + rng.uniform(-0.12, 0.12) * max(24, abs(ex - sx))
    cy = (sy + ey) / 2 + rng.uniform(-0.12, 0.12) * max(24, abs(ey - sy))
    points = []
    for i in range(1, steps + 1):
        t = i / steps
        inv = 1 - t
        px = inv * inv * sx + 2 * inv * t * cx + t * t * ex
        py = inv * inv * sy + 2 * inv * t * cy + t * t * ey
        points.append((int(round(px)), int(round(py))))
    points[-1] = (ex, ey)
    return points


class UinputDevice:
    """A small Linux uinput device using only the Python standard library."""

    def __init__(self, name, keys=(), abs_axes=None, rel_axes=(), props=(), settle=DEVICE_SETTLE_SECONDS):
        self.name = name
        self.fd = None
        self.emitted = 0
        self.closed = False
        self._closed_button = set()
        try:
            self.fd = os.open("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK)
        except OSError as exc:
            raise HostError(
                f"cannot open /dev/uinput ({exc.strerror or exc}); "
                "see 'Give access to /dev/uinput' in native/linux/README.md"
            ) from exc
        try:
            fcntl.ioctl(self.fd, UI_SET_EVBIT, EV_SYN)
            if keys:
                fcntl.ioctl(self.fd, UI_SET_EVBIT, EV_KEY)
                for code in keys:
                    fcntl.ioctl(self.fd, UI_SET_KEYBIT, code)
            if abs_axes:
                fcntl.ioctl(self.fd, UI_SET_EVBIT, EV_ABS)
                for code, _maximum in abs_axes:
                    fcntl.ioctl(self.fd, UI_SET_ABSBIT, code)
            if rel_axes:
                fcntl.ioctl(self.fd, UI_SET_EVBIT, EV_REL)
                for code in rel_axes:
                    fcntl.ioctl(self.fd, UI_SET_RELBIT, code)
            for prop in props:
                fcntl.ioctl(self.fd, UI_SET_PROPBIT, prop)

            setup = struct.pack(
                "<HHHH80sI", 0x03, 0x1D6B, 0x0002, 0x0001,
                name.encode("utf-8")[:80].ljust(80, b"\0"), 0,
            )
            fcntl.ioctl(self.fd, UI_DEV_SETUP, setup)
            for code, maximum in (abs_axes or ()):
                abs_setup = struct.pack(
                    "<HH6i", code, 0, 0, 0, int(maximum), 0, 0, 1,
                )
                fcntl.ioctl(self.fd, UI_ABS_SETUP, abs_setup)
            fcntl.ioctl(self.fd, UI_DEV_CREATE)
        except Exception as exc:
            self.close()
            if isinstance(exc, HostError):
                raise
            if isinstance(exc, OSError):
                raise HostError(f"could not create the {name} uinput device: {exc.strerror or exc}") from exc
            raise
        # Give libinput/compositor time to hotplug the node before the first event.
        if settle > 0:
            time.sleep(settle)

    def _write_event(self, event_type, code, value):
        if self.fd is None:
            raise HostError("uinput device is closed")
        now_ns = time.time_ns()
        event = struct.pack(
            "@llHHi",
            now_ns // 1_000_000_000,
            (now_ns % 1_000_000_000) // 1000,
            event_type, code, value,
        )
        view = memoryview(event)
        while view:
            try:
                written = os.write(self.fd, view)
            except BlockingIOError:
                time.sleep(0.001)
                continue
            except OSError as exc:
                if exc.errno == errno.EAGAIN:
                    time.sleep(0.001)
                    continue
                raise HostError(f"uinput write failed: {exc.strerror or exc}") from exc
            if written <= 0:
                raise HostError("uinput write made no progress")
            view = view[written:]

    def emit(self, event_type, code, value):
        self._write_event(event_type, code, value)
        self.emitted += 1

    def sync(self):
        self._write_event(EV_SYN, SYN_REPORT, 0)
        self.emitted += 1

    def close(self):
        if self.closed:
            return
        self.closed = True
        fd = self.fd
        self.fd = None
        if fd is not None:
            try:
                fcntl.ioctl(fd, UI_DEV_DESTROY)
            except OSError:
                pass
            try:
                os.close(fd)
            except OSError:
                pass


class PointerDevice:
    """Absolute uinput pointer mapped to the logical desktop size."""

    def __init__(self, width, height):
        self.width = width
        self.height = height
        self.last = (width // 2, height // 2)
        self.device = UinputDevice(
            POINTER_NAME,
            keys=POINTER_KEYS,
            abs_axes=((ABS_X, width - 1), (ABS_Y, height - 1)),
            rel_axes=POINTER_RELS,
            props=(INPUT_PROP_DIRECT,),
        )

    @property
    def emitted(self):
        return self.device.emitted

    def _emit_abs(self, x, y):
        self.device.emit(EV_ABS, ABS_X, max(0, min(self.width - 1, int(x))))
        self.device.emit(EV_ABS, ABS_Y, max(0, min(self.height - 1, int(y))))
        self.device.sync()

    def move_to(self, x, y, steps=None, settle=True):
        x = max(0, min(self.width - 1, int(x)))
        y = max(0, min(self.height - 1, int(y)))
        if steps is None:
            distance = abs(x - self.last[0]) + abs(y - self.last[1])
            steps = 4 + min(4, distance // 400)
        steps = max(1, int(steps))
        for px, py in move_path(self.last, (x, y), steps):
            self._emit_abs(px, py)
            time.sleep(random.uniform(0.008, 0.022))
        self.last = (x, y)
        if settle:
            time.sleep(0.03)

    def tap(self, x, y):
        self.move_to(x, y)
        time.sleep(PRESS_SETTLE_SECONDS)
        try:
            self.device.emit(EV_KEY, BTN_LEFT, 1)
            self.device.sync()
            time.sleep(PRESS_HOLD_SECONDS)
        finally:
            try:
                self.device.emit(EV_KEY, BTN_LEFT, 0)
                self.device.sync()
            except HostError:
                pass

    def scroll(self, x, y, dx, dy):
        self.move_to(x, y)
        # One wheel notch is roughly 100 CSS px; split into a few ticks.
        vertical = int(round(abs(dy) / 100.0))
        horizontal = int(round(abs(dx) / 100.0))
        vertical = max(0, min(15, vertical))
        horizontal = max(0, min(15, horizontal))
        if vertical == 0 and horizontal == 0 and (dy or dx):
            vertical = 1 if abs(dy) >= abs(dx) else 0
            horizontal = 1 if abs(dx) > abs(dy) else 0
        ticks = []
        for _ in range(min(vertical, 5)):
            ticks.append(("v", -1 if dy > 0 else 1, max(1, vertical // min(vertical, 5))))
        for _ in range(min(horizontal, 5)):
            ticks.append(("h", 1 if dx > 0 else -1, max(1, horizontal // min(horizontal, 5))))
        for kind, direction, count in ticks:
            code = REL_WHEEL if kind == "v" else REL_HWHEEL
            self.device.emit(EV_REL, code, direction * count)
            self.device.sync()
            time.sleep(random.uniform(0.025, 0.060))

    def close(self):
        try:
            self.device.emit(EV_KEY, BTN_LEFT, 0)
            self.device.emit(EV_KEY, BTN_RIGHT, 0)
            self.device.emit(EV_KEY, BTN_MIDDLE, 0)
            self.device.sync()
        except HostError:
            pass
        self.device.close()


class KeyboardDevice:
    """uinput keyboard using the fixed US-layout key set."""

    def __init__(self):
        self.device = UinputDevice(KEYBOARD_NAME, keys=ALL_KEY_CODES)
        self.held = set()

    @property
    def emitted(self):
        return self.device.emitted

    def _press(self, code):
        self.device.emit(EV_KEY, code, 1)
        self.device.sync()
        self.held.add(code)

    def _release(self, code):
        self.device.emit(EV_KEY, code, 0)
        self.device.sync()
        self.held.discard(code)

    def tap_key(self, code, shift=False):
        if shift:
            self._press(KEY_LEFTSHIFT)
        try:
            self._press(code)
            time.sleep(0.012)
            self._release(code)
        finally:
            if shift:
                try:
                    self._release(KEY_LEFTSHIFT)
                except HostError:
                    pass

    def type_text(self, text):
        # Validate before emitting anything so an unsupported character cannot
        # leave half the password typed by the host.
        validate_type_text(text)
        for ch in text:
            pair = key_for_char(ch)
            if pair is None:
                raise HostError("unsupported character")
            self.tap_key(pair[0], shift=pair[1])
            time.sleep(0.004)

    def backspace(self):
        self.tap_key(KEY_BACKSPACE)

    def close(self):
        for code in list(self.held):
            try:
                self._release(code)
            except HostError:
                pass
        self.device.close()


class Backend:
    """Lazily creates the pointer and keyboard devices."""

    def __init__(self):
        self.pointer = None
        self.keyboard = None

    def emitted(self):
        total = 0
        if self.pointer is not None:
            total += self.pointer.emitted
        if self.keyboard is not None:
            total += self.keyboard.emitted
        return total

    def _pointer_for(self, width, height):
        if self.pointer is not None and (self.pointer.width != width or self.pointer.height != height):
            self.pointer.close()
            self.pointer = None
        if self.pointer is None:
            self.pointer = PointerDevice(width, height)
            self.pointer.last = (width // 2, height // 2)
        return self.pointer

    def _keyboard(self):
        if self.keyboard is None:
            self.keyboard = KeyboardDevice()
        return self.keyboard

    def tap(self, x, y, width, height):
        self._pointer_for(width, height).tap(x, y)

    def move(self, x, y, width, height):
        self._pointer_for(width, height).move_to(x, y)

    def scroll(self, x, y, dx, dy, width, height):
        self._pointer_for(width, height).scroll(x, y, dx, dy)

    def type_text(self, text):
        self._keyboard().type_text(text)

    def backspace(self):
        self._keyboard().backspace()

    def close(self):
        if self.pointer is not None:
            self.pointer.close()
            self.pointer = None
        if self.keyboard is not None:
            self.keyboard.close()
            self.keyboard = None


class DryRunBackend:
    """Validates messages without touching /dev/uinput or the desktop."""

    def emitted(self):
        return 0

    def tap(self, x, y, width, height):
        pass

    def move(self, x, y, width, height):
        pass

    def scroll(self, x, y, dx, dy, width, height):
        pass

    def type_text(self, text):
        validate_type_text(text)

    def backspace(self):
        pass

    def close(self):
        pass


def read_exact(stream, count):
    chunks = []
    remaining = count
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            return None
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def read_message(stream):
    header = read_exact(stream, 4)
    if header is None:
        return None
    length = struct.unpack("<I", header)[0]
    if length > MAX_MESSAGE_BYTES:
        raise ProtocolError("native message is too large")
    body = read_exact(stream, length)
    if body is None:
        raise ProtocolError("native message ended early")
    try:
        return json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ProtocolError("native message is not valid JSON") from exc


def write_message(stream, message):
    data = json.dumps(message, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    if len(data) > MAX_MESSAGE_BYTES:
        raise ProtocolError("reply is too large for native messaging")
    stream.write(struct.pack("<I", len(data)))
    stream.write(data)
    stream.flush()


def check_environment():
    if not sys.platform.startswith("linux"):
        return "OS-level input is Linux only"
    if not (os.environ.get("WAYLAND_DISPLAY") or os.environ.get("DISPLAY")):
        return "no graphical session (DISPLAY and WAYLAND_DISPLAY are unset)"
    try:
        fd = os.open("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK)
    except OSError as exc:
        reason = exc.strerror or str(exc)
        return (
            f"cannot open /dev/uinput ({reason}); see 'Give access to /dev/uinput' "
            "in native/linux/README.md"
        )
    os.close(fd)
    return ""


def reply_error(request_id, error, applied=0):
    return {
        "id": request_id,
        "ok": False,
        "applied": applied,
        "error": str(error),
    }


def handle_request(message, backend):
    if not isinstance(message, dict):
        return reply_error(None, "request must be a JSON object")
    request_id = message.get("id")
    op = message.get("op")
    if op == "ping":
        return {
            "id": request_id,
            "ok": True,
            "applied": 0,
            "host": HOST_NAME,
            "version": PROTOCOL_VERSION,
            "platform": "linux",
        }
    if op == "shutdown":
        return {"id": request_id, "ok": True, "applied": 0, "shutdown": True}

    before = backend.emitted()
    try:
        if op in ("tap", "move", "scroll"):
            x, y, width, height = validate_point(message)
            if op == "scroll":
                dx = _number(message.get("dx"), "dx")
                dy = _number(message.get("dy"), "dy")
                if dx == 0 and dy == 0:
                    raise ProtocolError("scroll needs dx or dy")
                backend.scroll(x, y, dx, dy, width, height)
            elif op == "tap":
                backend.tap(x, y, width, height)
            else:
                backend.move(x, y, width, height)
        elif op == "type":
            text = message.get("text")
            validate_type_text(text)
            backend.type_text(text)
        elif op == "backspace":
            backend.backspace()
        else:
            raise ProtocolError(f"unknown operation {op!r}")
    except ProtocolError as exc:
        return reply_error(request_id, exc, 0)
    except HostError as exc:
        applied = 1 if backend.emitted() > before else 0
        return reply_error(request_id, exc, applied)
    except Exception as exc:  # keep the host alive on unexpected transient errors
        applied = 1 if backend.emitted() > before else 0
        return reply_error(request_id, f"input failed: {exc}", applied)
    return {
        "id": request_id,
        "ok": True,
        "applied": 1,
    }


def run_host(in_stream, out_stream, dry_run=False, err_stream=None):
    err_stream = err_stream or sys.stderr
    if not dry_run:
        problem = check_environment()
        if problem:
            write_message(out_stream, {
                "type": "hello", "ok": False, "host": HOST_NAME,
                "version": PROTOCOL_VERSION, "platform": "linux", "error": problem,
            })
            print(f"os-input host: {problem}", file=err_stream, flush=True)
            return 1

    write_message(out_stream, {
        "type": "hello",
        "ok": True,
        "host": HOST_NAME,
        "version": PROTOCOL_VERSION,
        "platform": "linux",
        "dry_run": bool(dry_run),
        "session": "wayland" if os.environ.get("WAYLAND_DISPLAY") else (
            "x11" if os.environ.get("DISPLAY") else "none"
        ),
    })

    backend = DryRunBackend() if dry_run else Backend()
    try:
        while True:
            try:
                message = read_message(in_stream)
            except ProtocolError as exc:
                print(f"os-input host: {exc}", file=err_stream, flush=True)
                return 1
            if message is None:
                return 0
            reply = handle_request(message, backend)
            write_message(out_stream, reply)
            if reply.get("shutdown"):
                return 0
    finally:
        backend.close()


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    dry_run = "--dry-run" in argv
    # Keep the default SIGTERM behavior, but turn SIGINT into a clean exit.
    try:
        signal.signal(signal.SIGINT, lambda *_: sys.exit(0))
    except (ValueError, OSError):
        pass
    try:
        return run_host(sys.stdin.buffer, sys.stdout.buffer, dry_run=dry_run)
    except BrokenPipeError:
        return 0
    except ProtocolError as exc:
        print(f"os-input host: {exc}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
