#!/usr/bin/env python3
"""Test WhatsApp calls on the phone's oxidezapd over its IPC protocol (v47).

Runs on the PC. Needs `adb forward tcp:9527 tcp:9527` and the web token.

  oxz-call-test.py TOKEN watch  [--answer] [--hold 20] [--timeout 120]
  oxz-call-test.py TOKEN dial JID [--hold 20]

watch: print call events; with --answer, accept the first incoming call,
       keep it up for --hold seconds, then hang up.
dial:  place a voice call to JID, hold it for --hold seconds once answered
       (or until it ends), then hang up.
"""
import argparse, base64, json, os, socket, struct, sys, time, uuid

ORIGIN = "app://oxidezap.local"


class WS:
    def __init__(self, token):
        self.s = socket.create_connection(("127.0.0.1", 9527), timeout=5)
        key = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall((f"GET /ws?token={token} HTTP/1.1\r\nHost: 127.0.0.1:9527\r\n"
                        f"Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
                        f"Sec-WebSocket-Version: 13\r\nOrigin: {ORIGIN}\r\n\r\n").encode())
        head = b""
        while b"\r\n\r\n" not in head:
            head += self.s.recv(1)
        if b" 101 " not in head.split(b"\r\n")[0]:
            sys.exit("handshake failed: " + head.split(b"\r\n")[0].decode())

    def send(self, obj):
        data = json.dumps(obj).encode()
        mask = os.urandom(4)
        n = len(data)
        hdr = bytes([0x81]) + (bytes([0x80 | n]) if n < 126 else
                               bytes([0x80 | 126]) + struct.pack(">H", n) if n < 65536 else
                               bytes([0x80 | 127]) + struct.pack(">Q", n))
        self.s.sendall(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def _n(self, k):
        b = b""
        while len(b) < k:
            c = self.s.recv(k - len(b))
            if not c:
                raise EOFError
            b += c
        return b

    def recv(self, timeout):
        """One text frame as JSON, or None on timeout."""
        self.s.settimeout(timeout)
        try:
            b0, b1 = self._n(2)
        except socket.timeout:
            return None
        self.s.settimeout(None)
        ln = b1 & 0x7F
        if ln == 126:
            ln = struct.unpack(">H", self._n(2))[0]
        elif ln == 127:
            ln = struct.unpack(">Q", self._n(8))[0]
        data = self._n(ln)
        op = b0 & 0x0F
        if op == 9:  # ping -> pong
            self.s.sendall(bytes([0x8A, 0x80 | ln]) + b"\0\0\0\0" + data)
            return {}
        if op == 8:
            raise EOFError
        return json.loads(data) if op == 1 else {}


def find_stage(obj):
    """(kind, call) for the call stage inside a calls_changed frame."""
    if isinstance(obj, dict):
        for kind in ("incoming", "outgoing", "active"):
            v = obj.get(kind)
            if isinstance(v, dict) and "call_id" in v:
                return kind, v
        st = obj.get("stage")
        if isinstance(st, dict) and "call_id" in st:
            return st.get("kind") or st.get("type") or "stage", st
        for v in obj.values():
            r = find_stage(v)
            if r:
                return r
    return None


def stamp():
    return time.strftime("%H:%M:%S")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("token")
    ap.add_argument("mode", choices=["watch", "dial"])
    ap.add_argument("jid", nargs="?")
    ap.add_argument("--answer", action="store_true")
    ap.add_argument("--hold", type=float, default=20)
    ap.add_argument("--timeout", type=float, default=120)
    ap.add_argument("--account", type=int, default=None)
    a = ap.parse_args()

    # Find the account id on a control connection.
    acct = a.account
    if acct is None:
        c = WS(a.token)
        c.send({"id": 1, "request": "hello", "protocol": 47, "scope": {"scope": "control"},
                "session_events": False, "owns_window": False, "call_video": False})
        c.send({"id": 2, "request": "list_accounts"})
        end = time.time() + 10
        while time.time() < end and acct is None:
            m = c.recv(2)
            if m and m.get("type") in ("error",) or (m and "error" in m and m.get("id") in (1, 2)):
                sys.exit(f"control error: {json.dumps(m)[:300]}")
            if m and m.get("id") == 2:
                accts = ((m.get("snapshot") or {}).get("accounts")) or m.get("accounts") or []
                ids = [x.get("id", x.get("account")) if isinstance(x, dict) else x for x in accts]
                print(stamp(), "accounts:", ids)
                acct = ids[0] if ids else 1
        acct = acct or 1

    w = WS(a.token)
    w.send({"id": 1, "request": "hello", "protocol": 47,
            "scope": {"scope": "account", "account": acct},
            "session_events": False, "owns_window": False, "call_video": False})
    print(stamp(), f"attached to account {acct}; mode {a.mode}")

    rid = 10
    deadline = time.time() + a.timeout
    answered_at = None
    current = None
    hung_up = False

    if a.mode == "dial":
        if not a.jid:
            sys.exit("dial needs a JID like 9198xxxxxxxx@s.whatsapp.net")
        rid += 1
        w.send({"id": rid, "request": "call", "call": "start", "jid": a.jid, "video": False,
                "placeholder_id": "test-" + uuid.uuid4().hex[:8]})
        print(stamp(), "dialling", a.jid)

    while time.time() < deadline:
        m = w.recv(1)
        if m is None or m == {}:
            pass
        else:
            t = m.get("type") or m.get("result") or m.get("error") or "?"
            if t == "update" and isinstance(m.get("event"), dict):
                m = m["event"]  # state updates: {"type":"update","event":{"event":...}}
                t = m.get("event") or "update"
            if t in ("snapshot",):
                print(stamp(), "snapshot received")
            elif t in ("calls_changed", "call_devices") or "call" in str(t) or "error" in m:
                print(stamp(), t, json.dumps(m)[:700])
            st = find_stage(m) if t == "calls_changed" else None
            if t == "calls_changed":
                if st:
                    kind, call = st
                    current = call["call_id"]
                    if kind == "incoming" and a.answer and answered_at is None:
                        rid += 1
                        w.send({"id": rid, "request": "call", "call": "accept", "call_id": current})
                        print(stamp(), "-> accept", current)
                    if kind == "active" and answered_at is None:
                        answered_at = time.time()
                        print(stamp(), f"call ACTIVE; holding {a.hold:.0f}s")
                elif current and (answered_at or a.mode == "dial"):
                    print(stamp(), "call ended")
                    break
        if answered_at and not hung_up and time.time() - answered_at > a.hold:
            rid += 1
            w.send({"id": rid, "request": "call", "call": "cancel", "call_id": current})
            print(stamp(), "-> hang up", current)
            hung_up = True
            deadline = min(deadline, time.time() + 8)
    else:
        if current and not hung_up:
            w.send({"id": rid + 1, "request": "call", "call": "cancel", "call_id": current})
            print(stamp(), "timeout; -> hang up", current)
    print(stamp(), "done")


if __name__ == "__main__":
    main()
