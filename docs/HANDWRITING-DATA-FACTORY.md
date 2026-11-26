# Handwriting Data Factory & Evaluation Pipeline

The handwriting data factory (`tools/hw-factory.py`) builds, audits, evaluates, and gates the English handwriting corpus and recognition pipeline using standard-library Python 3.12 and Node.js. All fetched images, line crops, evaluation logs, and release scorecards live under git-ignored `vendor/hw/`.

## 1. Six-Stage Pipeline

| Stage | Script | Purpose | Outputs |
| ----- | ------ | ------- | ------- |
| 1. Pin & policy audit | `tools/hw_corpus_pins.py` | Verify URLs, hosts, licenses, language, byte sizes, SHA-256 pins, and `train`/`eval` disjointness | Exit non-zero on any policy error |
| 2. Corpus fetch / verify | `tools/fetch-hw-corpus.py` | Fail-closed HTTPS download or offline `--verify-only` check against pinned SHA-256 and byte counts | `vendor/hw/corpus-en/` (`MANIFEST.json`, `SOURCES.md`, `TRANSCRIPTS.json`, images) |
| 3. Training dataset export | `tools/export-hw-training.py`, `tools/hw_training_audit.py`, `tools/export-hw-crops.js` | Deterministic line/region cropping via `hwPagePrep` + `hwUpright` and leakage audit | `vendor/hw/training-en/` (`train/`, `eval/`, `audit.json`, `audit.md`) |
| 4. Browser OCR evaluation | `tools/eval-handwriting.js` | Headless Edge/Chrome evaluation through the real PDF.js + Web Worker + PP-OCRv5 pipeline | `vendor/hw/eval-out/` (`<file>.json`, `summary.json`, `summary.md`) |
| 5. Unit & contract suite | `check-contracts.js`, `sync-manifest.js --check`, `verify_suite.py`, fixtures | Verify module graph, manifest sync, and deterministic test fixtures (optional `--full-checks` runs `tools/check-all.py`) | Console summary & exit code |
| 6. Release scorecard & gate | `tools/hw-factory.py`, `tools/hw_factory_report.py` | Compare evaluation metrics and training audit against regression thresholds and optional baseline | `vendor/hw/factory-out/factory-scorecard.json` & `.md` |

## 2. Corpus Policy Rules

- **Permissive license allowlist:** `PD`, `Public Domain Mark 1.0`, `CC0-1.0`, `CC-BY-4.0`, `CC-BY-3.0`, `MIT`, `Apache-2.0`, `BSD-3-Clause`. Non-commercial (`CC BY-NC*`), no-derivatives (`ND`), copyleft (`GPL*`), and unverified licenses are rejected.
- **HTTPS & host allowlist:** Initial URLs and all HTTP redirects are restricted to `https://` on allowlisted hosts (`iiif.archive.org`, `archive.org`, `upload.wikimedia.org`, and `.archive.org` / `.wikimedia.org` subdomains).
- **English-only:** Every pinned entry must specify `lang = "en"`.
- **Train / eval disjointness:** `train` and `eval` splits must share zero `writer_id`, `source_id`, `file`, page SHA-256, or exported crop SHA-256 values, both globally and within each domain (`Math`, `Science`, `Business`).
- **Domain & split scoring (`tools/eval-score.js`, `tools/eval-report.js`):**
  - `categoryOf(file)` keeps the original style categories (`Neat`, `Average`, `Messy`, `Digital`, `Printed`, `Synthetic`, `Other`) unchanged.
  - `resolveCategory(file, meta)` adds `DOMAIN_CATEGORIES` (`Math`, `Science`, `Business`) from `TRANSCRIPTS.json` / `SPLITS.json` metadata or explicit filename domain inference, while counting domain pages under `real` (never mixed with `synthetic`).
  - `groupSummary` and `splitTable` emit `bySplit` (`train`, `eval`) and `byCategorySplit` (`Math:train`, `Math:eval`, etc.) whenever pages carry split metadata.

## 3. Training Export Format (`vendor/hw/training-en/`)

- **Line crop PNGs:** 8-bit grayscale line crops produced deterministically from page renders using `src/hw/upright.js` and `src/hw/page-prep.js` (`train/images/<stem>_l<NN>.png`, `eval/images/<stem>_l<NN>.png`). Unaligned pages are logged in `audit.json` (`unalignedPages`) and never written as whole-page stubs.
- **PaddleOCR recognition format:** `train/rec_gt.txt` and `eval/rec_gt.txt`, UTF-8 tab-separated lines (`images/<crop>.png\t<single-line-text>`).
- **Hugging Face / TrOCR format:** `train/metadata.jsonl` and `eval/metadata.jsonl`, one JSON object per line with `file_name`, `text`, `domain`, `split`, `page_file`, `writer_id`, `source_id`, `license`, `box`, `line_index`, and `crop_sha256`.
- **Leakage & provenance audit:** `audit.json` and `audit.md` record `pageSha256Overlap`, `cropSha256Overlap`, `writerOverlap`, `sourceOverlap`, `nonEnglish`, `disallowedLicenses`, per-domain/per-split counts, `unalignedPages`, and `passed`.

## 4. Regression Gate Thresholds

When `--baseline=<path>` is provided (without `--update-baseline`), Stage 6 fails closed if any of these checks fail:

- `errors == 0` across all evaluated pages and `audit.passed == true` (when `audit.json` is present).
- All executed Stage 5 unit and contract checks exit `0`.
- Held-out `eval` split (when present in both current summary and baseline):
  - `eval.all.cer <= baseline + 0.005`
  - `eval.kept.cer <= baseline + 0.005`
  - `eval.all.wer <= baseline + 0.01`
  - `eval.kept.coverage >= baseline - 0.01`
- Overall `real` pages: `real.all.cer <= baseline + 0.005`.
- Every baseline category in `Neat`, `Average`, `Messy`, `Digital`, `Printed`, `Synthetic`, `Math`, `Science`, `Business`: still present, `errors == 0`, and `cat.all.cer <= baseline + 0.01`.

`--update-baseline` writes the baseline JSON only after all non-baseline gates pass.

## 5. CLI Usage

```sh
# Print the 6-stage plan without modifying files or touching the network
python tools/hw-factory.py --dry-run

# Offline verification (pin policy, corpus hashes if present, unit/contract suite, scorecard)
python tools/hw-factory.py --verify

# Fetch pinned corpus, export line crops, evaluate in headless browser, and gate against baseline
python tools/hw-factory.py --fetch --export-train --eval --baseline=vendor/hw/factory-out/baseline.json

# Evaluate only the train or eval split, or re-score existing eval JSONs without launching a browser
python tools/hw-factory.py --eval --split=train
python tools/hw-factory.py --skip-browser --score-only --baseline=vendor/hw/factory-out/baseline.json

# Update baseline only when zero errors, clean audit, and passing unit suite hold
python tools/hw-factory.py --skip-browser --score-only --baseline=vendor/hw/factory-out/baseline.json --update-baseline

# Include full repository checks (tools/check-all.py --skip-e2e)
python tools/hw-factory.py --verify --full-checks
```
