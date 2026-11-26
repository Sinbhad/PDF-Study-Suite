/**
 * Handwriting Data Factory Fixtures (Node, offline, deterministic, zero network).
 * Exercises tools/hw-factory.py CLI smoke modes (--help, --dry-run, fail-closed preflight),
 * regression gate pass/fail thresholds, baseline non-regression checks, --update-baseline guards,
 * and scorecard JSON/Markdown output formatting.
 * Run: node tests/hw_factory_fixtures.js
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FACTORY = path.join(ROOT, 'tools', 'hw-factory.py');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`[OK] ${name}`); return; }
  failed++;
  console.log(`FAIL ${name}${detail === undefined ? '' : `\n     ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}

function findPython() {
  for (const exe of [process.env.PYTHON, 'python', 'python3']) {
    if (!exe) continue;
    const probe = spawnSync(exe, ['--version'], { encoding: 'utf8' });
    if (probe.status === 0) return exe;
  }
  return null;
}

const PYTHON = findPython();
check('env: python executable found', !!PYTHON);
if (!PYTHON) {
  console.log(`hw_factory_fixtures: ${passed} passed, ${failed} failed`);
  process.exit(1);
}

function runFactory(args) {
  return spawnSync(PYTHON, [FACTORY, ...args], { cwd: ROOT, encoding: 'utf8' });
}

// 1. CLI --help and --dry-run smoke
const helpRes = runFactory(['--help']);
check('cli: --help exits 0 and lists core flags',
  helpRes.status === 0 && /--dry-run/.test(helpRes.stdout) && /--baseline/.test(helpRes.stdout) && /--update-baseline/.test(helpRes.stdout),
  helpRes.stderr || helpRes.stdout);

const dryRes = runFactory(['--dry-run']);
check('cli: --dry-run exits 0 and prints 6-stage plan',
  dryRes.status === 0 && /1\. pins_audit/.test(dryRes.stdout) && /6\. scorecard/.test(dryRes.stdout),
  dryRes.stderr || dryRes.stdout);

// 2. Fail-closed preflight when --eval is requested without corpus/models
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-factory-test-'));
try {
  const missingCorpus = path.join(tmp, 'no-corpus');
  const failPreflight = runFactory([
    '--eval',
    '--skip-checks',
    `--corpus=${missingCorpus}`,
    `--out=${path.join(tmp, 'out-preflight')}`,
    `--json-out=${path.join(tmp, 'preflight.json')}`,
    `--md-out=${path.join(tmp, 'preflight.md')}`,
  ]);
  check('preflight: --eval without corpus fails closed with exit 1',
    failPreflight.status === 1 && /TRANSCRIPTS\.json missing|not found|not fetched/i.test(failPreflight.stdout + failPreflight.stderr),
    failPreflight.stdout + failPreflight.stderr);

  // 3. Synthetic summary + audit + baseline helpers
  function makeSummary(overrides) {
    const base = {
      lowConfidence: 0.6,
      groups: {
        byCategory: {
          Neat: { pages: 4, scoredPages: 4, errors: 0, all: { cer: 0.20, wer: 0.40, coverage: 0.90 }, kept: { cer: 0.08, wer: 0.16, coverage: 0.50 } },
          Math: { pages: 3, scoredPages: 3, errors: 0, all: { cer: 0.25, wer: 0.45, coverage: 0.85 }, kept: { cer: 0.10, wer: 0.20, coverage: 0.55 } },
          Science: { pages: 3, scoredPages: 3, errors: 0, all: { cer: 0.22, wer: 0.42, coverage: 0.88 }, kept: { cer: 0.09, wer: 0.18, coverage: 0.52 } },
          Business: { pages: 3, scoredPages: 3, errors: 0, all: { cer: 0.24, wer: 0.44, coverage: 0.86 }, kept: { cer: 0.11, wer: 0.21, coverage: 0.54 } },
        },
        real: { pages: 13, scoredPages: 13, errors: 0, all: { cer: 0.22, wer: 0.42, coverage: 0.87 }, kept: { cer: 0.09, wer: 0.18, coverage: 0.53 } },
        synthetic: { pages: 0, scoredPages: 0, errors: 0, all: null, kept: null },
        bySplit: {
          train: { pages: 8, scoredPages: 8, errors: 0, all: { cer: 0.21, wer: 0.41, coverage: 0.88 }, kept: { cer: 0.09, wer: 0.17, coverage: 0.54 } },
          eval: { pages: 5, scoredPages: 5, errors: 0, all: { cer: 0.23, wer: 0.43, coverage: 0.86 }, kept: { cer: 0.10, wer: 0.19, coverage: 0.52 } },
        },
      },
      pages: [{ file: 'math-01.jpg', error: null }],
    };
    const copy = JSON.parse(JSON.stringify(base));
    return typeof overrides === 'function' ? (overrides(copy) || copy) : copy;
  }

  function runGateCase(name, summaryObj, baselineObj, auditObj, extraArgs = []) {
    const caseDir = path.join(tmp, name);
    const outDir = path.join(caseDir, 'eval-out');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summaryObj, null, 1));
    const auditPath = path.join(caseDir, 'audit.json');
    fs.writeFileSync(auditPath, JSON.stringify(auditObj, null, 1));
    const basePath = path.join(caseDir, 'baseline.json');
    if (baselineObj !== null) fs.writeFileSync(basePath, JSON.stringify(baselineObj, null, 1));
    const jsonOut = path.join(caseDir, 'scorecard.json');
    const mdOut = path.join(caseDir, 'scorecard.md');
    const args = [
      '--skip-browser',
      '--score-only',
      '--skip-checks',
      `--corpus=${missingCorpus}`,
      `--out=${outDir}`,
      `--audit=${auditPath}`,
      `--baseline=${basePath}`,
      `--json-out=${jsonOut}`,
      `--md-out=${mdOut}`,
      ...extraArgs,
    ];
    const res = runFactory(args);
    const scorecard = fs.existsSync(jsonOut) ? JSON.parse(fs.readFileSync(jsonOut, 'utf8')) : null;
    const md = fs.existsSync(mdOut) ? fs.readFileSync(mdOut, 'utf8') : '';
    return { res, scorecard, md, basePath };
  }

  const passAudit = { passed: true, trainCount: 40, evalCount: 25, pageSha256Overlap: [], cropSha256Overlap: [], writerOverlap: [], sourceOverlap: [], nonEnglish: [], disallowedLicenses: [] };

  // 3a. Identical baseline + passing audit -> PASS + formatted scorecard
  const okCase = runGateCase('pass-identical', makeSummary(), makeSummary(), passAudit);
  check('gate: identical summary and passing audit passes (exit 0)',
    okCase.res.status === 0 && okCase.scorecard && okCase.scorecard.passed === true &&
    /\| STEP \| STATUS \| TIME \| DETAIL \|/.test(okCase.md) &&
    /split:eval/.test(okCase.md) && /Math/.test(okCase.md) && /Verdict: \*\*PASS\*\*/.test(okCase.md),
    okCase.res.stdout + okCase.res.stderr);

  // 3b. Within tolerance -> PASS
  const tolSummary = makeSummary((s) => {
    s.groups.bySplit.eval.all.cer += 0.004;
    s.groups.bySplit.eval.kept.cer += 0.004;
    s.groups.bySplit.eval.all.wer += 0.009;
    s.groups.bySplit.eval.kept.coverage -= 0.009;
    s.groups.real.all.cer += 0.004;
    s.groups.byCategory.Math.all.cer += 0.009;
    return s;
  });
  const tolCase = runGateCase('pass-within-tol', tolSummary, makeSummary(), passAudit);
  check('gate: regressions within tolerance pass', tolCase.res.status === 0 && tolCase.scorecard.passed === true, tolCase.res.stdout);

  // 3c. Threshold violations fail closed
  const failCases = [
    ['fail-eval-cer', makeSummary((s) => { s.groups.bySplit.eval.all.cer += 0.006; return s; }), passAudit, /eval\.all\.cer/],
    ['fail-eval-kept-cer', makeSummary((s) => { s.groups.bySplit.eval.kept.cer += 0.006; return s; }), passAudit, /eval\.kept\.cer/],
    ['fail-eval-wer', makeSummary((s) => { s.groups.bySplit.eval.all.wer += 0.011; return s; }), passAudit, /eval\.all\.wer/],
    ['fail-eval-cov', makeSummary((s) => { s.groups.bySplit.eval.kept.coverage -= 0.011; return s; }), passAudit, /eval\.kept\.coverage/],
    ['fail-real-cer', makeSummary((s) => { s.groups.real.all.cer += 0.006; return s; }), passAudit, /real\.all\.cer/],
    ['fail-cat-math-cer', makeSummary((s) => { s.groups.byCategory.Math.all.cer += 0.011; return s; }), passAudit, /cat\.Math\.all\.cer/],
    ['fail-eval-errors', makeSummary((s) => { s.groups.real.errors = 1; s.pages[0].error = 'timeout'; return s; }), passAudit, /zero_errors/],
    ['fail-audit', makeSummary(), Object.assign({}, passAudit, { passed: false, writerOverlap: ['w1'] }), /audit/],
  ];
  for (const [label, sumObj, audObj, re] of failCases) {
    const r = runGateCase(label, sumObj, makeSummary(), audObj);
    check(`gate: ${label} fails closed`,
      r.res.status === 1 && r.scorecard && r.scorecard.passed === false &&
      r.scorecard.gate.failures.some((f) => re.test(f)),
      r.scorecard && r.scorecard.gate.failures);
  }

  // 3d. Missing baseline fails closed
  const missingBaseCase = runGateCase('fail-missing-baseline', makeSummary(), null, passAudit);
  check('gate: missing baseline fails closed',
    missingBaseCase.res.status === 1 && missingBaseCase.scorecard && missingBaseCase.scorecard.passed === false,
    missingBaseCase.res.stdout);

  // 3e. --update-baseline refuses on failed non-baseline gate, writes when clean
  const badUpdate = runGateCase('update-refused', makeSummary((s) => { s.groups.real.errors = 1; return s; }), makeSummary(), passAudit, ['--update-baseline']);
  const origBase = JSON.parse(fs.readFileSync(badUpdate.basePath, 'utf8'));
  check('baseline: --update-baseline refuses when errors > 0',
    badUpdate.res.status === 1 && origBase.groups.real.errors === 0,
    badUpdate.res.stdout);

  const improved = makeSummary((s) => { s.groups.real.all.cer = 0.15; return s; });
  const goodUpdate = runGateCase('update-ok', improved, null, passAudit, ['--update-baseline']);
  const writtenBase = fs.existsSync(goodUpdate.basePath) ? JSON.parse(fs.readFileSync(goodUpdate.basePath, 'utf8')) : null;
  check('baseline: --update-baseline writes baseline when gates pass',
    goodUpdate.res.status === 0 && writtenBase && writtenBase.groups.real.all.cer === 0.15,
    goodUpdate.res.stdout);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`hw_factory_fixtures: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
