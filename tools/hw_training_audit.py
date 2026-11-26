#!/usr/bin/env python3
"""Pure formatting, serialization, and split-leakage audit helpers for training datasets."""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from hw_corpus_pins import (
    ALLOWED_DOMAINS,
    ALLOWED_LICENSES,
    ALLOWED_SPLITS,
    REQUIRED_LANG,
)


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
