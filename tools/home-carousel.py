#!/usr/bin/env python3
"""Put Wabi in the middle of the KaiOS 2.5.4 home screen's left carousel.

The launcher builds that carousel from the `home.customization.sidemenu`
setting, falling back to a built-in list (WhatsApp, Facebook, Telegram, Maps,
YouTube; missing apps are dropped or replaced by KaiOS Store and Browser). It
opens on the third entry. This writes the same list with Wabi third,
through the phone's developer tools socket (the settings actor WebIDE uses),
then restarts only the launcher process.

  tools/home-carousel.py          show the current setting
  tools/home-carousel.py --apply  put Wabi in the middle
"""
import json, socket, subprocess, sys

NAME = "home.customization.sidemenu"
VALUE = [
    {"name": "WahtsApp", "origin": "app://kaios.whatsapp.net"},   # (sic: the launcher's own spelling)
    {"name": "Facebook", "origin": "app://m.facebook.com"},
    {"name": "Wabi", "manifestURL": "app://oxidezap.local/manifest.webapp"},
    {"name": "Maps", "manifestURL": "https://www.google.com/maps/preview/pwa/kaios/manifest.webapp"},
    {"name": "YouTube", "manifestURL": "https://api.kaiostech.com/apps/manifest/6x6P4Ap7oCIzOW10hBpm"},
]
PORT = 6111


def adb(*args):
    return subprocess.run(["adb", *args], capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL).stdout


class RDP:
    def __init__(self):
        self.s = socket.create_connection(("127.0.0.1", PORT), timeout=15)
        self.buf = b""
        self.recv()

    def recv(self):
        while True:
            if b":" in self.buf:
                n, rest = self.buf.split(b":", 1)
                n = int(n)
                if len(rest) >= n:
                    self.buf = rest[n:]
                    return json.loads(rest[:n])
            more = self.s.recv(65536)
            if not more:                    # adb accepts even when the phone's socket is not up
                raise ConnectionError("the phone closed the connection")
            self.buf += more

    def ask(self, o):
        d = json.dumps(o).encode()
        self.s.sendall(str(len(d)).encode() + b":" + d)
        while True:
            r = self.recv()
            if r.get("from") == o["to"]:
                return r


def main():
    adb("forward", f"tcp:{PORT}", "localfilesystem:/data/local/debugger-socket")
    rdp = RDP()
    actor = rdp.ask({"to": "root", "type": "listTabs"})["settingsActor"]
    if "--apply" in sys.argv:
        rdp.ask({"to": actor, "type": "setSetting", "name": NAME, "value": VALUE})
        # The launcher reads the setting when it starts: restart just it.
        for line in adb("shell", "b2g-ps").splitlines():
            if line.startswith("Launcher"):
                adb("shell", "kill", line.split()[3])
                print("launcher restarted")
    now = rdp.ask({"to": actor, "type": "getSetting", "value": NAME}).get("value")
    print(json.dumps(now, indent=1) if now else "(not set: the launcher's built-in list)")


if __name__ == "__main__":
    main()
