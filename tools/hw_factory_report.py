#!/usr/bin/env python3
"""Regression gate evaluation and Markdown scorecard formatting for tools/hw-factory.py."""

EPS = 1e-9
GATE_CATEGORIES = ("Neat", "Average", "Messy", "Digital", "Printed", "Synthetic", "Math", "Science", "Business")
EVAL_ALL_CER_DELTA = 0.005
EVAL_KEPT_CER_DELTA = 0.005
EVAL_ALL_WER_DELTA = 0.01
EVAL_KEPT_COV_DROP = 0.01
REAL_ALL_CER_DELTA = 0.005
CAT_ALL_CER_DELTA = 0.01


def _num(obj, *keys):
    cur = obj
    for k in keys:
        if not isinstance(cur, dict) or k not in cur:
            return None
        cur = cur[k]
    return cur if isinstance(cur, (int, float)) and not isinstance(cur, bool) else None


def _pct(val) -> str:
    return f"{val * 100:.1f}%" if isinstance(val, (int, float)) else "-"


def evaluate_gate(
    summary: dict | None,
    baseline: dict | None,
    audit: dict | None,
    step_results: list[dict],
    check_baseline: bool,
) -> dict:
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


def format_scorecard_md(scorecard: dict) -> str:
    """Render a Markdown release scorecard from the structured factory run output."""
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
