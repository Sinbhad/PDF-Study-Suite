#!/usr/bin/env python3
"""Fetch and verify the pinned English handwriting corpus under vendor/hw/corpus-en/.

Standard library only, HTTPS only, allow-listed hosts only, every file pinned by exact
byte size and SHA-256, and fail-closed (.part downloads are removed on any mismatch).
All policy pins and audit rules live in tools/hw_corpus_pins.py.

Usage:
  python tools/fetch-hw-corpus.py [--dry-run] [--verify-only] [--domain=D] [--split=S] [--delay=0.5] [--dest=DIR]
"""
import argparse
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

from hw_corpus_pins import (
    ALLOWED_DOMAINS,
    ALLOWED_SPLITS,
    CORPUS_PINS,
    USER_AGENT,
    audit_pins,
    host_ok,
)

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DEST = os.path.normpath(os.path.join(HERE, "..", "vendor", "hw", "corpus-en"))
CHUNK = 1024 * 1024
MAX_RETRIES = 3


class SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urllib.parse.urljoin(req.full_url, newurl)
        if not host_ok(target):
            raise ValueError("refusing redirect to " + target)
        return super().redirect_request(req, fp, code, msg, headers, target)


OPENER = urllib.request.build_opener(SafeRedirect)


def safe_remove(path):
    if os.path.exists(path):
        os.remove(path)


def retry_delay(headers, attempt):
    """Parse Retry-After seconds or fall back to bounded linear backoff."""
    raw = headers.get("Retry-After") if headers else None
    if raw:
        try:
            sec = float(raw.strip())
            if sec >= 0:
                return min(sec, 60.0)
        except ValueError:
            pass
    return min(2.0 * (attempt + 1), 30.0)


def download(url, part, limit, make_hashers):
    """Stream url to .part, feeding hashers; refuses to exceed limit. Returns (byte_count, hashers)."""
    if not host_ok(url):
        raise ValueError("refusing url (HTTPS + allow-listed host only): " + url)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for attempt in range(MAX_RETRIES + 1):
        hashers = make_hashers()
        total = 0
        try:
            with OPENER.open(req, timeout=60) as resp, open(part, "wb") as fh:
                while True:
                    buf = resp.read(CHUNK)
                    if not buf:
                        break
                    total += len(buf)
                    if total > limit:
                        raise ValueError("download larger than %d bytes" % limit)
                    for h in hashers:
                        h.update(buf)
                    fh.write(buf)
            return total, hashers
        except urllib.error.HTTPError as exc:
            safe_remove(part)
            if exc.code in (429, 503) and attempt < MAX_RETRIES:
                wait = retry_delay(exc.headers, attempt)
                print("  retry %s (HTTP %d, waiting %.1fs)" % (os.path.basename(part), exc.code, wait))
                time.sleep(wait)
                continue
            raise
        except urllib.error.URLError:
            safe_remove(part)
            if attempt < MAX_RETRIES:
                time.sleep(retry_delay(None, attempt))
                continue
            raise
    raise RuntimeError("exhausted retries for " + url)


def file_digest(path):
    """Return (byte_size, sha256_hex) of an existing file."""
    sha = hashlib.sha256()
    total = 0
    with open(path, "rb") as fh:
        while True:
            buf = fh.read(CHUNK)
            if not buf:
                break
            total += len(buf)
            sha.update(buf)
    return total, sha.hexdigest()


def verify_local(pin, dest):
    """Return (ok, message) checking existence, exact byte count, and SHA-256."""
    target = os.path.join(dest, pin["file"])
    if not os.path.isfile(target):
        return False, "missing %s" % pin["file"]
    size, digest = file_digest(target)
    if size != pin["bytes"]:
        return False, "size %d != expected %d" % (size, pin["bytes"])
    if digest != pin["sha256"]:
        return False, "sha256 mismatch (got %s)" % digest
    return True, "ok %s (%d bytes)" % (pin["file"], size)


def fetch_pin(pin, dest, force=False):
    """Download one pinned file into dest with fail-closed .part verification. Returns (ok, fetched_http)."""
    target = os.path.join(dest, pin["file"])
    if not force and os.path.isfile(target):
        ok, _msg = verify_local(pin, dest)
        if ok:
            print("  ok  %s (cached, %d bytes)" % (pin["file"], pin["bytes"]))
            return True, False
    part = target + ".part"
    os.makedirs(dest, exist_ok=True)
    try:
        total, hashers = download(pin["url"], part, pin["bytes"] + 1, lambda: [hashlib.sha256()])
        digest = hashers[0].hexdigest()
        if total != pin["bytes"]:
            raise ValueError("size %d != expected %d" % (total, pin["bytes"]))
        if digest != pin["sha256"]:
            raise ValueError("sha256 mismatch (got %s)" % digest)
        os.replace(part, target)
        print("  ok  %s (%d bytes)" % (pin["file"], total))
        return True, True
    except Exception as exc:
        print("  FAILED %s: %s" % (pin["file"], exc))
        safe_remove(part)
        return False, True


def write_manifest_and_sources(pins, dest):
    """Write MANIFEST.json and SOURCES.md for all verified local files in dest."""
    entries = []
    for pin in pins:
        target = os.path.join(dest, pin["file"])
        if not os.path.isfile(target):
            continue
        size, digest = file_digest(target)
        if size != pin["bytes"] or digest != pin["sha256"]:
            continue
        entries.append({
            "file": pin["file"],
            "domain": pin["domain"],
            "split": pin["split"],
            "lang": pin["lang"],
            "writerId": pin["writer_id"],
            "sourceId": pin["source_id"],
            "author": pin["author"],
            "license": pin["license_id"],
            "licenseUrl": pin["license_url"],
            "licenseNote": pin["license_note"],
            "sourcePage": pin["source_page"],
            "url": pin["url"],
            "bytes": size,
            "sha256": digest,
        })
    manifest = {
        "schemaVersion": 1,
        "language": "en",
        "count": len(entries),
        "entries": entries,
    }
    manifest_path = os.path.join(dest, "MANIFEST.json")
    with open(manifest_path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(manifest, fh, indent=2)
        fh.write("\n")

    lines = [
        "# Handwriting Corpus Sources",
        "",
        "English-only historical and archival handwriting pages used for corpus evaluation and line-recognition export.",
        "",
        "| File | Domain | Split | Author | Writer ID | Source ID | License | Bytes | SHA-256 | Source Page |",
        "| --- | --- | --- | --- | --- | --- | --- | ---: | --- | --- |",
    ]
    for e in entries:
        lines.append(
            "| `{file}` | {domain} | {split} | {author} | `{writerId}` | `{sourceId}` | {license} | {bytes} | `{sha256}` | {sourcePage} |".format(**e)
        )
    sources_path = os.path.join(dest, "SOURCES.md")
    with open(sources_path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines) + "\n")


def select_pins(domain=None, split=None):
    selected = list(CORPUS_PINS)
    if domain:
        selected = [p for p in selected if p["domain"] == domain]
    if split:
        selected = [p for p in selected if p["split"] == split]
    return selected


def dry_run(pins, dest):
    total_bytes = sum(p["bytes"] for p in pins)
    for pin in pins:
        print("%s [%s/%s] (%d bytes, %s)" % (pin["file"], pin["domain"], pin["split"], pin["bytes"], pin["license_id"]))
        print("  %s -> %s" % (pin["url"], os.path.join(dest, pin["file"])))
        print("  sha256 %s" % pin["sha256"])
    print("%d corpus files, %d bytes (about %.1f MB)" % (len(pins), total_bytes, total_bytes / 1e6))
    print("dry run: nothing downloaded")
    return 0


def verify_only(pins, dest):
    failed = False
    for pin in pins:
        ok, msg = verify_local(pin, dest)
        print("  %s" % (msg if ok else "FAILED " + msg))
        if not ok:
            failed = True
    print("")
    print("FAILED: corpus verification failed." if failed else "Verified %d corpus files in %s." % (len(pins), dest))
    return 1 if failed else 0


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--dry-run", action="store_true", help="print what would be fetched, download nothing")
    ap.add_argument("--verify-only", action="store_true", help="verify existing local files offline without network I/O")
    ap.add_argument("--domain", choices=ALLOWED_DOMAINS, help="filter to a single domain")
    ap.add_argument("--split", choices=ALLOWED_SPLITS, help="filter to train or eval")
    ap.add_argument("--delay", type=float, default=0.5, help="seconds to sleep between HTTP requests (default: 0.5)")
    ap.add_argument("--dest", default=DEFAULT_DEST, help="destination directory (default: vendor/hw/corpus-en)")
    ap.add_argument("--force", action="store_true", help="re-download files even if already verified locally")
    args = ap.parse_args(argv)

    if args.delay < 0:
        print("FAILED: --delay must be >= 0")
        return 2

    errors = audit_pins(CORPUS_PINS)
    if errors:
        for err in errors:
            print("AUDIT FAIL: " + err)
        return 1

    pins = select_pins(domain=args.domain, split=args.split)
    dest = os.path.normpath(os.path.abspath(args.dest))

    if args.dry_run:
        return dry_run(pins, dest)
    if args.verify_only:
        return verify_only(pins, dest)

    os.makedirs(dest, exist_ok=True)
    failed = False
    need_delay = False
    for pin in pins:
        if need_delay and args.delay > 0:
            time.sleep(args.delay)
        ok, did_http = fetch_pin(pin, dest, force=args.force)
        need_delay = did_http
        if not ok:
            failed = True
    write_manifest_and_sources(CORPUS_PINS, dest)
    print("")
    print("FAILED: nothing unverified was left in place." if failed else "All %d corpus files fetched and verified." % len(pins))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
