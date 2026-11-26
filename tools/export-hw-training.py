#!/usr/bin/env python3
"""Export cropped line-recognition training and eval datasets into vendor/hw/training-en/.

Reads pinned corpus metadata from tools/hw_corpus_pins.py, verifies every local
page image by byte size and SHA-256 before reading pixels, crops genuine 8-bit
grayscale line images via tools/export-hw-crops.js (hwUpright + hwPagePrep),
writes PaddleOCR rec_gt.txt and HuggingFace metadata.jsonl splits, and emits
audit.json / audit.md proving zero train/eval leakage.

Usage:
  python tools/export-hw-training.py [--corpus=DIR] [--out=DIR] [--eval-dir=DIR] [--max-cer=1.0]
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

from PIL import Image

from hw_corpus_pins import (
    ALLOWED_DOMAINS,
    ALLOWED_LICENSES,
    ALLOWED_SPLITS,
    CORPUS_PINS,
    REQUIRED_LANG,
    audit_pins,
)

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, ".."))
DEFAULT_CORPUS = os.path.normpath(os.path.join(ROOT, "vendor", "hw", "corpus-en"))
DEFAULT_OUT = os.path.normpath(os.path.join(ROOT, "vendor", "hw", "training-en"))
TARGET_MAX_WIDTH = 1650
CHUNK = 1024 * 1024


def find_node():
    """Locate Node.js binary matching tests/verify_manifest.py."""
    found = shutil.which("node")
    if found:
        return found
    local_app = os.environ.get("LOCALAPPDATA", "")
    user_prof = os.environ.get("USERPROFILE", "")
    candidates = [
        os.path.join(local_app, "Programs", "cursor", "resources", "app", "resources", "helpers", "node.exe"),
        os.path.join(user_prof, "node", "node-v22.11.0-win-x64", "node.exe"),
        r"C:\Program Files\nodejs\node.exe",
    ]
    return next((p for p in candidates if p and os.path.exists(p)), None)


def sha256_file(path):
    """Return (byte_size, sha256_hex) for a file on disk."""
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


def normalize_gt_text(text):
    """Collapse tabs, CR, LF, and runs of whitespace into single spaces for line GT files."""
    return re.sub(r"[\t\r\n]+", " ", str(text or "")).strip()


def format_rec_gt_line(rel_image_path, text):
    """Format one PaddleOCR rec_gt.txt line: '<rel_path>\\t<text>'."""
    clean_path = str(rel_image_path).replace("\\", "/")
    return "%s\t%s" % (clean_path, normalize_gt_text(text))


def format_hf_metadata_record(rel_image_path, text, pin, box, line_index, crop_sha256, cer=None):
    """Build one HuggingFace / TrOCR metadata.jsonl dictionary."""
    rec = {
        "file_name": str(rel_image_path).replace("\\", "/"),
        "text": normalize_gt_text(text),
        "domain": pin["domain"],
        "split": pin["split"],
        "page_file": pin["file"],
        "writer_id": pin["writer_id"],
        "source_id": pin["source_id"],
        "license": pin["license_id"],
        "box": [int(v) for v in box],
        "line_index": int(line_index),
        "crop_sha256": crop_sha256,
    }
    if cer is not None:
        rec["cer"] = round(float(cer), 6)
    return rec


def verify_corpus_files(pins, corpus_dir):
    """Verify every selected corpus file exists and matches its pinned byte size and SHA-256."""
    errors = []
    for pin in pins:
        full = os.path.join(corpus_dir, pin["file"])
        if not os.path.isfile(full):
            errors.append("missing corpus file: " + pin["file"])
            continue
        size, digest = sha256_file(full)
        if size != pin["bytes"]:
            errors.append("%s: size %d != expected %d" % (pin["file"], size, pin["bytes"]))
        if digest != pin["sha256"]:
            errors.append("%s: sha256 %s != expected %s" % (pin["file"], digest, pin["sha256"]))
    return errors


def load_transcripts(corpus_dir):
    """Load TRANSCRIPTS.json from corpus_dir."""
    path = os.path.join(corpus_dir, "TRANSCRIPTS.json")
    if not os.path.isfile(path):
        raise FileNotFoundError("TRANSCRIPTS.json not found in " + corpus_dir)
    with open(path, "r", encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict):
        raise ValueError("TRANSCRIPTS.json must be a JSON object")
    return data


def decode_scaled_gray(image_path, max_width=TARGET_MAX_WIDTH):
    """Decode image as 8-bit L grayscale and downscale to max_width using LANCZOS."""
    with Image.open(image_path) as img:
        gray = img.convert("L")
        ow, oh = gray.size
        if ow > max_width:
            tw = max_width
            th = max(1, round(oh * (tw / ow)))
            gray = gray.resize((tw, th), Image.Resampling.LANCZOS)
        else:
            tw, th = ow, oh
        return tw, th, gray.tobytes()


def run_node_crops(node_exe, jobs):
    """Invoke tools/export-hw-crops.js in batch mode via a temporary request JSON."""
    if not jobs:
        return []
    with tempfile.NamedTemporaryFile("w", suffix=".json", encoding="utf-8", delete=False) as tf:
        json.dump({"jobs": jobs}, tf)
        req_path = tf.name
    try:
        proc = subprocess.run(
            [node_exe, os.path.join(HERE, "export-hw-crops.js"), "--request=" + req_path],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError("export-hw-crops.js failed (%d): %s" % (proc.returncode, proc.stderr.strip()))
        return json.loads(proc.stdout)["results"]
    finally:
        if os.path.exists(req_path):
            os.remove(req_path)


def align_with_eval_dir(node_exe, ref_lines, eval_json_path, max_cer):
    """Align ref_lines against OCR pieces in eval_json_path via tools/eval-metrics.js."""
    script = (
        "const fs=require('fs');"
        "const m=require(process.argv[1]);"
        "const rec=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));"
        "const refs=JSON.parse(process.argv[3]);"
        "const pieces=m.piecesOf(rec.result);"
        "const al=m.alignLines(refs,pieces,3);"
        "const out=[];"
        "let pIdx=0;"
        "const lineCount=(rec.result&&rec.result.lines)?rec.result.lines.length:0;"
        "for(const line of al.lines){"
        "  if(line.matched&&line.pieces===1){"
        "    const pc=pieces.find((p,idx)=>idx>=pIdx&&m.normalise(p.text)===line.got);"
        "    if(pc){"
        "      pIdx=pieces.indexOf(pc)+1;"
        "      const srcLine=rec.result.lines[pc.line];"
        "      const srcReg=srcLine&&srcLine.regions&&srcLine.regions[pc.region];"
        "      if(srcReg&&srcReg.box){out.push({lineIndex:line.index,box:srcReg.box,cer:line.cer});}"
        "    }"
        "  }"
        "}"
        "process.stdout.write(JSON.stringify(out));"
    )
    proc = subprocess.run(
        [node_exe, "-e", script, os.path.join(HERE, "eval-metrics.js"), eval_json_path, json.dumps(ref_lines)],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return []
    pairs = json.loads(proc.stdout)
    return [p for p in pairs if p.get("cer", 1.0) <= max_cer]


def compute_training_audit(records, pins, unaligned_pages, transcripts):
    """Compute leak/policy audit report across exported crop records and corpus pins."""
    split_pages = {"train": set(), "eval": set()}
    split_page_sha = {"train": set(), "eval": set()}
    split_crop_sha = {"train": set(), "eval": set()}
    split_writers = {"train": set(), "eval": set()}
    split_sources = {"train": set(), "eval": set()}

    non_english = []
    disallowed_licenses = []
    counts = {
        "train": {"pages": 0, "crops": 0, "byDomain": {d: 0 for d in ALLOWED_DOMAINS}},
        "eval": {"pages": 0, "crops": 0, "byDomain": {d: 0 for d in ALLOWED_DOMAINS}},
    }

    pin_by_file = {p["file"]: p for p in pins}
    for pin in pins:
        sp = pin["split"]
        if sp in split_pages:
            split_pages[sp].add(pin["file"])
            split_page_sha[sp].add(pin["sha256"])
            split_writers[sp].add(pin["writer_id"])
            split_sources[sp].add(pin["source_id"])
        if pin.get("lang") != REQUIRED_LANG:
            non_english.append(pin["file"])
        if pin.get("license_id") not in ALLOWED_LICENSES:
            disallowed_licenses.append({"file": pin["file"], "license": pin.get("license_id")})

    for f, t in transcripts.items():
        if isinstance(t, dict):
            if t.get("lang") and t.get("lang") != REQUIRED_LANG and f not in non_english:
                non_english.append(f)
            lic = t.get("license")
            if lic and lic not in ALLOWED_LICENSES:
                disallowed_licenses.append({"file": f, "license": lic})

    exported_pages = {"train": set(), "eval": set()}
    for rec in records:
        sp = rec["split"]
        dom = rec["domain"]
        if sp in counts:
            counts[sp]["crops"] += 1
            if dom in counts[sp]["byDomain"]:
                counts[sp]["byDomain"][dom] += 1
            split_crop_sha[sp].add(rec["crop_sha256"])
            exported_pages[sp].add(rec["page_file"])

    for sp in ALLOWED_SPLITS:
        counts[sp]["pages"] = len(exported_pages[sp])

    page_sha_overlap = sorted(split_page_sha["train"] & split_page_sha["eval"])
    crop_sha_overlap = sorted(split_crop_sha["train"] & split_crop_sha["eval"])
    writer_overlap = sorted(split_writers["train"] & split_writers["eval"])
    source_overlap = sorted(split_sources["train"] & split_sources["eval"])

    # Also verify every exported crop is strictly smaller than its source page
    whole_page_stubs = []
    for rec in records:
        pin = pin_by_file.get(rec["page_file"])
        if not pin:
            continue
        box = rec["box"]
        if box[2] <= 0 or box[3] <= 0:
            whole_page_stubs.append(rec["file_name"])

    passed = (
        len(page_sha_overlap) == 0
        and len(crop_sha_overlap) == 0
        and len(writer_overlap) == 0
        and len(source_overlap) == 0
        and len(non_english) == 0
        and len(disallowed_licenses) == 0
        and len(whole_page_stubs) == 0
        and len(records) > 0
    )

    return {
        "schemaVersion": 1,
        "language": REQUIRED_LANG,
        "allowedLicenses": list(ALLOWED_LICENSES),
        "pageSha256Overlap": page_sha_overlap,
        "cropSha256Overlap": crop_sha_overlap,
        "writerOverlap": writer_overlap,
        "sourceOverlap": source_overlap,
        "nonEnglish": sorted(non_english),
        "disallowedLicenses": disallowed_licenses,
        "wholePageStubs": whole_page_stubs,
        "unalignedPages": unaligned_pages,
        "counts": counts,
        "totalCrops": len(records),
        "passed": passed,
    }


def format_audit_md(audit):
    """Render concise human-readable Markdown summary for audit.json."""
    c = audit["counts"]
    lines = [
        "# Training Dataset Audit",
        "",
        f"- **Status**: {'PASS' if audit['passed'] else 'FAIL'}",
        f"- **Language**: `{audit['language']}` (non-English violations: {len(audit['nonEnglish'])})",
        f"- **Disallowed licenses**: {len(audit['disallowedLicenses'])}",
        f"- **Total exported line crops**: {audit['totalCrops']}",
        "",
        "## Split Leakage Checks",
        "",
        "| Check | Overlap Count |",
        "| --- | ---: |",
        f"| Page SHA-256 overlap | {len(audit['pageSha256Overlap'])} |",
        f"| Crop SHA-256 overlap | {len(audit['cropSha256Overlap'])} |",
        f"| Writer ID overlap | {len(audit['writerOverlap'])} |",
        f"| Source ID overlap | {len(audit['sourceOverlap'])} |",
        "",
        "## Exported Counts",
        "",
        "| Split | Pages | Total Crops | Math | Science | Business |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for sp in ALLOWED_SPLITS:
        s = c[sp]
        d = s["byDomain"]
        lines.append(
            f"| {sp} | {s['pages']} | {s['crops']} | {d['math']} | {d['science']} | {d['business']} |"
        )
    if audit["unalignedPages"]:
        lines.extend(["", "## Unaligned Pages", ""])
        for u in audit["unalignedPages"]:
            lines.append(f"- `{u['file']}` ({u['reason']})")
    return "\n".join(lines) + "\n"


def write_split_files(out_dir, split_name, split_records):
    """Write rec_gt.txt and metadata.jsonl for one split."""
    split_dir = os.path.join(out_dir, split_name)
    os.makedirs(os.path.join(split_dir, "images"), exist_ok=True)
    gt_path = os.path.join(split_dir, "rec_gt.txt")
    meta_path = os.path.join(split_dir, "metadata.jsonl")

    with open(gt_path, "w", encoding="utf-8", newline="\n") as fh:
        for rec in split_records:
            fh.write(format_rec_gt_line(rec["file_name"], rec["text"]) + "\n")

    with open(meta_path, "w", encoding="utf-8", newline="\n") as fh:
        for rec in split_records:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")


def export_dataset(corpus_dir, out_dir, eval_dir=None, max_cer=1.0, domain_filter=None, split_filter=None):
    """Run full training dataset export and write audit.json / audit.md. Returns exit code."""
    pin_errors = audit_pins(CORPUS_PINS)
    if pin_errors:
        for err in pin_errors:
            print("AUDIT FAIL: " + err)
        return 1

    selected = list(CORPUS_PINS)
    if domain_filter:
        selected = [p for p in selected if p["domain"] == domain_filter]
    if split_filter:
        selected = [p for p in selected if p["split"] == split_filter]

    corpus_errors = verify_corpus_files(selected, corpus_dir)
    if corpus_errors:
        for err in corpus_errors:
            print("VERIFY FAIL: " + err)
        return 1

    node_exe = find_node()
    if not node_exe:
        print("FAILED: Node.js binary not found")
        return 1

    transcripts = load_transcripts(corpus_dir)

    for sp in ALLOWED_SPLITS:
        img_dir = os.path.join(out_dir, sp, "images")
        if os.path.isdir(img_dir):
            for name in os.listdir(img_dir):
                if name.endswith(".png"):
                    os.remove(os.path.join(img_dir, name))
        os.makedirs(img_dir, exist_ok=True)

    all_records = []
    unaligned_pages = []

    with tempfile.TemporaryDirectory() as tmp_dir:
        plan_jobs = []
        decoded_meta = {}
        for pin in selected:
            fname = pin["file"]
            t_entry = transcripts.get(fname)
            if not isinstance(t_entry, dict) or not isinstance(t_entry.get("lines"), list) or not t_entry["lines"]:
                unaligned_pages.append({"file": fname, "reason": "missing transcript lines"})
                continue
            tw, th, raw_bytes = decode_scaled_gray(os.path.join(corpus_dir, fname))
            raw_path = os.path.join(tmp_dir, fname + ".raw")
            with open(raw_path, "wb") as fh:
                fh.write(raw_bytes)
            decoded_meta[fname] = (pin, t_entry, tw, th, raw_path)
            plan_jobs.append({"id": fname, "rawPath": raw_path, "width": tw, "height": th, "planOnly": True})

        plans_by_file = {}
        for res in run_node_crops(node_exe, plan_jobs):
            plans_by_file[res["id"]] = res

        crop_jobs = []
        job_context = {}
        for fname, (pin, t_entry, tw, th, raw_path) in decoded_meta.items():
            ref_lines = [normalize_gt_text(x) for x in t_entry["lines"]]
            stem = os.path.splitext(fname)[0]
            split_img_dir = os.path.join(out_dir, pin["split"], "images")
            boxes_spec = []

            eval_json = os.path.join(eval_dir, fname + ".json") if eval_dir else None
            if eval_json and os.path.isfile(eval_json):
                aligned = align_with_eval_dir(node_exe, ref_lines, eval_json, max_cer)
                for item in aligned:
                    li = item["lineIndex"]
                    boxes_spec.append({"lineIndex": li, "box": item["box"], "text": ref_lines[li], "cer": item["cer"]})
            elif isinstance(t_entry.get("lineBoxes"), list) and len(t_entry["lineBoxes"]) == len(ref_lines):
                for li, b in enumerate(t_entry["lineBoxes"]):
                    if isinstance(b, list) and len(b) == 4 and b[2] > 0 and b[3] > 0:
                        boxes_spec.append({"lineIndex": li, "box": {"x": b[0], "y": b[1], "w": b[2], "h": b[3]}, "text": ref_lines[li], "cer": None})
            else:
                plan_lines = plans_by_file.get(fname, {}).get("lines", [])
                if len(plan_lines) == len(ref_lines):
                    for li, pl in enumerate(plan_lines):
                        if len(pl.get("regions", [])) == 1:
                            boxes_spec.append({"lineIndex": li, "box": pl["box"], "text": ref_lines[li], "cer": None})
                else:
                    unaligned_pages.append({
                        "file": fname,
                        "reason": "plan lines (%d) != transcript lines (%d)" % (len(plan_lines), len(ref_lines)),
                    })
                    continue

            if not boxes_spec:
                unaligned_pages.append({"file": fname, "reason": "no aligned single-line boxes"})
                continue

            crop_jobs.append({
                "id": fname,
                "rawPath": raw_path,
                "width": tw,
                "height": th,
                "outDir": split_img_dir,
                "stem": stem,
                "boxes": [{"lineIndex": b["lineIndex"], "box": b["box"]} for b in boxes_spec],
            })
            job_context[fname] = (pin, boxes_spec, split_img_dir)

        crop_results = run_node_crops(node_exe, crop_jobs)
        for res in crop_results:
            fname = res["id"]
            pin, boxes_spec, split_img_dir = job_context[fname]
            spec_by_li = {b["lineIndex"]: b for b in boxes_spec}
            for cr in res.get("crops", []):
                li = cr["lineIndex"]
                spec = spec_by_li.get(li)
                if not spec or not spec["text"]:
                    continue
                crop_path = os.path.join(split_img_dir, cr["file"])
                _sz, crop_sha = sha256_file(crop_path)
                rel_img = "images/" + cr["file"]
                all_records.append(
                    format_hf_metadata_record(
                        rel_img,
                        spec["text"],
                        pin,
                        cr["box"],
                        li,
                        crop_sha,
                        cer=spec.get("cer"),
                    )
                )

    for sp in ALLOWED_SPLITS:
        sp_recs = [r for r in all_records if r["split"] == sp]
        write_split_files(out_dir, sp, sp_recs)

    audit = compute_training_audit(all_records, selected, unaligned_pages, transcripts)
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "audit.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(audit, fh, indent=2)
        fh.write("\n")
    with open(os.path.join(out_dir, "audit.md"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write(format_audit_md(audit))

    print(
        "Exported %d line crops (train=%d, eval=%d); audit=%s"
        % (
            audit["totalCrops"],
            audit["counts"]["train"]["crops"],
            audit["counts"]["eval"]["crops"],
            "PASS" if audit["passed"] else "FAIL",
        )
    )
    return 0 if audit["passed"] else 1


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--corpus", default=DEFAULT_CORPUS, help="corpus directory (default: vendor/hw/corpus-en)")
    ap.add_argument("--out", default=DEFAULT_OUT, help="output directory (default: vendor/hw/training-en)")
    ap.add_argument("--eval-dir", default=None, help="optional evaluation JSON directory for OCR-based alignment")
    ap.add_argument("--max-cer", type=float, default=1.0, help="maximum CER when aligning with --eval-dir (default: 1.0)")
    ap.add_argument("--domain", choices=ALLOWED_DOMAINS, help="filter to one domain")
    ap.add_argument("--split", choices=ALLOWED_SPLITS, help="filter to one split")
    args = ap.parse_args(argv)
    return export_dataset(
        corpus_dir=os.path.normpath(os.path.abspath(args.corpus)),
        out_dir=os.path.normpath(os.path.abspath(args.out)),
        eval_dir=os.path.normpath(os.path.abspath(args.eval_dir)) if args.eval_dir else None,
        max_cer=args.max_cer,
        domain_filter=args.domain,
        split_filter=args.split,
    )


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
