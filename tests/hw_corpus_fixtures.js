/**
 * Deterministic offline unit fixtures for the handwriting corpus pins, policy audit,
 * TRANSCRIPTS.json schema, line-crop PNG generation, and PaddleOCR / HF JSONL export.
 * Zero network calls, zero wall-clock timing checks.
 *
 * Run: node tests/hw_corpus_fixtures.js
 */
const { execFileSync, spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TOOLS = path.join(ROOT, 'tools');
const { decodePng } = require(path.join(TOOLS, 'eval-png.js'));
const { cropLinesFromGray } = require(path.join(TOOLS, 'export-hw-crops.js'));

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`[OK] ${name}`);
    return;
  }
  failed++;
  console.log(`FAIL ${name}${detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}

function findPython() {
  for (const bin of ['python', 'python3', 'py']) {
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
    if (r.status === 0) return bin;
  }
  throw new Error('Python interpreter not found');
}

const PYTHON = findPython();

function runPyJson(code, payload) {
  const out = execFileSync(PYTHON, ['-c', code], {
    cwd: TOOLS,
    input: payload ? JSON.stringify(payload) : undefined,
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

// --- 1. Corpus pin policy and audit_pins() checks ---
const pinReport = runPyJson(`
import json, copy
from hw_corpus_pins import (
    ALLOWED_DOMAINS, ALLOWED_LICENSES, ALLOWED_SPLITS,
    CORPUS_PINS, USER_AGENT, audit_pins, host_ok,
)

def clone_valid():
    h1 = "a" * 64
    h2 = "b" * 64
    return [
        {
            "file": "math-01-train.jpg",
            "domain": "math",
            "split": "train",
            "lang": "en",
            "url": "https://iiif.archive.org/iiif/item1$1/full/1600,/0/default.jpg",
            "source_page": "https://archive.org/details/item1/page/n1",
            "author": "Writer A",
            "writer_id": "writer-a",
            "source_id": "source-a",
            "license_id": "CC-BY-4.0",
            "license_url": "https://creativecommons.org/licenses/by/4.0/",
            "license_note": "CC-BY-4.0",
            "bytes": 1024,
            "sha256": h1,
        },
        {
            "file": "math-02-eval.jpg",
            "domain": "math",
            "split": "eval",
            "lang": "en",
            "url": "https://upload.wikimedia.org/wikipedia/commons/0/00/Sample.jpg",
            "source_page": "https://commons.wikimedia.org/wiki/File:Sample.jpg",
            "author": "Writer B",
            "writer_id": "writer-b",
            "source_id": "source-b",
            "license_id": "Public Domain Mark 1.0",
            "license_url": "https://creativecommons.org/publicdomain/mark/1.0/",
            "license_note": "Public Domain Mark 1.0",
            "bytes": 2048,
            "sha256": h2,
        },
    ]

cases = {}
cases["real_errors"] = audit_pins(CORPUS_PINS)
cases["real_count"] = len(CORPUS_PINS)
cases["user_agent"] = USER_AGENT
cases["allowed_licenses"] = list(ALLOWED_LICENSES)
cases["domains"] = {d: sum(1 for p in CORPUS_PINS if p["domain"] == d) for d in ALLOWED_DOMAINS}
cases["splits"] = {s: sum(1 for p in CORPUS_PINS if p["split"] == s) for s in ALLOWED_SPLITS}
cases["host_ok"] = {
    "ia_iiif": host_ok("https://iiif.archive.org/iiif/x/full/1600,/0/default.jpg"),
    "ia_mirror": host_ok("https://ia800501.us.archive.org/1/items/x/y.jpg"),
    "wikimedia": host_ok("https://upload.wikimedia.org/wikipedia/commons/a/b/c.jpg"),
    "http_rejected": host_ok("http://archive.org/download/x/y.jpg"),
    "unknown_rejected": host_ok("https://example.org/x.jpg"),
}

cases["valid_synth"] = audit_pins(clone_valid())

for bad_lic in ("CC-BY-NC-4.0", "CC-BY-ND-4.0", "GPL-3.0", "unknown-license"):
    p = clone_valid()
    p[0]["license_id"] = bad_lic
    cases["reject_" + bad_lic] = audit_pins(p)

p = clone_valid(); p[0]["lang"] = "fr"
cases["reject_non_en"] = audit_pins(p)

p = clone_valid(); p[0]["url"] = "http://archive.org/download/a/b.jpg"
cases["reject_http_url"] = audit_pins(p)

p = clone_valid(); p[0]["url"] = "https://untrusted.example.com/a.jpg"
cases["reject_bad_host"] = audit_pins(p)

p = clone_valid(); p[1]["source_page"] = "https://untrusted.example.com/page"
cases["reject_bad_source_page"] = audit_pins(p)

p = clone_valid(); p[1]["writer_id"] = "writer-a"
cases["reject_writer_overlap"] = audit_pins(p)

p = clone_valid(); p[1]["source_id"] = "source-a"
cases["reject_source_overlap"] = audit_pins(p)

p = clone_valid(); p[1]["sha256"] = p[0]["sha256"]
cases["reject_hash_overlap"] = audit_pins(p)

p = clone_valid(); p[1]["file"] = p[0]["file"]
cases["reject_file_overlap"] = audit_pins(p)

print(json.dumps(cases))
`);

check('pins: CORPUS_PINS passes audit_pins with 27 pages (9/domain, 18 train / 9 eval)',
  pinReport.real_errors.length === 0 &&
  pinReport.real_count === 27 &&
  pinReport.domains.math === 9 &&
  pinReport.domains.science === 9 &&
  pinReport.domains.business === 9 &&
  pinReport.splits.train === 18 &&
  pinReport.splits.eval === 9,
  pinReport);

check('pins: User-Agent matches required policy string',
  pinReport.user_agent === 'pdf-study-suite-hw-corpus/1.0 (+https://github.com/Sinbhad/PDF-Study-Suite)',
  pinReport.user_agent);

check('pins: host_ok enforces HTTPS and allowlisted hosts',
  pinReport.host_ok.ia_iiif &&
  pinReport.host_ok.ia_mirror &&
  pinReport.host_ok.wikimedia &&
  !pinReport.host_ok.http_rejected &&
  !pinReport.host_ok.unknown_rejected,
  pinReport.host_ok);

check('pins: synthetic disjoint pair passes audit_pins', pinReport.valid_synth.length === 0, pinReport.valid_synth);

for (const lic of ['CC-BY-NC-4.0', 'CC-BY-ND-4.0', 'GPL-3.0', 'unknown-license']) {
  check(`pins: rejects disallowed license ${lic}`,
    pinReport[`reject_${lic}`].some((e) => /disallowed license/.test(e)),
    pinReport[`reject_${lic}`]);
}

check('pins: rejects non-English language',
  pinReport.reject_non_en.some((e) => /language/.test(e)),
  pinReport.reject_non_en);

check('pins: rejects http:// URL',
  pinReport.reject_http_url.some((e) => /non-HTTPS|disallowed/.test(e)),
  pinReport.reject_http_url);

check('pins: rejects non-allowlisted host on url and source_page',
  pinReport.reject_bad_host.some((e) => /disallowed/.test(e)) &&
  pinReport.reject_bad_source_page.some((e) => /source_page/.test(e)),
  { url: pinReport.reject_bad_host, source: pinReport.reject_bad_source_page });

check('pins: rejects train/eval writer_id, source_id, sha256, and file overlap',
  pinReport.reject_writer_overlap.some((e) => /writer_id/.test(e)) &&
  pinReport.reject_source_overlap.some((e) => /source_id/.test(e)) &&
  pinReport.reject_hash_overlap.some((e) => /sha256/.test(e)) &&
  pinReport.reject_file_overlap.some((e) => /file/.test(e)),
  {
    writer: pinReport.reject_writer_overlap,
    source: pinReport.reject_source_overlap,
    hash: pinReport.reject_hash_overlap,
    file: pinReport.reject_file_overlap,
  });

// --- 2. TRANSCRIPTS.json schema validation on synthetic in-memory fixtures ---
const ALLOWED_CATS = new Set(['Math', 'Science', 'Business']);
const ALLOWED_SPLITS = new Set(['train', 'eval']);
const ALLOWED_LICS = new Set(pinReport.allowed_licenses);
const SHA256_RE = /^[0-9a-f]{64}$/;

function validateTranscriptsSchema(doc) {
  const errs = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return ['root must be an object'];
  }
  for (const [file, entry] of Object.entries(doc)) {
    if (!entry || typeof entry !== 'object') {
      errs.push(`${file}: entry must be an object`);
      continue;
    }
    if (!Array.isArray(entry.lines) || entry.lines.length === 0 || entry.lines.some((l) => typeof l !== 'string' || !l.trim())) {
      errs.push(`${file}: lines must be a non-empty array of non-empty strings`);
    }
    if (!ALLOWED_CATS.has(entry.category)) errs.push(`${file}: invalid category ${entry.category}`);
    if (!ALLOWED_SPLITS.has(entry.split)) errs.push(`${file}: invalid split ${entry.split}`);
    if (entry.lang !== 'en') errs.push(`${file}: lang must be en`);
    if (typeof entry.writerId !== 'string' || !entry.writerId.trim()) errs.push(`${file}: missing writerId`);
    if (typeof entry.sourceId !== 'string' || !entry.sourceId.trim()) errs.push(`${file}: missing sourceId`);
    if (!ALLOWED_LICS.has(entry.license)) errs.push(`${file}: disallowed license ${entry.license}`);
    if (typeof entry.sha256 !== 'string' || !SHA256_RE.test(entry.sha256)) errs.push(`${file}: invalid sha256`);
  }
  return errs;
}

const validTranscript = {
  'math-01-sample.jpg': {
    lines: ['x + y = 2', '2x = 4'],
    category: 'Math',
    split: 'train',
    lang: 'en',
    writerId: 'writer-1',
    sourceId: 'source-1',
    license: 'CC-BY-4.0',
    sha256: '0'.repeat(64),
  },
};
check('schema: valid synthetic TRANSCRIPTS.json passes',
  validateTranscriptsSchema(validTranscript).length === 0);

const badTranscript = {
  'bad-01.jpg': {
    lines: [],
    category: 'History',
    split: 'dev',
    lang: 'de',
    writerId: '',
    sourceId: '',
    license: 'CC-BY-NC-4.0',
    sha256: 'not-a-hash',
  },
};
const badErrs = validateTranscriptsSchema(badTranscript);
check('schema: rejects invalid lines, category, split, lang, ids, license, sha256',
  badErrs.length === 8, badErrs);

// --- 3. PaddleOCR rec_gt.txt, HF metadata.jsonl, and training audit ---
const exportReport = runPyJson(`
import importlib.util, json, os
spec = importlib.util.spec_from_file_location("export_hw_training", os.path.join(os.getcwd(), "export-hw-training.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

pin_tr = {
    "file": "science-01-sample.jpg",
    "domain": "science",
    "split": "train",
    "lang": "en",
    "writer_id": "writer-tr",
    "source_id": "src-tr",
    "license_id": "CC-BY-4.0",
    "sha256": "1" * 64,
}
pin_ev = {
    "file": "science-02-sample.jpg",
    "domain": "science",
    "split": "eval",
    "lang": "en",
    "writer_id": "writer-ev",
    "source_id": "src-ev",
    "license_id": "PD",
    "sha256": "2" * 64,
}

gt_line = mod.format_rec_gt_line(r"images\\science-01-sample_l00.png", "H2O\\t+\\nNaCl\\r")
hf_tr = mod.format_hf_metadata_record("images/science-01-sample_l00.png", "H2O + NaCl", pin_tr, [10, 20, 200, 40], 0, "a" * 64, cer=0.05)
hf_ev = mod.format_hf_metadata_record("images/science-02-sample_l00.png", "F = ma", pin_ev, [12, 30, 180, 35], 0, "b" * 64)

clean_audit = mod.compute_training_audit([hf_tr, hf_ev], [pin_tr, pin_ev], [], {})

# Overlap on crop sha256 should fail audit
hf_ev_dup = dict(hf_ev, crop_sha256="a" * 64)
dup_crop_audit = mod.compute_training_audit([hf_tr, hf_ev_dup], [pin_tr, pin_ev], [], {})

# Overlap on writer_id should fail audit
pin_ev_dup = dict(pin_ev, writer_id="writer-tr")
dup_writer_audit = mod.compute_training_audit([hf_tr, hf_ev], [pin_tr, pin_ev_dup], [], {})

print(json.dumps({
    "gt_line": gt_line,
    "hf_tr": hf_tr,
    "hf_ev": hf_ev,
    "clean_audit": clean_audit,
    "dup_crop_audit": dup_crop_audit,
    "dup_writer_audit": dup_writer_audit,
}))
`);

check('export: format_rec_gt_line normalizes tabs/newlines and uses forward slashes',
  exportReport.gt_line === 'images/science-01-sample_l00.png\tH2O + NaCl',
  exportReport.gt_line);

check('export: format_hf_metadata_record produces valid HF metadata fields',
  exportReport.hf_tr.file_name === 'images/science-01-sample_l00.png' &&
  exportReport.hf_tr.text === 'H2O + NaCl' &&
  exportReport.hf_tr.domain === 'science' &&
  exportReport.hf_tr.split === 'train' &&
  exportReport.hf_tr.writer_id === 'writer-tr' &&
  exportReport.hf_tr.license === 'CC-BY-4.0' &&
  Array.isArray(exportReport.hf_tr.box) &&
  exportReport.hf_tr.box.length === 4 &&
  exportReport.hf_tr.crop_sha256 === 'a'.repeat(64) &&
  exportReport.hf_tr.cer === 0.05 &&
  exportReport.hf_ev.cer === undefined,
  exportReport.hf_tr);

check('audit: clean synthetic export passes with 0 overlap',
  exportReport.clean_audit.passed === true &&
  exportReport.clean_audit.pageSha256Overlap.length === 0 &&
  exportReport.clean_audit.cropSha256Overlap.length === 0 &&
  exportReport.clean_audit.writerOverlap.length === 0 &&
  exportReport.clean_audit.sourceOverlap.length === 0 &&
  exportReport.clean_audit.counts.train.crops === 1 &&
  exportReport.clean_audit.counts.eval.crops === 1,
  exportReport.clean_audit);

check('audit: detects crop_sha256 overlap and writer_id overlap and fails closed',
  exportReport.dup_crop_audit.passed === false &&
  exportReport.dup_crop_audit.cropSha256Overlap.length === 1 &&
  exportReport.dup_writer_audit.passed === false &&
  exportReport.dup_writer_audit.writerOverlap.length === 1,
  { crop: exportReport.dup_crop_audit, writer: exportReport.dup_writer_audit });

// --- 4. Synthetic in-memory cropping via export-hw-crops.js ---
const W = 400;
const H = 200;
const gray = new Uint8Array(W * H).fill(248);
for (const [y0, y1] of [[30, 52], [110, 134]]) {
  for (let y = y0; y < y1; y++) {
    for (let x = 40; x < 340; x++) {
      if ((x % 14) < 8 && (y === y0 + 4 || y === y1 - 4 || (x % 7) < 3)) {
        gray[y * W + x] = 24;
      }
    }
  }
}
const cropped = cropLinesFromGray(gray, W, H, {
  boxes: [
    { lineIndex: 0, box: { x: 35, y: 26, w: 310, h: 30 } },
    { lineIndex: 1, box: { x: 35, y: 106, w: 310, h: 32 } },
  ],
});
const decodedCrops = cropped.crops.map((c) => decodePng(c.png));
const hasInk = (d) => d.data.some((px) => px < 100);
check('crops: export-hw-crops emits genuine 8-bit gray line PNGs smaller than page',
  cropped.crops.length === 2 &&
  decodedCrops.every((d) => d.channels === 1 && d.w < W && d.h < H && d.w > 200 && d.h >= 25 && hasInk(d)),
  decodedCrops.map((d) => ({ w: d.w, h: d.h, ch: d.channels })));

console.log(`hw_corpus_fixtures: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
