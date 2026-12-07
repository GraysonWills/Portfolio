#!/usr/bin/env python3
"""Preview or apply social-site unblocking on macOS after unlocking Focus Locker."""
import argparse
import datetime
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


SOCIAL = set("""
facebook.com fb.com fb.watch instagram.com threads.com threads.net mastodon.social
twitter.com x.com t.co linkedin.com reddit.com redd.it tiktok.com youtube.com youtu.be
pinterest.com pin.it tumblr.com bsky.app bluesky.social medium.com substack.com
discord.com discord.gg snapchat.com twitch.tv vimeo.com quora.com 4chan.org 9gag.com
tapatalk.com steamcommunity.com
""".split())


def social(name):
    host = name.lower().rstrip(".")
    return any(host == base or host.endswith("." + base) for base in SOCIAL)


def clean(original):
    result, removed, managed = [], set(), set()
    focus = False
    for line in original.splitlines(keepends=True):
        marker = line.strip()
        if marker == "# BEGIN Focus Locker":
            focus = True
        body, sep, comment = line.partition("#")
        fields = body.split()
        if len(fields) > 1 and fields[0] in {"127.0.0.1", "::1", "0.0.0.0"}:
            hits = {host for host in fields[1:] if social(host)}
            if focus:
                managed.update(hits)
            elif hits:
                removed.update(hits)
                kept = [host for host in fields[1:] if host not in hits]
                if kept:
                    newline = "\n" if line.endswith("\n") else ""
                    result.append(" ".join([fields[0], *kept]) + ("  #" + comment if sep else newline))
                elif sep:
                    result.append("#" + comment)
                continue
        result.append(line)
        if marker == "# END Focus Locker":
            focus = False
    return "".join(result), removed, managed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="apply changes with administrator rights")
    options = parser.parse_args()
    path = Path("/etc/hosts").resolve()
    original = path.read_bytes()
    updated, removed, managed = clean(original.decode("utf-8"))
    print("Social aliases outside Focus Locker:", ", ".join(sorted(removed)) or "none")
    print("Social aliases controlled by Focus Locker:", ", ".join(sorted(managed)) or "none")
    if not options.apply or not removed:
        return
    if os.geteuid() != 0:
        parser.error("--apply requires administrator rights")
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    backup = path.with_name("hosts.before-social-unblock-" + stamp)
    with backup.open("xb") as out:
        out.write(original)
    shutil.copystat(path, backup)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        stage = Path(tmp.name)
    try:
        info = path.stat()
        shutil.copy2(path, stage)
        stage.write_bytes(updated.encode("utf-8"))
        os.chown(stage, info.st_uid, info.st_gid)
        if path.read_bytes() != original:
            raise SystemExit("Hosts changed during preview. Run again.")
        os.replace(stage, path)
    finally:
        if stage.exists():
            stage.unlink()
    subprocess.run(["/usr/bin/dscacheutil", "-flushcache"], check=True)
    subprocess.run(["/usr/bin/killall", "-HUP", "mDNSResponder"], check=True)
    print("Backup:", backup)


if __name__ == "__main__":
    main()
