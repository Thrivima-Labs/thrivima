"""Live Simulation Bridge for GraphiCAD / Thrivima (zero external dependencies).

Streams local physics state (MuJoCo, Isaac, PyBullet, or custom Python loops)
into a live Thrivima Simulation tab over WebSocket at up to 60 Hz, and relays
interactive browser controls (Play, Pause, Reset, actuator sliders, body
perturbations) back to the local Python process.

Standard library only — no third-party WebSocket packages required.

Quick start:

    from graphicad import SimBridge

    with SimBridge(
        url="https://cad.example.com",
        token="gct_...",
        doc_id="doc_123",
        tab_id="tab_sim_1",
    ) as bridge:
        bridge.push_state(time=0.0, qpos=[0.0, 0.0], playing=True)
        for ev in bridge.poll_controls():
            print(ev.kind, ev.data)

Or run directly from the command line with a local MuJoCo XML model:

    python -m graphicad.sim --url http://localhost:8080 --token gct_... \\
        --doc doc_123 --tab tab_sim_1 --model scene.xml
"""
from __future__ import annotations

import argparse
import base64
import gzip
import hashlib
import hmac
import json
import math
import os
import select
import socket
import ssl
import struct
import sys
import threading
import time as _time
import urllib.parse
from dataclasses import dataclass, field
from typing import Any, Mapping, Sequence

__all__ = [
    "SimBridge",
    "SimBridgeError",
    "SimControlEvent",
    "apply_control_to_mujoco",
    "main",
]

_WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
_OP_CONT = 0x0
_OP_TEXT = 0x1
_OP_BINARY = 0x2
_OP_CLOSE = 0x8
_OP_PING = 0x9
_OP_PONG = 0xA

_MAX_HANDSHAKE_BYTES = 64 * 1024
_MAX_FRAME_BYTES = 32 * 1024 * 1024
_READ_CHUNK_BYTES = 64 * 1024
_MAX_DRAIN_PER_FILL = 256 * 1024


class SimBridgeError(ConnectionError):
    """Raised when the WebSocket handshake or simulation transport fails."""


@dataclass(frozen=True)
class SimControlEvent:
    """Interactive control command received from a browser Simulation tab."""

    kind: str
    data: dict[str, Any] = field(default_factory=dict)
    raw: dict[str, Any] = field(default_factory=dict)


def _apply_mask(data: bytes | bytearray, mask: bytes) -> bytes:
    """RFC 6455 XOR masking using C-speed big-integer arithmetic."""
    n = len(data)
    if n == 0:
        return b""
    full_mask = mask * (n // 4) + mask[: n % 4]
    masked_int = int.from_bytes(data, "big") ^ int.from_bytes(full_mask, "big")
    return masked_int.to_bytes(n, "big")


def _finite_float(value: Any) -> float:
    f = float(value)
    return f if math.isfinite(f) else 0.0


def _to_float_list(seq: Any) -> list[float]:
    if hasattr(seq, "tolist"):
        seq = seq.tolist()
    return [_finite_float(v) for v in seq]


def _sanitize_json(value: Any) -> Any:
    """Recursively convert array-like values and non-finite floats for strict JSON."""
    if value is None or isinstance(value, (bool, str, int)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else 0.0
    if hasattr(value, "tolist"):
        return _sanitize_json(value.tolist())
    if isinstance(value, Mapping):
        return {str(k): _sanitize_json(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_sanitize_json(v) for v in value]
    # Fallback for numpy scalar types (e.g., np.float64, np.int32)
    if hasattr(value, "item") and callable(value.item):
        return _sanitize_json(value.item())
    return value


def _build_ws_url(url: str, doc_id: str, branch: str, token: str | None) -> str:
    """Build `ws(s)://<host>/api/ws/documents/<doc>/branches/<branch>?token=...`."""
    parsed = urllib.parse.urlparse(url.strip())
    scheme_map = {"http": "ws", "https": "wss", "ws": "ws", "wss": "wss"}
    scheme = scheme_map.get(parsed.scheme.lower())
    if scheme is None or not parsed.hostname:
        raise ValueError(f"Invalid server URL: {url!r}")

    base_path = parsed.path.rstrip("/")
    if "/api/ws/documents/" in base_path:
        path = base_path
    else:
        if base_path.endswith("/api"):
            base_path = base_path[:-4]
        doc_q = urllib.parse.quote(doc_id, safe="")
        branch_q = urllib.parse.quote(branch, safe="")
        path = f"{base_path}/api/ws/documents/{doc_q}/branches/{branch_q}"

    query_pairs = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
    if token and not any(k == "token" for k, _ in query_pairs):
        query_pairs.append(("token", token))
    query = urllib.parse.urlencode(query_pairs)

    return urllib.parse.urlunparse((scheme, parsed.netloc, path, "", query, ""))


class _WsClient:
    """Minimal, self-contained RFC 6455 WebSocket client using Python stdlib only."""

    def __init__(
        self,
        url: str,
        headers: Mapping[str, str] | None = None,
        timeout: float = 10.0,
        ssl_context: ssl.SSLContext | None = None,
    ) -> None:
        self.url = url
        self.headers = dict(headers) if headers else {}
        self._timeout = float(timeout)
        self._ssl_context = ssl_context

        self._sock: socket.socket | ssl.SSLSocket | None = None
        self._buf = bytearray()
        self._send_lock = threading.Lock()
        self._connected = False
        self._closed = False
        self._close_sent = False
        self._eof = False
        self._last_pong: float | None = None

        # Fragment reassembly state (RFC 6455 §5.4)
        self._frag_opcode: int | None = None
        self._frag_chunks: list[bytes] = []

    @property
    def connected(self) -> bool:
        return self._connected and not self._closed and self._sock is not None

    def connect(self) -> None:
        if self.connected:
            return

        parsed = urllib.parse.urlparse(self.url)
        scheme = parsed.scheme.lower()
        if scheme not in ("ws", "wss"):
            raise ValueError(f"Expected ws:// or wss:// URL, got {self.url!r}")
        host = parsed.hostname
        if not host:
            raise ValueError(f"Missing hostname in URL: {self.url!r}")
        is_tls = scheme == "wss"
        default_port = 443 if is_tls else 80
        port = parsed.port or default_port

        resource = parsed.path or "/"
        if parsed.query:
            resource = f"{resource}?{parsed.query}"

        host_fmt = f"[{host}]" if ":" in host else host
        host_header = host_fmt if port == default_port else f"{host_fmt}:{port}"

        raw_sock = socket.create_connection((host, port), timeout=self._timeout)
        try:
            try:
                raw_sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            except OSError:
                pass

            if is_tls:
                ctx = self._ssl_context or ssl.create_default_context()
                sock: socket.socket | ssl.SSLSocket = ctx.wrap_socket(
                    raw_sock, server_hostname=host
                )
            else:
                sock = raw_sock
            sock.settimeout(self._timeout)

            sec_key = base64.b64encode(os.urandom(16)).decode("ascii")
            req_lines = [
                f"GET {resource} HTTP/1.1",
                f"Host: {host_header}",
                "Upgrade: websocket",
                "Connection: Upgrade",
                f"Sec-WebSocket-Key: {sec_key}",
                "Sec-WebSocket-Version: 13",
            ]
            for k, v in self.headers.items():
                if "\r" in k or "\n" in k or "\r" in v or "\n" in v:
                    raise ValueError(f"Invalid header value for {k!r}")
                req_lines.append(f"{k}: {v}")
            req_bytes = ("\r\n".join(req_lines) + "\r\n\r\n").encode("utf-8")
            sock.sendall(req_bytes)

            # Read HTTP 101 response while preserving any trailing WS bytes.
            buf = bytearray()
            while True:
                idx = buf.find(b"\r\n\r\n")
                if idx != -1:
                    header_bytes = bytes(buf[:idx])
                    leftover = buf[idx + 4 :]
                    break
                if len(buf) > _MAX_HANDSHAKE_BYTES:
                    raise SimBridgeError("WebSocket handshake headers exceeded maximum size")
                chunk = sock.recv(4096)
                if not chunk:
                    raise SimBridgeError("Connection closed during WebSocket handshake")
                buf.extend(chunk)

            self._verify_handshake(header_bytes, sec_key)

            self._sock = sock
            self._buf = bytearray(leftover)
            self._connected = True
            self._closed = False
            self._close_sent = False
            self._eof = False
            self._frag_opcode = None
            self._frag_chunks.clear()
        except Exception:
            try:
                raw_sock.close()
            except OSError:
                pass
            raise

    @staticmethod
    def _verify_handshake(header_bytes: bytes, sec_key: str) -> None:
        lines = header_bytes.decode("iso-8859-1").split("\r\n")
        if not lines:
            raise SimBridgeError("Empty HTTP response during WebSocket handshake")

        status_line = lines[0]
        parts = status_line.split(" ", 2)
        if len(parts) < 2 or not parts[0].upper().startswith("HTTP/1.") or parts[1] != "101":
            raise SimBridgeError(f"WebSocket upgrade rejected: {status_line}")

        resp_headers: dict[str, str] = {}
        for line in lines[1:]:
            if ":" not in line:
                continue
            k, v = line.split(":", 1)
            key = k.strip().lower()
            val = v.strip()
            if key in resp_headers:
                resp_headers[key] = f"{resp_headers[key]}, {val}"
            else:
                resp_headers[key] = val

        upgrade = resp_headers.get("upgrade", "").lower()
        if upgrade != "websocket":
            raise SimBridgeError(f"Invalid Upgrade header: {resp_headers.get('upgrade')!r}")

        conn_tokens = {
            tok.strip().lower() for tok in resp_headers.get("connection", "").split(",")
        }
        if "upgrade" not in conn_tokens:
            raise SimBridgeError(f"Invalid Connection header: {resp_headers.get('connection')!r}")

        expected_accept = base64.b64encode(
            hashlib.sha1((sec_key + _WS_GUID).encode("ascii")).digest()
        ).decode("ascii")
        actual_accept = resp_headers.get("sec-websocket-accept", "")
        if not hmac.compare_digest(actual_accept, expected_accept):
            raise SimBridgeError(
                f"Sec-WebSocket-Accept mismatch (expected {expected_accept!r}, got {actual_accept!r})"
            )

    def _send_frame(self, opcode: int, payload: bytes = b"", fin: bool = True) -> None:
        with self._send_lock:
            sock = self._sock
            if sock is None or not self._connected or self._closed:
                raise SimBridgeError("WebSocket is not connected")

            length = len(payload)
            header = bytearray()
            header.append((0x80 if fin else 0x00) | (opcode & 0x0F))
            if length < 126:
                header.append(0x80 | length)
            elif length <= 0xFFFF:
                header.append(0x80 | 126)
                header.extend(struct.pack("!H", length))
            else:
                header.append(0x80 | 127)
                header.extend(struct.pack("!Q", length))

            mask = os.urandom(4)
            header.extend(mask)
            frame = bytes(header) + _apply_mask(payload, mask)

            sock.settimeout(self._timeout)
            try:
                sock.sendall(frame)
            except OSError as exc:
                self._closed = True
                self._connected = False
                raise SimBridgeError(f"WebSocket send failed: {exc}") from exc

    def send_text(self, text: str) -> None:
        self._send_frame(_OP_TEXT, text.encode("utf-8"))

    def send_json(self, obj: Any) -> None:
        self.send_text(json.dumps(obj, separators=(",", ":"), allow_nan=False))

    def send_ping(self, payload: bytes = b"") -> None:
        self._send_frame(_OP_PING, payload[:125])

    def send_pong(self, payload: bytes = b"") -> None:
        self._send_frame(_OP_PONG, payload[:125])

    def _try_pop_frame(self) -> tuple[bool, int, bytes] | None:
        buf = self._buf
        n = len(buf)
        if n < 2:
            return None

        b0 = buf[0]
        b1 = buf[1]
        fin = bool(b0 & 0x80)
        opcode = b0 & 0x0F
        masked = bool(b1 & 0x80)
        payload_len = b1 & 0x7F
        pos = 2

        if payload_len == 126:
            if n < pos + 2:
                return None
            payload_len = struct.unpack_from("!H", buf, pos)[0]
            pos += 2
        elif payload_len == 127:
            if n < pos + 8:
                return None
            payload_len = struct.unpack_from("!Q", buf, pos)[0]
            if payload_len & (1 << 63):
                raise SimBridgeError("Invalid 64-bit WebSocket payload length")
            pos += 8

        if payload_len > _MAX_FRAME_BYTES:
            raise SimBridgeError(f"WebSocket frame too large ({payload_len} bytes)")

        mask_key: bytes | None = None
        if masked:
            if n < pos + 4:
                return None
            mask_key = bytes(buf[pos : pos + 4])
            pos += 4

        end = pos + payload_len
        if n < end:
            return None

        raw_payload = bytes(buf[pos:end])
        del buf[:end]

        if mask_key is not None:
            raw_payload = _apply_mask(raw_payload, mask_key)

        return fin, opcode, raw_payload

    def _fill_buf(self, timeout: float) -> bool:
        sock = self._sock
        if sock is None or self._closed or self._eof:
            return False

        has_pending = isinstance(sock, ssl.SSLSocket) and sock.pending() > 0
        if not has_pending:
            wait = max(0.0, timeout)
            try:
                readable, _, _ = select.select([sock], [], [], wait)
            except (OSError, ValueError):
                self._eof = True
                return False
            if not readable:
                return False

        read_total = 0
        got_any = False
        sock.setblocking(False)
        try:
            while read_total < _MAX_DRAIN_PER_FILL:
                try:
                    chunk = sock.recv(_READ_CHUNK_BYTES)
                except (BlockingIOError, ssl.SSLWantReadError, ssl.SSLWantWriteError):
                    break
                except OSError:
                    self._eof = True
                    break
                if not chunk:
                    self._eof = True
                    break
                self._buf.extend(chunk)
                read_total += len(chunk)
                got_any = True
                # For SSL sockets, drain decrypted bytes buffered inside OpenSSL.
                if isinstance(sock, ssl.SSLSocket) and sock.pending() > 0:
                    continue
                if len(chunk) < _READ_CHUNK_BYTES:
                    break
        finally:
            try:
                sock.settimeout(self._timeout)
            except OSError:
                pass
        return got_any

    def recv_text(self, timeout: float = 0.0) -> str | None:
        """Read next complete text message, servicing control frames automatically.

        Returns ``None`` if no complete message arrives within ``timeout`` seconds
        or once the connection has closed cleanly.
        """
        if self._closed or self._sock is None:
            return None

        deadline = _time.monotonic() + max(0.0, timeout)
        while True:
            frame = self._try_pop_frame()
            if frame is None:
                if self._eof:
                    self._finish_closed()
                    return None
                remaining = deadline - _time.monotonic() if timeout > 0.0 else 0.0
                got = self._fill_buf(max(0.0, remaining))
                if got:
                    continue
                if self._eof:
                    self._finish_closed()
                    return None
                if timeout <= 0.0 or _time.monotonic() >= deadline:
                    return None
                continue

            fin, opcode, payload = frame

            # Control frames (RFC 6455 §5.5) may be interleaved in fragments.
            if opcode == _OP_PING:
                try:
                    self.send_pong(payload)
                except SimBridgeError:
                    return None
                continue
            if opcode == _OP_PONG:
                self._last_pong = _time.monotonic()
                continue
            if opcode == _OP_CLOSE:
                if not self._close_sent:
                    self._close_sent = True
                    try:
                        # Echo status code if present (first 2 bytes).
                        self._send_frame(_OP_CLOSE, payload[:2])
                    except SimBridgeError:
                        pass
                self._finish_closed()
                return None

            # Data frames (text, binary, continuation)
            if opcode in (_OP_TEXT, _OP_BINARY):
                if fin:
                    msg_opcode = opcode
                    msg_bytes = payload
                else:
                    self._frag_opcode = opcode
                    self._frag_chunks = [payload]
                    continue
            elif opcode == _OP_CONT:
                if self._frag_opcode is None:
                    # Unexpected continuation frame — ignore cleanly.
                    continue
                self._frag_chunks.append(payload)
                if not fin:
                    continue
                msg_opcode = self._frag_opcode
                msg_bytes = b"".join(self._frag_chunks)
                self._frag_opcode = None
                self._frag_chunks.clear()
            else:
                continue

            if msg_opcode == _OP_TEXT:
                return msg_bytes.decode("utf-8", errors="replace")

            if msg_opcode == _OP_BINARY:
                # Transparently handle optional gzip-compressed JSON frames.
                if len(msg_bytes) >= 2 and msg_bytes[0] == 0x1F and msg_bytes[1] == 0x8B:
                    try:
                        return gzip.decompress(msg_bytes).decode("utf-8", errors="replace")
                    except OSError:
                        continue
                continue

    def _finish_closed(self) -> None:
        self._closed = True
        self._connected = False
        sock = self._sock
        self._sock = None
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass

    def close(self, code: int = 1000, reason: str = "") -> None:
        if self._sock is not None and self._connected and not self._closed and not self._close_sent:
            self._close_sent = True
            payload = struct.pack("!H", code) + reason.encode("utf-8")[:123]
            try:
                self._send_frame(_OP_CLOSE, payload)
            except SimBridgeError:
                pass
        self._finish_closed()


def _resolve_mujoco_name(
    model: Any,
    obj_kind: str,
    idx: int,
    fallback_prefix: str,
) -> str:
    """Resolve an object ID to its name without importing mujoco."""
    if idx < 0:
        return ""
    accessor = getattr(model, obj_kind, None)
    if callable(accessor):
        try:
            obj = accessor(idx)
            name = getattr(obj, "name", "")
            if name:
                return str(name)
        except Exception:
            pass

    mj = sys.modules.get("mujoco")
    if mj is not None and hasattr(mj, "mj_id2name") and hasattr(mj, "mjtObj"):
        enum_name = f"mjOBJ_{obj_kind.upper()}"
        obj_enum = getattr(mj.mjtObj, enum_name, None)
        if obj_enum is not None:
            try:
                name = mj.mj_id2name(model, obj_enum, int(idx))
                if name:
                    return str(name)
            except Exception:
                pass

    names_attr = getattr(model, f"{obj_kind}_names", None)
    if names_attr is not None:
        if isinstance(names_attr, Mapping):
            name = names_attr.get(idx)
            if name:
                return str(name)
        elif isinstance(names_attr, Sequence) and 0 <= idx < len(names_attr):
            name = names_attr[idx]
            if name:
                return str(name)

    return f"{fallback_prefix}_{idx}"


def _resolve_mujoco_id(model: Any, obj_kind: str, ref: Any) -> int | None:
    """Resolve an integer index or string name into a MuJoCo object ID."""
    if ref is None:
        return None
    if isinstance(ref, bool):
        return None
    if isinstance(ref, int):
        return ref
    if isinstance(ref, str):
        if ref.lstrip("-").isdigit():
            return int(ref)
        accessor = getattr(model, obj_kind, None)
        if callable(accessor):
            try:
                obj = accessor(ref)
                obj_id = getattr(obj, "id", None)
                if obj_id is not None:
                    return int(obj_id)
            except Exception:
                pass
        mj = sys.modules.get("mujoco")
        if mj is not None and hasattr(mj, "mj_name2id") and hasattr(mj, "mjtObj"):
            enum_name = f"mjOBJ_{obj_kind.upper()}"
            obj_enum = getattr(mj.mjtObj, enum_name, None)
            if obj_enum is not None:
                try:
                    found = int(mj.mj_name2id(model, obj_enum, ref))
                    if found >= 0:
                        return found
                except Exception:
                    pass
        names_attr = getattr(model, f"{obj_kind}_names", None)
        if isinstance(names_attr, Sequence):
            for idx, name in enumerate(names_attr):
                if name == ref:
                    return idx
    return None


def _extract_body_poses(model: Any, data: Any) -> list[float] | None:
    xpos = getattr(data, "xpos", None)
    xquat = getattr(data, "xquat", None)
    if xpos is None or xquat is None:
        return None

    if hasattr(xpos, "tolist"):
        xpos = xpos.tolist()
    if hasattr(xquat, "tolist"):
        xquat = xquat.tolist()

    if len(xpos) == 0 or len(xquat) == 0:
        return []

    # Support both 2D shape (nbody, 3)/(nbody, 4) and flat 1D buffers.
    is_2d_pos = isinstance(xpos[0], (list, tuple)) or hasattr(xpos[0], "__len__")
    is_2d_quat = isinstance(xquat[0], (list, tuple)) or hasattr(xquat[0], "__len__")

    nbody_attr = getattr(model, "nbody", None)
    if is_2d_pos and is_2d_quat:
        nbody = int(nbody_attr) if nbody_attr is not None else min(len(xpos), len(xquat))
        nbody = min(nbody, len(xpos), len(xquat))
        poses: list[float] = []
        for i in range(nbody):
            p = xpos[i]
            q = xquat[i]
            poses.extend(
                (
                    _finite_float(p[0]),
                    _finite_float(p[1]),
                    _finite_float(p[2]),
                    _finite_float(q[0]),
                    _finite_float(q[1]),
                    _finite_float(q[2]),
                    _finite_float(q[3]),
                )
            )
        return poses

    nbody_flat = min(len(xpos) // 3, len(xquat) // 4)
    if nbody_attr is not None:
        nbody_flat = min(int(nbody_attr), nbody_flat)
    poses = []
    for i in range(nbody_flat):
        p3 = i * 3
        q4 = i * 4
        poses.extend(
            (
                _finite_float(xpos[p3]),
                _finite_float(xpos[p3 + 1]),
                _finite_float(xpos[p3 + 2]),
                _finite_float(xquat[q4]),
                _finite_float(xquat[q4 + 1]),
                _finite_float(xquat[q4 + 2]),
                _finite_float(xquat[q4 + 3]),
            )
        )
    return poses


def _extract_com(data: Any) -> list[float] | None:
    subtree_com = getattr(data, "subtree_com", None)
    if subtree_com is None:
        return None
    if hasattr(subtree_com, "tolist"):
        subtree_com = subtree_com.tolist()
    if not subtree_com:
        return None
    first = subtree_com[0]
    if isinstance(first, (list, tuple)) or hasattr(first, "__len__"):
        if len(first) >= 3:
            return [_finite_float(first[0]), _finite_float(first[1]), _finite_float(first[2])]
        return None
    if len(subtree_com) >= 3:
        return [
            _finite_float(subtree_com[0]),
            _finite_float(subtree_com[1]),
            _finite_float(subtree_com[2]),
        ]
    return None


def _extract_contacts(model: Any, data: Any) -> list[dict[str, Any]]:
    ncon = int(getattr(data, "ncon", 0) or 0)
    raw_contacts = getattr(data, "contact", None)
    if ncon <= 0 or raw_contacts is None:
        return []

    count = min(ncon, len(raw_contacts)) if hasattr(raw_contacts, "__len__") else ncon
    mj = sys.modules.get("mujoco")
    np_mod = sys.modules.get("numpy")
    force_buf = None
    if mj is not None and hasattr(mj, "mj_contactForce") and np_mod is not None:
        try:
            force_buf = np_mod.zeros(6, dtype=np_mod.float64)
        except Exception:
            force_buf = None

    contacts: list[dict[str, Any]] = []
    for i in range(count):
        c = raw_contacts[i]
        pos_raw = getattr(c, "pos", (0.0, 0.0, 0.0))
        pos = _to_float_list(pos_raw)[:3]
        while len(pos) < 3:
            pos.append(0.0)

        normal_raw = getattr(c, "normal", None)
        if normal_raw is not None:
            normal = _to_float_list(normal_raw)[:3]
        else:
            frame_raw = getattr(c, "frame", None)
            if frame_raw is not None:
                normal = _to_float_list(frame_raw)[:3]
            else:
                normal = [0.0, 0.0, 1.0]
        while len(normal) < 3:
            normal.append(0.0)

        if hasattr(c, "force"):
            force = _finite_float(getattr(c, "force"))
        elif force_buf is not None and mj is not None:
            try:
                mj.mj_contactForce(model, data, i, force_buf)
                force = _finite_float(force_buf[0])
            except Exception:
                force = 0.0
        else:
            force = 0.0

        geom_a_direct = getattr(c, "geom_a", None)
        geom_b_direct = getattr(c, "geom_b", None)
        if isinstance(geom_a_direct, str):
            geom_a = geom_a_direct
        else:
            g1 = getattr(c, "geom1", None)
            if g1 is None and hasattr(c, "geom"):
                g1 = c.geom[0]
            geom_a = _resolve_mujoco_name(model, "geom", int(g1), "geom") if g1 is not None else ""

        if isinstance(geom_b_direct, str):
            geom_b = geom_b_direct
        else:
            g2 = getattr(c, "geom2", None)
            if g2 is None and hasattr(c, "geom"):
                g2 = c.geom[1]
            geom_b = _resolve_mujoco_name(model, "geom", int(g2), "geom") if g2 is not None else ""

        contacts.append(
            {
                "pos": pos,
                "normal": normal,
                "force": force,
                "geom_a": geom_a,
                "geom_b": geom_b,
            }
        )
    return contacts


def _zero_sequence(seq: Any) -> None:
    if seq is None:
        return
    # Fast numpy slice fill if available
    try:
        seq[:] = 0.0
        return
    except Exception:
        pass
    if hasattr(seq, "__len__"):
        for i in range(len(seq)):
            row = seq[i]
            if isinstance(row, list) or hasattr(row, "__setitem__"):
                _zero_sequence(row)
            else:
                seq[i] = 0.0


class SimBridge:
    """Live Python-to-Thrivima simulation WebSocket bridge.

    Connects to ``ws(s)://<host>/api/ws/documents/<doc_id>/branches/<branch>``,
    claims the Controller role via ``sim_join`` (``is_bridge: true``), streams
    physics frames via ``sim_state`` at up to ``hz`` (60 Hz default), and polls
    interactive ``sim_control`` events from browser users.
    """

    def __init__(
        self,
        url: str,
        token: str,
        doc_id: str,
        tab_id: str,
        branch: str = "main",
        hz: float = 60.0,
        *,
        timeout: float = 10.0,
        ssl_context: ssl.SSLContext | None = None,
    ) -> None:
        if hz < 0:
            raise ValueError("hz must be >= 0")
        self.url = url
        self.token = token
        self.doc_id = doc_id
        self.tab_id = tab_id
        self.branch = branch
        self.hz = float(hz)
        self._timeout = float(timeout)
        self._ssl_context = ssl_context

        self.role: str | None = None
        self.controller: Any = None
        self.spectators: int = 0
        self.spectator_list: list[Any] = []
        self.max_spectators: int | None = None
        self.bridge_connected: bool = False
        self.sim_full_reason: str | None = None
        self.seq: int = 0
        self._client_id: int | None = None

        self._ws: _WsClient | None = None
        self._connected: bool = False
        self._last_push: float | None = None

    @classmethod
    def from_client(
        cls,
        client: Any,
        doc_id: str,
        tab_id: str,
        branch: str = "main",
        hz: float = 60.0,
    ) -> SimBridge:
        """Create a ``SimBridge`` reusing ``client.base_url`` and ``client.token``."""
        url = getattr(client, "base_url", None)
        if not url:
            base = str(getattr(client, "base", "")).rstrip("/")
            if base.endswith("/api"):
                base = base[:-4]
            url = base
        if not url:
            raise ValueError("client must provide base_url (or base)")
        token = getattr(client, "token", None) or ""
        return cls(url=url, token=token, doc_id=doc_id, tab_id=tab_id, branch=branch, hz=hz)

    @property
    def connected(self) -> bool:
        return self._connected and self._ws is not None and self._ws.connected

    def connect(self) -> SimBridge:
        """Open the WebSocket connection and join the Simulation tab as bridge."""
        if self.connected:
            return self

        ws_url = _build_ws_url(self.url, self.doc_id, self.branch, self.token)
        headers: dict[str, str] = {}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"

        ws = _WsClient(
            ws_url,
            headers=headers,
            timeout=self._timeout,
            ssl_context=self._ssl_context,
        )
        ws.connect()
        try:
            ws.send_json({"t": "sim_join", "tab": self.tab_id, "is_bridge": True})
        except Exception:
            ws.close()
            raise

        self._ws = ws
        self._connected = True
        self._last_push = None
        return self

    def close(self) -> None:
        """Send ``sim_leave`` and close the WebSocket cleanly."""
        ws = self._ws
        self._ws = None
        was_connected = self._connected
        self._connected = False
        if ws is None:
            return
        if was_connected and ws.connected:
            try:
                ws.send_json({"t": "sim_leave", "tab": self.tab_id})
            except SimBridgeError:
                pass
        ws.close()

    def __enter__(self) -> SimBridge:
        self.connect()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    def ping(self) -> None:
        """Send an application-level ``{"t": "ping"}`` heartbeat."""
        if not self.connected or self._ws is None:
            raise SimBridgeError("SimBridge is not connected")
        self._ws.send_json({"t": "ping"})

    def _is_rate_limited(self, now: float) -> bool:
        if self._last_push is None or self.hz <= 0.0:
            return False
        return (now - self._last_push) < (1.0 / self.hz)

    def push_state(
        self,
        time: float,
        qpos: Sequence[float],
        body_poses: Sequence[float] | None = None,
        qvel: Sequence[float] | None = None,
        ctrl: Sequence[float] | None = None,
        com: Sequence[float] | None = None,
        contacts: Sequence[Mapping[str, Any]] | None = None,
        telemetry: Mapping[str, Any] | None = None,
        extra_geoms: Sequence[Mapping[str, Any]] | None = None,
        playing: bool = True,
        force: bool = False,
    ) -> bool:
        """Publish a physics state frame (rate-limited to ``self.hz`` unless ``force=True``).

        Returns ``True`` if the frame was transmitted, ``False`` if skipped by rate limiting.
        """
        if not self.connected or self._ws is None:
            raise SimBridgeError("SimBridge is not connected; call connect() first")

        now = _time.monotonic()
        if not force and self._is_rate_limited(now):
            return False

        payload: dict[str, Any] = {
            "time": _finite_float(time),
            "playing": bool(playing),
            "qpos": _to_float_list(qpos),
        }
        if qvel is not None:
            payload["qvel"] = _to_float_list(qvel)
        if ctrl is not None:
            payload["ctrl"] = _to_float_list(ctrl)
        if body_poses is not None:
            payload["body_poses"] = _to_float_list(body_poses)
        if com is not None:
            payload["com"] = _to_float_list(com)
        if contacts is not None:
            payload["contacts"] = _sanitize_json(list(contacts))
        if telemetry is not None:
            payload["telemetry"] = _sanitize_json(telemetry)
        if extra_geoms is not None:
            payload["extra_geoms"] = _sanitize_json(list(extra_geoms))

        self.seq += 1
        msg = {
            "t": "sim_state",
            "tab": self.tab_id,
            "seq": self.seq,
            "payload": payload,
        }
        self._ws.send_json(msg)
        self._last_push = now
        return True

    def push_mujoco(
        self,
        model: Any,
        data: Any,
        *,
        playing: bool = True,
        telemetry: Mapping[str, Any] | None = None,
        extra_geoms: Sequence[Mapping[str, Any]] | None = None,
        force: bool = False,
    ) -> bool:
        """Extract live state from a ``mujoco.MjModel`` + ``mujoco.MjData`` and publish it.

        Skips array extraction when rate-limited so high-frequency physics loops
        (500-1000 Hz) incur negligible overhead. Does not import ``mujoco``.
        """
        if not self.connected or self._ws is None:
            raise SimBridgeError("SimBridge is not connected; call connect() first")

        now = _time.monotonic()
        if not force and self._is_rate_limited(now):
            return False

        sim_time = _finite_float(getattr(data, "time", 0.0))
        qpos = getattr(data, "qpos", ())
        qvel = getattr(data, "qvel", None)
        ctrl = getattr(data, "ctrl", None)
        body_poses = _extract_body_poses(model, data)
        com = _extract_com(data)
        contacts = _extract_contacts(model, data)

        return self.push_state(
            time=sim_time,
            qpos=qpos,
            body_poses=body_poses,
            qvel=qvel,
            ctrl=ctrl,
            com=com,
            contacts=contacts,
            telemetry=telemetry,
            extra_geoms=extra_geoms,
            playing=playing,
            force=True,
        )

    def _handle_incoming_message(
        self, msg: Any, events: list[SimControlEvent]
    ) -> None:
        if not isinstance(msg, dict):
            return
        kind = msg.get("t")
        if kind == "snapshot":
            if isinstance(msg.get("client"), int):
                self._client_id = msg["client"]
        elif kind == "sim_roles":
            tab = msg.get("tab")
            if tab is not None and tab != self.tab_id:
                return
            if "controller" in msg:
                self.controller = msg["controller"]
            if "bridge_connected" in msg:
                self.bridge_connected = bool(msg["bridge_connected"])
            if "spectator_count" in msg and msg["spectator_count"] is not None:
                self.spectators = int(msg["spectator_count"])
                if isinstance(msg.get("spectators"), list):
                    self.spectator_list = list(msg["spectators"])
            elif "spectators" in msg and msg["spectators"] is not None:
                if isinstance(msg["spectators"], list):
                    self.spectator_list = list(msg["spectators"])
                    self.spectators = len(msg["spectators"])
                else:
                    self.spectators = int(msg["spectators"])
            if "max_spectators" in msg and msg["max_spectators"] is not None:
                self.max_spectators = int(msg["max_spectators"])
            if "role" in msg:
                self.role = msg["role"]
            else:
                ctrl = msg.get("controller")
                queue = msg.get("queue") or []
                if isinstance(ctrl, dict) and (
                    (self._client_id is not None and ctrl.get("client") == self._client_id)
                    or (self._client_id is None and ctrl.get("is_bridge") is True)
                ):
                    self.role = "controller"
                elif self._client_id is not None and any(
                    isinstance(q, dict) and q.get("client") == self._client_id for q in queue
                ):
                    self.role = "queued"
                else:
                    self.role = "spectator"
        elif kind == "sim_control":
            tab = msg.get("tab")
            if tab is not None and tab != self.tab_id:
                return
            action = msg.get("action")
            if isinstance(action, dict):
                act_kind = str(action.get("kind") or "")
                act_data = {k: v for k, v in action.items() if k != "kind"}
                events.append(SimControlEvent(kind=act_kind, data=act_data, raw=msg))
            elif isinstance(action, str):
                events.append(SimControlEvent(kind=action, data={}, raw=msg))
        elif kind == "sim_full":
            tab = msg.get("tab")
            if tab is not None and tab != self.tab_id:
                return
            self.role = str(msg.get("role") or "queued")
            self.sim_full_reason = str(
                msg.get("reason") or msg.get("error") or "simulation room is full"
            )
            if "spectators" in msg and msg["spectators"] is not None:
                self.spectators = int(msg["spectators"])
            if "max_spectators" in msg and msg["max_spectators"] is not None:
                self.max_spectators = int(msg["max_spectators"])
        elif kind == "ping":
            if self._ws is not None and self._ws.connected:
                try:
                    self._ws.send_json({"t": "pong"})
                except SimBridgeError:
                    pass
        # All other messages (pong, snapshot, op, presence, ack, reject, etc.)
        # are ignored cleanly.

    def poll_controls(self, timeout: float = 0.0) -> list[SimControlEvent]:
        """Drain incoming WebSocket frames and return browser ``SimControlEvent``s.

        Updates ``self.role`` / ``self.spectators`` on ``sim_roles``, replies to
        WebSocket and application-level pings, and ignores non-simulation frames.
        When ``timeout > 0``, waits up to ``timeout`` seconds for at least one
        control event before draining any immediately-ready remaining frames.
        """
        ws = self._ws
        if ws is None or not self._connected:
            return []

        events: list[SimControlEvent] = []
        deadline = _time.monotonic() + max(0.0, timeout)

        while True:
            if not ws.connected:
                self._connected = False
                break

            wait = 0.0 if (events or timeout <= 0.0) else max(0.0, deadline - _time.monotonic())
            text = ws.recv_text(timeout=wait)
            if text is None:
                if not ws.connected:
                    self._connected = False
                break

            try:
                parsed = json.loads(text)
            except json.JSONDecodeError:
                continue
            self._handle_incoming_message(parsed, events)

            if timeout <= 0.0:
                continue
            # Once we have at least one control event, loop with wait=0.0 to drain
            # any additional frames already buffered, then return immediately.

        return events

    @staticmethod
    def apply_control_to_mujoco(
        event: SimControlEvent,
        model: Any,
        data: Any,
        state: dict[str, Any],
    ) -> bool:
        """Apply a browser ``SimControlEvent`` onto a MuJoCo model/data & state dict.

        Supports ``play``, ``pause``, ``reset``, ``set_ctrl``, and ``perturb``.
        Returns ``True`` if the event was recognized and applied, ``False`` otherwise.
        """
        kind = event.kind
        payload = event.data

        if kind == "play":
            state["playing"] = True
            return True

        if kind == "pause":
            state["playing"] = False
            return True

        if kind == "reset":
            mj = sys.modules.get("mujoco")
            reset_done = False
            if mj is not None and hasattr(mj, "mj_resetData"):
                try:
                    keyframe = payload.get("keyframe", state.get("keyframe"))
                    if keyframe is not None and hasattr(mj, "mj_resetDataKeyframe"):
                        mj.mj_resetDataKeyframe(model, data, int(keyframe))
                    else:
                        mj.mj_resetData(model, data)
                    if hasattr(mj, "mj_forward"):
                        mj.mj_forward(model, data)
                    reset_done = True
                except TypeError:
                    # Duck-typed mock passed while mujoco is imported in the process.
                    reset_done = False
            if not reset_done:
                if hasattr(data, "time"):
                    data.time = 0.0
                qpos = getattr(data, "qpos", None)
                qpos0 = getattr(model, "qpos0", None)
                if qpos is not None:
                    if qpos0 is not None and len(qpos0) == len(qpos):
                        for i in range(len(qpos)):
                            qpos[i] = float(qpos0[i])
                    else:
                        _zero_sequence(qpos)
                _zero_sequence(getattr(data, "qvel", None))
                _zero_sequence(getattr(data, "ctrl", None))
                _zero_sequence(getattr(data, "xfrc_applied", None))
            state.pop("perturb_until", None)
            state.pop("perturb_body", None)
            if "playing" in payload and payload["playing"] is not None:
                state["playing"] = bool(payload["playing"])
            return True

        if kind == "set_ctrl":
            ctrl = getattr(data, "ctrl", None)
            if ctrl is None:
                return False
            n_ctrl = len(ctrl)
            if "index" in payload or "actuator" in payload:
                ref = payload.get("index", payload.get("actuator"))
                idx = _resolve_mujoco_id(model, "actuator", ref)
                if idx is not None and 0 <= idx < n_ctrl and "value" in payload:
                    ctrl[idx] = _finite_float(payload["value"])
                    return True
                return False

            vals = payload.get("ctrl", payload.get("values"))
            if isinstance(vals, Mapping):
                applied = False
                for k, v in vals.items():
                    idx = _resolve_mujoco_id(model, "actuator", k)
                    if idx is not None and 0 <= idx < n_ctrl:
                        ctrl[idx] = _finite_float(v)
                        applied = True
                return applied
            if isinstance(vals, Sequence) and not isinstance(vals, (str, bytes)):
                for i in range(min(len(vals), n_ctrl)):
                    ctrl[i] = _finite_float(vals[i])
                return True
            return False

        if kind == "perturb":
            xfrc = getattr(data, "xfrc_applied", None)
            if xfrc is None:
                return False
            if payload.get("clear"):
                body_ref = payload.get("body", payload.get("body_id", payload.get("body_index")))
                if body_ref is None:
                    _zero_sequence(xfrc)
                else:
                    bid = _resolve_mujoco_id(model, "body", body_ref)
                    if bid is not None:
                        _set_xfrc_row(xfrc, bid, (0.0, 0.0, 0.0, 0.0, 0.0, 0.0))
                state.pop("perturb_until", None)
                state.pop("perturb_body", None)
                return True

            body_ref = payload.get("body", payload.get("body_id", payload.get("body_index")))
            bid = _resolve_mujoco_id(model, "body", body_ref)
            if bid is None or bid < 0:
                return False

            wrench_raw = payload.get("wrench", payload.get("xfrc"))
            if wrench_raw is not None:
                w = _to_float_list(wrench_raw)
                while len(w) < 6:
                    w.append(0.0)
                wrench = tuple(w[:6])
            else:
                force = _to_float_list(payload.get("force", (0.0, 0.0, 0.0)))
                torque = _to_float_list(payload.get("torque", (0.0, 0.0, 0.0)))
                while len(force) < 3:
                    force.append(0.0)
                while len(torque) < 3:
                    torque.append(0.0)
                wrench = (force[0], force[1], force[2], torque[0], torque[1], torque[2])

            if not _set_xfrc_row(xfrc, bid, wrench):
                return False

            duration = payload.get("duration")
            if duration is not None:
                dur = max(0.0, _finite_float(duration))
                state["perturb_body"] = bid
                state["perturb_until"] = _time.monotonic() + dur
            return True

        return False


def _set_xfrc_row(xfrc: Any, body_id: int, wrench: tuple[float, ...]) -> bool:
    if len(xfrc) == 0:
        return False
    first = xfrc[0]
    is_2d = isinstance(first, (list, tuple)) or hasattr(first, "__len__")
    if is_2d:
        if body_id >= len(xfrc):
            return False
        row = xfrc[body_id]
        for i in range(min(6, len(row))):
            row[i] = wrench[i]
        return True
    base = body_id * 6
    if base + 6 > len(xfrc):
        return False
    for i in range(6):
        xfrc[base + i] = wrench[i]
    return True


apply_control_to_mujoco = SimBridge.apply_control_to_mujoco


def _build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m graphicad.sim",
        description="Stream a local MuJoCo simulation into a live Thrivima Simulation tab.",
    )
    parser.add_argument(
        "--url",
        default=os.environ.get("GRAPHICAD_URL") or os.environ.get("THRIVIMA_URL"),
        help="Thrivima / gc-server base URL (e.g. http://localhost:8080 or https://cad.example.com)",
    )
    parser.add_argument(
        "--token",
        default=os.environ.get("GRAPHICAD_TOKEN") or os.environ.get("THRIVIMA_TOKEN") or "",
        help="Personal API token (or set GRAPHICAD_TOKEN / THRIVIMA_TOKEN)",
    )
    parser.add_argument("--doc", "--doc-id", dest="doc", required=True, help="Document ID")
    parser.add_argument("--tab", "--tab-id", dest="tab", required=True, help="Simulation tab ID")
    parser.add_argument("--branch", default="main", help="Branch name (default: main)")
    parser.add_argument(
        "--model",
        required=True,
        help="Path to MuJoCo MJCF (.xml) or binary (.mjb) model file",
    )
    parser.add_argument("--hz", type=float, default=60.0, help="Stream rate in Hz (default: 60)")
    parser.add_argument(
        "--speed",
        "--realtime-factor",
        dest="speed",
        type=float,
        default=1.0,
        help="Simulation speed multiplier relative to wall-clock time (default: 1.0)",
    )
    parser.add_argument(
        "--paused",
        action="store_true",
        help="Start paused until a browser user presses Play",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entrypoint for `python -m graphicad.sim`."""
    parser = _build_arg_parser()
    args = parser.parse_args(argv)
    if not args.url:
        parser.error("--url is required (or set GRAPHICAD_URL / THRIVIMA_URL)")

    try:
        import mujoco  # type: ignore[import-not-found]
    except ImportError:
        print(
            "Error: the 'mujoco' Python package is required to run a local model.\n"
            "Install it with: pip install mujoco",
            file=sys.stderr,
        )
        return 2

    if args.model.lower().endswith(".mjb"):
        model = mujoco.MjModel.from_binary_path(args.model)
    else:
        model = mujoco.MjModel.from_xml_path(args.model)
    data = mujoco.MjData(model)
    mujoco.mj_forward(model, data)

    dt = float(model.opt.timestep) if model.opt.timestep > 0 else 0.002
    speed = max(0.01, float(args.speed))
    state: dict[str, Any] = {"playing": not args.paused}

    print(
        f"Connecting to {args.url} (doc={args.doc}, branch={args.branch}, tab={args.tab}) "
        f"with model {args.model} @ {args.hz:.0f} Hz..."
    )

    with SimBridge(
        url=args.url,
        token=args.token,
        doc_id=args.doc,
        tab_id=args.tab,
        branch=args.branch,
        hz=args.hz,
    ) as bridge:
        bridge.push_mujoco(model, data, playing=state["playing"], force=True)
        print("Connected! Streaming live simulation. Press Ctrl+C to stop.")

        last_wall = _time.monotonic()
        last_ping = last_wall
        sim_accum = 0.0
        last_role: str | None = None

        try:
            while bridge.connected:
                for ev in bridge.poll_controls(timeout=0.0 if state["playing"] else 0.02):
                    bridge.apply_control_to_mujoco(ev, model, data, state)
                    if ev.kind == "reset":
                        sim_accum = 0.0
                        bridge.push_mujoco(model, data, playing=state["playing"], force=True)

                if bridge.role != last_role:
                    last_role = bridge.role
                    print(f"[sim] role={bridge.role} spectators={bridge.spectators}")

                now = _time.monotonic()
                if "perturb_until" in state and now >= state["perturb_until"]:
                    bid = state.pop("perturb_body", None)
                    state.pop("perturb_until", None)
                    if bid is not None:
                        _set_xfrc_row(data.xfrc_applied, bid, (0.0, 0.0, 0.0, 0.0, 0.0, 0.0))

                wall_dt = min(now - last_wall, 0.1)
                last_wall = now

                if state["playing"]:
                    sim_accum += wall_dt * speed
                    steps = 0
                    while sim_accum >= dt and steps < 50:
                        mujoco.mj_step(model, data)
                        sim_accum -= dt
                        steps += 1
                    bridge.push_mujoco(model, data, playing=True)
                    if sim_accum < dt:
                        _time.sleep(min(0.002, (dt - sim_accum) / speed))
                else:
                    sim_accum = 0.0
                    bridge.push_mujoco(model, data, playing=False)

                if now - last_ping >= 20.0:
                    bridge.ping()
                    last_ping = now
        except KeyboardInterrupt:
            print("\nDisconnecting simulation bridge...")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
