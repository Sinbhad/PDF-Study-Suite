#!/usr/bin/env python3
"""Fetch self-hosted typography fonts (SIL OFL 1.1) into vendor/fonts/.

Standard library only, HTTPS only, official GitHub repositories at pinned 40-hex commits:
- STIX Two (stipub/stixfonts v2.13) -> vendor/fonts/stix-two/
- Inter Variable (rsms/inter v4.1) -> vendor/fonts/inter/
- JetBrains Mono (JetBrains/JetBrainsMono v2.304) -> vendor/fonts/jetbrains-mono/

Each file is verified against its pinned byte size, git blob SHA-1
(sha1(b"blob <len>\\0" + data)), and SHA-256 digest. On any mismatch the partial
file is deleted and the script exits non-zero. Any unpinned entry is refused
unless --trust-on-first-use is passed.

Usage:  python tools/fetch-math-font.py [--dry-run] [--trust-on-first-use]
"""
import argparse
import hashlib
import os
import sys
import urllib.request

RAW_BASE = "https://raw.githubusercontent.com/%s/%s/"
FONTS_ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "vendor", "fonts")
MAX_BYTES = 2 * 1024 * 1024

SOURCES = {
    "stix-two": {
        "repo": "stipub/stixfonts",
        "tag": "v2.13",
        "commit": "37308d44583ef882dc8b544aaa2e80ac8c406ebf",
    },
    "inter": {
        "repo": "rsms/inter",
        "tag": "v4.1",
        "commit": "e3a3d4c57d5ecc01453a575621882a384c1995a3",
    },
    "jetbrains-mono": {
        "repo": "JetBrains/JetBrainsMono",
        "tag": "v2.304",
        "commit": "cd5227bd1f61dff3bbd6c814ceaf7ffd95e947d9",
    },
}

# (source_key, path_in_repo, dest_name, expected_size, expected_blob_sha1, expected_sha256)
FILES = [
    ("stix-two", "fonts/static_otf_woff2/STIXTwoMath-Regular.woff2", "STIXTwoMath-Regular.woff2", 552168,
     "6b3fe262779968faad8e19f81548dd236e18e4ae", "e623fcdb808e9a8a27833781f77d5a5ed5c7d5f34830aaa8bcc9fcf8ec32b9c9"),
    ("stix-two", "fonts/static_otf_woff2/STIXTwoText-Regular.woff2", "STIXTwoText-Regular.woff2", 143884,
     "a5530008b695d0d9a7edee9eaad5f84edf4a466d", "da033e052e1bf738282547db5b72749cbf7eb8eb49561ea0b8862376067b627c"),
    ("stix-two", "fonts/static_otf_woff2/STIXTwoText-Italic.woff2", "STIXTwoText-Italic.woff2", 147080,
     "4e7e9ed6844cb5c6166ee390d33d8cb4ffcdfb13", "ebd7cef7173458d97f3d389e276363c3b00249e6bd2f0d46152cf030d9c7667c"),
    ("stix-two", "fonts/static_otf_woff2/STIXTwoText-SemiBold.woff2", "STIXTwoText-SemiBold.woff2", 153436,
     "d943e7b3853907484e4db6c3e98478367cb3e441", "ea3923c33321c04b3742b43ee095dcca14434e7a8cf113a79550b63dd6e7b612"),
    ("stix-two", "fonts/static_otf_woff2/STIXTwoText-Bold.woff2", "STIXTwoText-Bold.woff2", 145516,
     "c2899511f51f3e71234371b0e1a06175e77cac0f", "9a9d13bde3e973bcc89950e548234a20d042022ad9eab656ad0c7ca65d0f0700"),
    ("stix-two", "OFL.txt", "OFL.txt", 4882,
     "96aa460dcb14080b868f0d389867ddfbd54e785f", "bec17cee6412788db45fd2644b301afbc99cc5d372ddd3345dc4a7bfdefb9f04"),
    ("inter", "docs/font-files/InterVariable.woff2", "InterVariable.woff2", 352240,
     "5a8d3e72ad7ffb62af3b146e1b1f54ab5813a212", "693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3"),
    ("inter", "docs/font-files/InterVariable-Italic.woff2", "InterVariable-Italic.woff2", 387976,
     "b3530f3f5269165314114a9e1c2f129e20fddcbd", "e564f652916db6c139570fefb9524a77c4d48f30c92928de9db19b6b5c7a262a"),
    ("inter", "LICENSE.txt", "OFL.txt", 4380,
     "9b2ca37b3ffc77391d8b2ebef4a974ef32bf46ea", "262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a"),
    ("jetbrains-mono", "fonts/webfonts/JetBrainsMono-Regular.woff2", "JetBrainsMono-Regular.woff2", 92164,
     "40da427651937ac3b65ea6842f9448a810f719c6", "a9cb1cd82332b23a47e3a1239d25d13c86d16c4220695e34b243effa999f45f2"),
    ("jetbrains-mono", "fonts/webfonts/JetBrainsMono-Italic.woff2", "JetBrainsMono-Italic.woff2", 95864,
     "d60c270e8c5e385b9b594d3b99421f5c07379397", "cb6a1b246318ed3885d7dffa14a2609297fe80e9b8e500bea33b52fa312a36a4"),
    ("jetbrains-mono", "fonts/webfonts/JetBrainsMono-SemiBold.woff2", "JetBrainsMono-SemiBold.woff2", 94472,
     "5ead7b0d6fc3c2e270fddf05f27d02d72250c566", "918edad542a1da608fd2ba8daebaff9ac802309103fe760eed465b8b4e47faf1"),
    ("jetbrains-mono", "fonts/webfonts/JetBrainsMono-Bold.woff2", "JetBrainsMono-Bold.woff2", 94588,
     "4917f43410757b48e4ad1eca81b868dfe405d25b", "c503cc5ec5f8b2c7666b7ecda1adf44bd45f2e6579b2eba0fc292150416588a2"),
    ("jetbrains-mono", "OFL.txt", "OFL.txt", 4399,
     "8bee4148c1d54dbf5dae6d6c117fc80414266abb", "30f0c136e3c88e422d0791acd97238870f9054a9729bc34cf2ff0d4ed8cac4ad"),
]


def blob_sha1(data):
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def download(url):
    if not url.startswith("https://"):
        raise ValueError("refusing non-HTTPS url: " + url)
    req = urllib.request.Request(url, headers={"User-Agent": "pdf-study-suite-font-fetch"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = resp.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("download larger than %d bytes" % MAX_BYTES)
    return data


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--dry-run", action="store_true", help="print what would be fetched, download nothing")
    ap.add_argument("--trust-on-first-use", action="store_true",
                    help="allow files without pinned checksums; prints SHA-1 and SHA-256 to pin")
    args = ap.parse_args(argv)
    failed = False
    for family, path, name, size, sha1, sha256 in FILES:
        src = SOURCES[family]
        url = (RAW_BASE % (src["repo"], src["commit"])) + path
        dest_dir = os.path.join(FONTS_ROOT, family)
        os.makedirs(dest_dir, exist_ok=True)
        target = os.path.join(dest_dir, name)
        print("%s -> %s  (%s, %s, %s)" % (
            url,
            os.path.normpath(target),
            "%d bytes" % size if size else "size unpinned",
            "blob sha1 " + sha1 if sha1 else "NO SHA-1",
            "sha256 " + sha256[:12] + "..." if sha256 else "NO SHA-256",
        ))
        if args.dry_run:
            continue
        if (sha1 is None or sha256 is None) and not args.trust_on_first_use:
            print("  REFUSED: missing pinned checksum (re-run with --trust-on-first-use to inspect)")
            failed = True
            continue
        part = target + ".part"
        try:
            data = download(url)
            if size and len(data) != size:
                raise ValueError("size %d != expected %d" % (len(data), size))
            got_sha1 = blob_sha1(data)
            if sha1 and got_sha1 != sha1:
                raise ValueError("git blob sha1 mismatch (got %s)" % got_sha1)
            got_sha256 = hashlib.sha256(data).hexdigest()
            if sha256 and got_sha256 != sha256:
                raise ValueError("sha256 mismatch (got %s)" % got_sha256)
            with open(part, "wb") as fh:
                fh.write(data)
            os.replace(part, target)
            print("  ok  blob %s  sha256 %s" % (got_sha1, got_sha256))
        except Exception as exc:  # fail closed: nothing unverified is ever left in place
            print("  FAILED: %s" % exc)
            if os.path.exists(part):
                os.remove(part)
            failed = True
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
