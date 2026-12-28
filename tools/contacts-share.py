#!/usr/bin/env python3
"""Make Share in the phone's Contacts app go straight to Wabi.

  tools/contacts-share.py            show the current state
  tools/contacts-share.py --apply    Share opens Wabi, without a list of apps
  tools/contacts-share.py --undo     back to the usual list

The Contacts app is on /system. This changes one call in its script: it starts
the activity `wabi-share`, which only Wabi answers, and falls back to the usual
`share` list when Wabi is not installed. The untouched package is kept under
phone-backup/contacts/. Restart the phone UI afterwards (it caches the package).
"""
import pathlib, subprocess, sys, tempfile, time, zipfile

APP = "/system/b2g/webapps/contact.gaiamobile.org/application.zip"
JS = "dist/bundle.js"
DATA = '{type:"text/vcard",number:1,blobs:[new window.File([t],r,{type:t.type||"text/vcard"})],filenames:[r]}'
OLD = 'new window.MozActivity({name:"share",contact:e,data:' + DATA + '})'
NEW = ('var w=' + DATA + ';new window.MozActivity({name:"wabi-share",data:w}).onerror=function(){'
       '"NO_PROVIDER"===this.error.name&&new window.MozActivity({name:"share",data:w})}')
KEEP = pathlib.Path(__file__).resolve().parent.parent / "phone-backup" / "contacts"


def adb(*a):
    return subprocess.run(["adb", *a], capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL).stdout.strip()


def md5(path):
    return subprocess.run(["md5sum", path], capture_output=True, text=True).stdout.split()[0]


with tempfile.TemporaryDirectory() as tmp:
    here, new = f"{tmp}/a.zip", f"{tmp}/b.zip"
    adb("pull", APP, here)
    if not pathlib.Path(here).exists():
        sys.exit("could not read the Contacts app: is the phone connected?")
    src = zipfile.ZipFile(here)
    text = src.read(JS).decode()
    state = "wabi" if text.count(NEW) == 1 else "usual" if text.count(OLD) == 1 else "unknown"
    print("Share in Contacts:", state)
    want = "wabi" if "--apply" in sys.argv else "usual" if "--undo" in sys.argv else state
    if want == state:
        sys.exit(0)
    if state == "unknown":
        sys.exit("this Contacts app is not the one this script knows; nothing changed")
    KEEP.mkdir(parents=True, exist_ok=True)
    kept = KEEP / f"application-{state}-{time.strftime('%Y%m%d-%H%M%S')}.zip"
    kept.write_bytes(pathlib.Path(here).read_bytes())
    print("kept", kept)
    text = text.replace(OLD, NEW) if want == "wabi" else text.replace(NEW, OLD)
    with zipfile.ZipFile(new, "w") as out:
        for i in src.infolist():
            data = text.encode() if i.filename == JS else src.read(i)
            j = zipfile.ZipInfo(i.filename, i.date_time if i.date_time[0] < 2098 else (2026, 1, 1, 0, 0, 0))
            j.compress_type, j.external_attr = i.compress_type, i.external_attr
            out.writestr(j, data)
    if zipfile.ZipFile(new).testzip():
        sys.exit("the new package is broken; nothing changed")
    # Written beside the old one and moved over it, so it is never half there.
    adb("shell", "mount -o remount,rw /system")
    adb("push", new, f"{APP}.new")
    if md5(new) not in adb("shell", f"sync; md5sum {APP}.new"):
        adb("shell", "mount -o remount,ro /system")
        sys.exit(f"the copy on the phone does not match, so the Contacts app was not changed (left over: {APP}.new)")
    adb("shell", f"chmod 644 {APP}.new; mv {APP}.new {APP}; sync; mount -o remount,ro /system")
    print("Share in Contacts now:", want, "(after the phone UI restarts)")
