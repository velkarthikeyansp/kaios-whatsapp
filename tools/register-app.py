#!/usr/bin/env python3
"""Install a packaged app through the phone's developer tools socket.

  tools/register-app.py APP_ID application.zip [--restart]

install-app.sh writes the app into webapps.json, which is enough to run it but
not to make it a target for other apps: Gecko records a manifest's `activities`
(here: Share in the Contacts app) only when its own installer runs. This runs
that installer on the same package. The app keeps its id, data and permissions.
"""
import importlib.util, pathlib, sys, time

here = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("home_carousel", here / "home-carousel.py")
hc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hc)

app_id, package = sys.argv[1], sys.argv[2]
work = f"/data/local/tmp/b2g/{app_id}"      # where the installer looks; it removes it again
hc.adb("shell", f"mkdir -p {work}")
hc.adb("push", package, f"{work}/application.zip")

for attempt in range(20):                   # the socket opens some seconds after the UI starts
    try:
        hc.adb("forward", f"tcp:{hc.PORT}", "localfilesystem:/data/local/debugger-socket")
        rdp = hc.RDP()
        actor = rdp.ask({"to": "root", "type": "listTabs"})["webappsActor"]
        break
    except (OSError, KeyError, ValueError):
        time.sleep(3)
else:
    sys.exit("the phone's developer tools socket did not answer: Share in Contacts will not offer the app")
answer = rdp.ask({"to": actor, "type": "install", "appId": app_id})
if "--restart" in sys.argv:                 # an app that is running keeps its old scripts
    url = f"app://{app_id}/manifest.webapp"
    if url in rdp.ask({"to": actor, "type": "listRunningApps"}).get("apps", []):
        rdp.ask({"to": actor, "type": "close", "manifestURL": url})
        time.sleep(2)
        rdp.ask({"to": actor, "type": "launch", "manifestURL": url})
hc.adb("forward", "--remove", f"tcp:{hc.PORT}")
if answer.get("appId") != app_id:
    sys.exit(f"registering failed: {answer}")
print("registered with the system: other apps can share to it")
