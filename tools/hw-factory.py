#!/usr/bin/env python3
"""
Handwriting Data Factory pipeline CLI for PDF Study Suite.

Orchestrates the 6-stage offline handwriting corpus, training export, browser OCR evaluation,
deterministic unit/contract suite, and release scorecard + baseline regression gate:
  1. Pin & policy audit (tools/hw_corpus_pins.py)
  2. Corpus fetch / integrity check (tools/fetch-hw-corpus.py -> vendor/hw/corpus-en/)
  3. Training dataset export & disjointness audit (tools/export-hw-training.py -> vendor/hw/training-en/)
  4. Real browser OCR evaluation (tools/eval-handwriting.js -> vendor/hw/eval-out/)
  5. Deterministic unit & contract suite (check-contracts.js, sync-manifest.js, verify_suite.py, fixtures)
  6. Release scorecard & baseline regression gate (vendor/hw/factory-out/factory-scorecard.{json,md})

Stdlib-only Python 3.12 + Node.js (via tests/verify_manifest.py).
"""
import argparse
import importlib.util
import json
import os
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CORPUS = os.path.join(ROOT, "vendor", "hw", "corpus-en")
DEFAULT_TRAIN_OUT = os.path.join(ROOT, "vendor", "hw", "training-en")
DEFAULT_EVAL_OUT = os.path.join(ROOT, "vendor", "hw", "eval-out")
DEFAULT_FACTORY_OUT = os.path.join(ROOT, "vendor", "hw", "factory-out")
DEFAULT_JSON_OUT = os.path.join(DEFAULT_FACTORY_OUT, "factory-scorecard.json")
DEFAULT_MD_OUT = os.path.join(DEFAULT_FACTORY_OUT, "factory-scorecard.md")
DEFAULT_BASELINE = os.path.join(DEFAULT_FACTORY_OUT, "baseline.json")

EPS = 1e-9
GATE_CATEGORIES = ("Neat", "Average", "Messy", "Digital", "Printed", "Synthetic", "Math", "Science", "Business")
EVAL_ALL_CER_DELTA = 0.005
EVAL_KEPT_CER_DELTA = 0.005
EVAL_ALL_WER_DELTA = 0.01
EVAL_KEPT_COV_DROP = 0.01
REAL_ALL_CER_DELTA = 0.005
CAT_ALL_CER_DELTA = 0.01

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")


def _load_module(name: str, path: str):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load module: {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_VM = _load_module("verify_manifest", os.path.join(ROOT, "tests", "verify_manifest.py"))
find_node = _VM.find_node
PPOCR_FILES = _VM.PPOCR_FILES
NODE_FIXTURES = _VM.NODE_FIXTURES


def _rel(path: str) -> str:
    try:
        return os.path.relpath(path, ROOT).replace("\\", "/")
    except ValueError:
        return path.replace("\\", "/")


def _read_json(path: str):
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def _write_json(path: str, data) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2)


def _step_record(name: str, status: str, seconds: float, detail: str, cmd: str = "", returncode: int = 0) -> dict:
    return {
        "name": name,
        "status": status,
        "seconds": round(seconds, 2),
        "detail": detail,
        "cmd": cmd,
        "returncode": returncode,
    }


def _run_cmd(name: str, cmd: list[str], timeout: int = 900) -> dict:
    t0 = time.monotonic()
    proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    dt = time.monotonic() - t0
    lines = [l.strip() for l in (proc.stdout + "\n" + proc.stderr).splitlines() if l.strip()]
    detail = lines[-1][:120] if lines else f"exit {proc.returncode}"
    for cand in reversed(lines):
        if cand.startswith(("[OK]", "ALL VERIFICATION", "TOTAL", "Written:", "handwriting_eval_fixtures", "hw_factory_fixtures", "hw_corpus_pins")):
            detail = cand[:120]
            break
    rec = _step_record(name, "PASS" if proc.returncode == 0 else "FAIL", dt, detail, " ".join(cmd), proc.returncode)
    rec["output"] = (proc.stdout + "\n" + proc.stderr).strip()[-3000:]
    return rec


def _missing_ppocr() -> list[str]:
    base = os.path.join(ROOT, "vendor", "hw")
    return [rel for rel in PPOCR_FILES if not os.path.exists(os.path.join(base, *rel.split("/")))]


def _has_eval_jsons(out_dir: str) -> bool:
    if not os.path.isdir(out_dir):
        return False
    return any(f.lower().endswith((".jpg.json", ".jpeg.json", ".png.json")) for f in os.listdir(out_dir))


def run_stage_pins(strict: bool) -> dict:
    """Stage 1: Run corpus pin & policy audit when tools/hw_corpus_pins.py is present."""
    pins_path = os.path.join(ROOT, "tools", "hw_corpus_pins.py")
    if not os.path.exists(pins_path):
        if strict:
            return _step_record("pins_audit", "FAIL", 0.0, "tools/hw_corpus_pins.py not found (required for --fetch/--eval)", returncode=1)
        return _step_record("pins_audit", "SKIP", 0.0, "tools/hw_corpus_pins.py not present")
    t0 = time.monotonic()
    try:
        mod = _load_module("hw_corpus_pins", pins_path)
        audit_fn = getattr(mod, "audit_pins", None)
        if audit_fn is None:
            return _step_record("pins_audit", "FAIL", time.monotonic() - t0, "audit_pins() missing in tools/hw_corpus_pins.py", returncode=1)
        errors = audit_fn()
        dt = time.monotonic() - t0
        if errors:
            return _step_record("pins_audit", "FAIL", dt, f"{len(errors)} pin policy error(s): {errors[0]}", returncode=1)
        pins = getattr(mod, "CORPUS_PINS", ())
        return _step_record("pins_audit", "PASS", dt, f"{len(pins)} pinned corpus records verified")
    except Exception as exc:
        return _step_record("pins_audit", "FAIL", time.monotonic() - t0, str(exc), returncode=1)


def run_stage_corpus(args, corpus_dir: str) -> dict:
    """Stage 2: Fetch or verify corpus under vendor/hw/corpus-en/."""
    fetch_script = os.path.join(ROOT, "tools", "fetch-hw-corpus.py")
    if args.fetch:
        if not os.path.exists(fetch_script):
            return _step_record("corpus_fetch", "FAIL", 0.0, "tools/fetch-hw-corpus.py not found", returncode=1)
        return _run_cmd("corpus_fetch", [sys.executable, fetch_script], timeout=600)

    transcripts_ok = os.path.exists(os.path.join(corpus_dir, "TRANSCRIPTS.json"))
    if not os.path.isdir(corpus_dir) or not transcripts_ok:
        if args.eval and not args.score_only and not args.skip_browser:
            return _step_record("corpus_verify", "FAIL", 0.0, f"Corpus not fetched at {_rel(corpus_dir)}; run with --fetch first", returncode=1)
        if args.export_train:
            return _step_record("corpus_verify", "FAIL", 0.0, f"Corpus not fetched at {_rel(corpus_dir)}; run with --fetch first", returncode=1)
        return _step_record("corpus_verify", "SKIP", 0.0, f"corpus not fetched ({_rel(corpus_dir)})")

    if not os.path.exists(fetch_script):
        return _step_record("corpus_verify", "PASS", 0.0, f"TRANSCRIPTS.json present at {_rel(corpus_dir)}")
    return _run_cmd("corpus_verify", [sys.executable, fetch_script, "--verify-only"], timeout=300)


def run_stage_export(args, corpus_dir: str, train_dir: str) -> tuple[dict, dict | None]:
    """Stage 3: Export line crops + PaddleOCR/TrOCR datasets and verify audit.json."""
    export_script = os.path.join(ROOT, "tools", "export-hw-training.py")
    audit_path = args.audit or os.path.join(train_dir, "audit.json")
    if not os.path.exists(export_script):
        if args.export_train:
            return _step_record("export_train", "FAIL", 0.0, "tools/export-hw-training.py not found", returncode=1), None
        if os.path.exists(audit_path):
            audit = _read_json(audit_path)
            ok = bool(audit.get("passed"))
            return _step_record("export_train", "PASS" if ok else "FAIL", 0.0, f"loaded existing {_rel(audit_path)}", returncode=0 if ok else 1), audit
        return _step_record("export_train", "SKIP", 0.0, "tools/export-hw-training.py not present"), None

    if args.score_only and not args.export_train:
        if os.path.exists(audit_path):
            audit = _read_json(audit_path)
            ok = bool(audit.get("passed"))
            return _step_record("export_train", "PASS" if ok else "FAIL", 0.0, f"loaded existing {_rel(audit_path)}", returncode=0 if ok else 1), audit
        return _step_record("export_train", "SKIP", 0.0, "skipped in --score-only mode"), None

    if not os.path.exists(os.path.join(corpus_dir, "TRANSCRIPTS.json")):
        if args.export_train:
            return _step_record("export_train", "FAIL", 0.0, f"Corpus not ready at {_rel(corpus_dir)}", returncode=1), None
        return _step_record("export_train", "SKIP", 0.0, f"corpus not fetched ({_rel(corpus_dir)})"), None

    res = _run_cmd("export_train", [sys.executable, export_script], timeout=600)
    audit = _read_json(audit_path) if os.path.exists(audit_path) else None
    if res["returncode"] == 0 and audit is not None and not audit.get("passed"):
        res["status"] = "FAIL"
        res["returncode"] = 1
        res["detail"] = f"training audit failed ({_rel(audit_path)})"
    return res, audit


def run_stage_eval(args, node: str, corpus_dir: str, out_dir: str) -> tuple[dict, dict | None]:
    """Stage 4: Run or re-score browser OCR evaluation via tools/eval-handwriting.js."""
    summary_path = os.path.join(out_dir, "summary.json")
    transcripts_ok = os.path.exists(os.path.join(corpus_dir, "TRANSCRIPTS.json"))
    eval_script = os.path.join(ROOT, "tools", "eval-handwriting.js")

    if args.skip_browser and not args.score_only:
        if os.path.exists(summary_path):
            return _step_record("eval_ocr", "PASS", 0.0, f"loaded existing {_rel(summary_path)}"), _read_json(summary_path)
        if transcripts_ok and _has_eval_jsons(out_dir):
            cmd = [node, eval_script, corpus_dir, f"--out={out_dir}", "--score-only"]
            if args.split:
                cmd.append(f"--split={args.split}")
            res = _run_cmd("eval_ocr", cmd, timeout=300)
            summary = _read_json(summary_path) if res["returncode"] == 0 and os.path.exists(summary_path) else None
            return res, summary
        return _step_record("eval_ocr", "SKIP", 0.0, "--skip-browser with no existing eval results"), None

    if args.score_only:
        if transcripts_ok and _has_eval_jsons(out_dir):
            cmd = [node, eval_script, corpus_dir, f"--out={out_dir}", "--score-only"]
            if args.split:
                cmd.append(f"--split={args.split}")
            res = _run_cmd("eval_ocr", cmd, timeout=300)
            summary = _read_json(summary_path) if res["returncode"] == 0 and os.path.exists(summary_path) else None
            return res, summary
        if os.path.exists(summary_path):
            return _step_record("eval_ocr", "PASS", 0.0, f"loaded existing {_rel(summary_path)}"), _read_json(summary_path)
        return _step_record("eval_ocr", "SKIP", 0.0, f"no eval results in {_rel(out_dir)}"), None

    if not args.eval and args.verify:
        if os.path.exists(summary_path):
            return _step_record("eval_ocr", "PASS", 0.0, f"loaded existing {_rel(summary_path)}"), _read_json(summary_path)
        return _step_record("eval_ocr", "SKIP", 0.0, "browser OCR skipped in --verify mode"), None

    if not transcripts_ok:
        return _step_record("eval_ocr", "FAIL", 0.0, f"TRANSCRIPTS.json missing in {_rel(corpus_dir)}; run --fetch first", returncode=1), None

    missing_models = _missing_ppocr()
    if missing_models:
        return _step_record(
            "eval_ocr",
            "FAIL",
            0.0,
            f"Missing PP-OCR files ({missing_models[0]}); run: python tools/fetch-handwriting-model.py --ppocr-only",
            returncode=1,
        ), None

    cmd = [node, eval_script, corpus_dir, f"--out={out_dir}"]
    if args.split:
        cmd.append(f"--split={args.split}")
    res = _run_cmd("eval_ocr", cmd, timeout=1800)
    summary = _read_json(summary_path) if res["returncode"] == 0 and os.path.exists(summary_path) else None
    return res, summary


def run_stage_checks(args, node: str) -> list[dict]:
    """Stage 5: Deterministic unit, fixture, and static contract suite."""
    if args.skip_checks:
        return [_step_record("unit_suite", "SKIP", 0.0, "skipped via --skip-checks")]

    results = [
        _run_cmd("check_contracts", [node, os.path.join(ROOT, "tools", "check-contracts.js")], timeout=120),
        _run_cmd("sync_manifest", [node, os.path.join(ROOT, "tools", "sync-manifest.js"), "--check"], timeout=120),
        _run_cmd("verify_suite", [sys.executable, os.path.join(ROOT, "tests", "verify_suite.py")], timeout=600),
    ]
    for fx in ("hw_corpus_fixtures.js", "hw_factory_fixtures.js"):
        fx_path = os.path.join(ROOT, "tests", fx)
        if os.path.exists(fx_path) and fx not in NODE_FIXTURES:
            results.append(_run_cmd(fx.replace(".js", ""), [node, fx_path], timeout=120))

    if args.full_checks:
        cmd = [sys.executable, os.path.join(ROOT, "tools", "check-all.py")]
        if not args.e2e:
            cmd.append("--skip-e2e")
        results.append(_run_cmd("check_all", cmd, timeout=900))
    return results


def _num(obj, *keys):
    cur = obj
    for k in keys:
        if not isinstance(cur, dict) or k not in cur:
            return None
        cur = cur[k]
    return cur if isinstance(cur, (int, float)) and not isinstance(cur, bool) else None


def evaluate_gate(summary: dict | None, baseline: dict | None, audit: dict | None, step_results: list[dict], check_baseline: bool) -> dict:
    """Evaluate release & regression gate rules against summary, audit, and optional baseline."""
    failures: list[str] = []
    checks: list[dict] = []

    def record(name: str, ok: bool, detail: str) -> None:
        checks.append({"name": name, "passed": ok, "detail": detail})
        if not ok:
            failures.append(f"{name}: {detail}")

    for s in step_results:
        if s["status"] == "FAIL":
            record(f"step:{s['name']}", False, s["detail"])

    if audit is not None:
        record("audit:passed", bool(audit.get("passed")), f"passed={audit.get('passed')}")
        for key in ("pageSha256Overlap", "cropSha256Overlap", "writerOverlap", "sourceOverlap", "nonEnglish", "disallowedLicenses"):
            if key in audit:
                val = audit[key] or []
                record(f"audit:{key}", len(val) == 0, f"count={len(val)}")

    if summary is not None:
        groups = summary.get("groups") or {}
        real_err = _num(groups, "real", "errors") or 0
        synth_err = _num(groups, "synthetic", "errors") or 0
        page_err = sum(1 for p in (summary.get("pages") or []) if p.get("error"))
        total_err = max(real_err + synth_err, page_err)
        record("eval:zero_errors", total_err == 0, f"errors={total_err}")

    if check_baseline:
        if baseline is None:
            record("baseline:present", False, "baseline file missing or unreadable")
        elif summary is None:
            record("baseline:summary_present", False, "evaluation summary missing for baseline comparison")
        else:
            sg = summary.get("groups") or {}
            bg = baseline.get("groups") or {}

            def check_upper(name: str, cur, base, delta: float) -> None:
                if cur is None or base is None:
                    return
                limit = base + delta
                ok = cur <= limit + EPS
                record(name, ok, f"{cur:.4f} vs base {base:.4f} (limit {limit:.4f})")

            def check_lower(name: str, cur, base, drop: float) -> None:
                if cur is None or base is None:
                    return
                limit = base - drop
                ok = cur >= limit - EPS
                record(name, ok, f"{cur:.4f} vs base {base:.4f} (floor {limit:.4f})")

            eval_cur = (sg.get("bySplit") or {}).get("eval")
            eval_base = (bg.get("bySplit") or {}).get("eval")
            if eval_base is not None:
                if eval_cur is None:
                    record("eval_split:present", False, "held-out eval split missing from current summary")
                else:
                    check_upper("eval.all.cer", _num(eval_cur, "all", "cer"), _num(eval_base, "all", "cer"), EVAL_ALL_CER_DELTA)
                    check_upper("eval.kept.cer", _num(eval_cur, "kept", "cer"), _num(eval_base, "kept", "cer"), EVAL_KEPT_CER_DELTA)
                    check_upper("eval.all.wer", _num(eval_cur, "all", "wer"), _num(eval_base, "all", "wer"), EVAL_ALL_WER_DELTA)
                    check_lower("eval.kept.coverage", _num(eval_cur, "kept", "coverage"), _num(eval_base, "kept", "coverage"), EVAL_KEPT_COV_DROP)

            check_upper("real.all.cer", _num(sg, "real", "all", "cer"), _num(bg, "real", "all", "cer"), REAL_ALL_CER_DELTA)

            cur_cats = sg.get("byCategory") or {}
            base_cats = bg.get("byCategory") or {}
            for cat in GATE_CATEGORIES:
                if cat not in base_cats:
                    continue
                if cat not in cur_cats:
                    record(f"cat.{cat}:present", False, "category present in baseline is missing in current summary")
                    continue
                cerr = _num(cur_cats[cat], "errors") or 0
                record(f"cat.{cat}.errors", cerr == 0, f"errors={cerr}")
                check_upper(f"cat.{cat}.all.cer", _num(cur_cats[cat], "all", "cer"), _num(base_cats[cat], "all", "cer"), CAT_ALL_CER_DELTA)

    return {"passed": len(failures) == 0, "failures": failures, "checks": checks}


def _pct(val) -> str:
    return f"{val * 100:.1f}%" if isinstance(val, (int, float)) else "-"


def format_scorecard_md(scorecard: dict) -> str:
    lines = [
        "# Handwriting Data Factory Scorecard",
        "",
        f"Verdict: **{'PASS' if scorecard['passed'] else 'FAIL'}**",
        "",
        "## Pipeline stages",
        "",
        "| STEP | STATUS | TIME | DETAIL |",
        "| --- | --- | --- | --- |",
    ]
    for s in scorecard["steps"]:
        detail = str(s.get("detail", "")).replace("|", "\\|").replace("\n", " ")
        lines.append(f"| {s['name']} | {s['status']} | {s['seconds']:.2f}s | {detail} |")

    summary = scorecard.get("summary")
    if summary and isinstance(summary.get("groups"), dict):
        groups = summary["groups"]
        rows: list[tuple[str, dict]] = []
        for split_name, g in (groups.get("bySplit") or {}).items():
            rows.append((f"split:{split_name}", g))
        for cat_name, g in (groups.get("byCategory") or {}).items():
            rows.append((cat_name, g))
        if (groups.get("real") or {}).get("pages"):
            rows.append(("**Real**", groups["real"]))
        if (groups.get("synthetic") or {}).get("pages"):
            rows.append(("**Synthetic**", groups["synthetic"]))
        if rows:
            lines.extend([
                "",
                "## Evaluation summary",
                "",
                "| Group | Pages | Errors | CER | WER | Kept CER | Kept coverage |",
                "| --- | --- | --- | --- | --- | --- | --- |",
            ])
            for label, g in rows:
                a = g.get("all") or {}
                k = g.get("kept") or {}
                lines.append(
                    f"| {label} | {g.get('pages', 0)} | {g.get('errors', 0)} | {_pct(a.get('cer'))} | {_pct(a.get('wer'))} | {_pct(k.get('cer'))} | {_pct(k.get('coverage'))} |"
                )

    audit = scorecard.get("audit")
    if audit is not None:
        lines.extend([
            "",
            "## Training dataset audit",
            "",
            f"- Passed: `{audit.get('passed')}`",
            f"- Train samples: `{audit.get('trainCount', '-')}`, Eval samples: `{audit.get('evalCount', '-')}`",
            f"- Page SHA-256 overlaps: `{len(audit.get('pageSha256Overlap') or [])}`, Writer overlaps: `{len(audit.get('writerOverlap') or [])}`",
        ])

    gate = scorecard["gate"]
    if gate["checks"]:
        lines.extend([
            "",
            "## Release & regression gate",
            "",
            "| Check | Result | Detail |",
            "| --- | --- | --- |",
        ])
        for c in gate["checks"]:
            res = "PASS" if c["passed"] else "FAIL"
            detail = str(c["detail"]).replace("|", "\\|")
            lines.append(f"| {c['name']} | {res} | {detail} |")

    return "\n".join(lines) + "\n"


def print_dry_run(args, corpus_dir: str, train_dir: str, out_dir: str, json_out: str, md_out: str) -> int:
    pins_ok = os.path.exists(os.path.join(ROOT, "tools", "hw_corpus_pins.py"))
    fetch_ok = os.path.exists(os.path.join(ROOT, "tools", "fetch-hw-corpus.py"))
    export_ok = os.path.exists(os.path.join(ROOT, "tools", "export-hw-training.py"))
    corpus_ok = os.path.exists(os.path.join(corpus_dir, "TRANSCRIPTS.json"))
    missing_models = _missing_ppocr()

    plan = [
        ("1. pins_audit", "run" if pins_ok else "skip", "tools/hw_corpus_pins.py" if pins_ok else "not yet present"),
        ("2. corpus", "fetch" if args.fetch else ("verify-only" if fetch_ok and corpus_ok else "skip"), _rel(corpus_dir)),
        ("3. export_train", "run" if export_ok and (args.export_train or corpus_ok) else "skip", _rel(train_dir)),
        ("4. eval_ocr", "skip" if args.skip_browser else ("score-only" if args.score_only else ("run" if corpus_ok and not missing_models else "needs fetch/models")), _rel(out_dir)),
        ("5. unit_suite", "skip" if args.skip_checks else ("full" if args.full_checks else "standard"), "check-contracts + sync-manifest + verify_suite"),
        ("6. scorecard", "update-baseline" if args.update_baseline else ("gate" if args.baseline else "write"), f"{_rel(json_out)}, {_rel(md_out)}"),
    ]
    print(f"{'STAGE':16s} {'ACTION':16s} DETAIL")
    print("-" * 72)
    for stage, action, detail in plan:
        print(f"{stage:16s} {action:16s} {detail}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="Handwriting Data Factory 6-stage pipeline and regression gate")
    ap.add_argument("--dry-run", action="store_true", help="Print planned stages and exit without writing files")
    ap.add_argument("--verify", action="store_true", help="Run offline verification (skip browser OCR)")
    ap.add_argument("--fetch", action="store_true", help="Fetch pinned corpus in Stage 2 instead of --verify-only")
    ap.add_argument("--export-train", action="store_true", help="Run Stage 3 training dataset export")
    ap.add_argument("--eval", action="store_true", help="Run Stage 4 real browser OCR evaluation")
    ap.add_argument("--skip-browser", action="store_true", help="Do not launch browser in Stage 4")
    ap.add_argument("--score-only", action="store_true", help="Re-score existing Stage 4 JSON files without browser")
    ap.add_argument("--split", choices=("train", "eval"), default="", help="Filter Stage 4 evaluation to train or eval split")
    ap.add_argument("--corpus", default=DEFAULT_CORPUS, help="Corpus directory (default: vendor/hw/corpus-en)")
    ap.add_argument("--train-out", default=DEFAULT_TRAIN_OUT, help="Training export directory (default: vendor/hw/training-en)")
    ap.add_argument("--out", default=DEFAULT_EVAL_OUT, help="Evaluation output directory (default: vendor/hw/eval-out)")
    ap.add_argument("--audit", default="", help="Optional path to training audit.json")
    ap.add_argument("--baseline", default="", help="Baseline summary JSON for regression gate or --update-baseline target")
    ap.add_argument("--update-baseline", action="store_true", help="Write baseline JSON when all non-baseline gates pass")
    ap.add_argument("--full-checks", action="store_true", help="Run python tools/check-all.py in Stage 5")
    ap.add_argument("--e2e", action="store_true", help="Include UI E2E when --full-checks is enabled")
    ap.add_argument("--skip-checks", action="store_true", help="Skip Stage 5 unit/contract suite")
    ap.add_argument("--json-out", default=DEFAULT_JSON_OUT, help="Scorecard JSON output path")
    ap.add_argument("--md-out", default=DEFAULT_MD_OUT, help="Scorecard Markdown output path")
    return ap


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    corpus_dir = os.path.abspath(args.corpus)
    train_dir = os.path.abspath(args.train_out)
    out_dir = os.path.abspath(args.out)
    json_out = os.path.abspath(args.json_out)
    md_out = os.path.abspath(args.md_out)

    if args.dry_run:
        return print_dry_run(args, corpus_dir, train_dir, out_dir, json_out, md_out)

    node = find_node()
    if not node:
        print("FAIL: Node.js binary not found", file=sys.stderr)
        return 2

    strict_pins = bool(args.fetch or (args.eval and not args.skip_browser and not args.score_only))
    steps: list[dict] = []

    steps.append(run_stage_pins(strict_pins))
    steps.append(run_stage_corpus(args, corpus_dir))
    export_step, audit = run_stage_export(args, corpus_dir, train_dir)
    steps.append(export_step)
    eval_step, summary = run_stage_eval(args, node, corpus_dir, out_dir)
    steps.append(eval_step)
    steps.extend(run_stage_checks(args, node))

    baseline_path = os.path.abspath(args.baseline) if args.baseline else ""
    check_baseline = bool(baseline_path and not args.update_baseline)
    baseline = None
    if check_baseline and os.path.exists(baseline_path):
        baseline = _read_json(baseline_path)

    gate = evaluate_gate(summary, baseline, audit, steps, check_baseline)
    passed = gate["passed"]
    if args.update_baseline:
        if summary is None:
            passed = False
            gate["passed"] = False
            gate["failures"].append("update-baseline: evaluation summary missing")
            gate["checks"].append({"name": "update-baseline", "passed": False, "detail": "evaluation summary missing"})
        elif passed:
            target = baseline_path or DEFAULT_BASELINE
            _write_json(target, summary)
            gate["checks"].append({"name": "update-baseline", "passed": True, "detail": f"wrote {_rel(target)}"})
        else:
            gate["checks"].append({"name": "update-baseline", "passed": False, "detail": "refused: non-baseline gates failed"})

    scorecard = {
        "passed": passed,
        "steps": [{k: v for k, v in s.items() if k != "output"} for s in steps],
        "gate": gate,
        "audit": audit,
        "summary": summary,
    }
    _write_json(json_out, scorecard)
    os.makedirs(os.path.dirname(md_out), exist_ok=True)
    with open(md_out, "w", encoding="utf-8") as fh:
        fh.write(format_scorecard_md(scorecard))

    print("\n" + "=" * 78)
    print(f"{'STEP':18s} {'STATUS':8s} {'TIME':8s} DETAIL")
    print("-" * 78)
    for s in steps:
        print(f"{s['name']:18s} {s['status']:8s} {s['seconds']:6.2f}s  {s['detail'][:44]}")
    print("=" * 78)
    if not passed:
        print("FAILURES:")
        for f in gate["failures"]:
            print(f"  - {f}")
    print(f"Written: {_rel(json_out)}, {_rel(md_out)}")
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
