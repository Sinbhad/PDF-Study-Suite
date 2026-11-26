/**
 * Deterministic line-crop exporter built on the page-prep and upright modules.
 *
 * Exports genuine 8-bit grayscale line crops via hwUpright + hwPagePrep.plan +
 * hwPagePrep.cropFor and encodes them as lossless gray PNGs using eval-png.js.
 *
 * CLI usage:
 *   node tools/export-hw-crops.js --request=<request.json>
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { encodePng } = require(path.join(__dirname, 'eval-png.js'));

const HW_MODULES = [
  'raster.js',
  'page-flatten.js',
  'rule-strip.js',
  'clean.js',
  'line-split.js',
  'islands.js',
  'slant-split.js',
  'columns.js',
  'stroke-detect.js',
  'print-detect.js',
  'page-prep.js',
  'skew-angle.js',
  'page-turn.js',
  'upright.js',
];

function loadHwModules() {
  const loaded = {};
  for (const name of HW_MODULES) {
    loaded[name] = require(path.join(ROOT, 'src', 'hw', name));
  }
  const PDFStudy = (typeof globalThis !== 'undefined' && globalThis.PDFStudy) || {};
  return {
    hwPagePrep: PDFStudy.hwPagePrep || loaded['page-prep.js'],
    hwUpright: PDFStudy.hwUpright || loaded['upright.js'],
    hwRaster: PDFStudy.hwRaster || loaded['raster.js'],
  };
}

function clampBox(box, w, h) {
  const raw = Array.isArray(box)
    ? { x: box[0], y: box[1], w: box[2], h: box[3] }
    : box;
  const x = Math.max(0, Math.min(w - 1, Math.round(Number(raw.x) || 0)));
  const y = Math.max(0, Math.min(h - 1, Math.round(Number(raw.y) || 0)));
  const bw = Math.max(1, Math.min(w - x, Math.round(Number(raw.w) || 1)));
  const bh = Math.max(1, Math.min(h - y, Math.round(Number(raw.h) || 1)));
  return { x, y, w: bw, h: bh };
}

function planPage(gray, width, height, angleDeg) {
  const { hwPagePrep, hwUpright } = loadHwModules();
  const deg = typeof angleDeg === 'number' && Number.isFinite(angleDeg) ? angleDeg : 0;
  const view = hwUpright.open(gray, width, height, deg);
  const plan = hwUpright.planView(view, hwPagePrep.plan);
  return { hwPagePrep, view, plan };
}

function cropLinesFromGray(gray, width, height, opts) {
  const options = opts || {};
  const { hwPagePrep, view, plan } = planPage(gray, width, height, options.angle);
  const planLines = (plan.lines || []).map((line, idx) => ({
    index: idx,
    box: { x: line.box.x, y: line.box.y, w: line.box.w, h: line.box.h },
    regions: (line.regions || []).map((reg, rIdx) => ({
      index: rIdx,
      box: { x: reg.box.x, y: reg.box.y, w: reg.box.w, h: reg.box.h },
    })),
  }));

  if (options.planOnly) {
    return {
      width: view.width,
      height: view.height,
      angle: view.angle,
      medH: plan.medH,
      printed: !!plan.printed,
      lines: planLines,
      crops: [],
    };
  }

  const crops = [];
  const targetBoxes = Array.isArray(options.boxes) ? options.boxes : null;
  if (targetBoxes) {
    for (let i = 0; i < targetBoxes.length; i++) {
      const spec = targetBoxes[i];
      const box = clampBox(spec.box || spec, view.width, view.height);
      const crop = hwPagePrep.cropFor(plan, view.gray, view.width, view.height, box);
      if (!crop || crop.w <= 0 || crop.h <= 0 || !crop.data || crop.data.length === 0) continue;
      const lineIndex = typeof spec.lineIndex === 'number' ? spec.lineIndex : i;
      const png = encodePng(Buffer.from(crop.data), crop.w, crop.h, 0);
      crops.push({
        lineIndex,
        box,
        w: crop.w,
        h: crop.h,
        png,
      });
    }
  } else {
    for (let i = 0; i < planLines.length; i++) {
      const line = planLines[i];
      const box = clampBox(line.box, view.width, view.height);
      const crop = hwPagePrep.cropFor(plan, view.gray, view.width, view.height, box);
      if (!crop || crop.w <= 0 || crop.h <= 0 || !crop.data || crop.data.length === 0) continue;
      const png = encodePng(Buffer.from(crop.data), crop.w, crop.h, 0);
      crops.push({
        lineIndex: i,
        box,
        w: crop.w,
        h: crop.h,
        regions: line.regions.length,
        png,
      });
    }
  }

  return {
    width: view.width,
    height: view.height,
    angle: view.angle,
    medH: plan.medH,
    printed: !!plan.printed,
    lines: planLines,
    crops,
  };
}

function handleJob(job) {
  const rawBuf = fs.readFileSync(job.rawPath);
  const gray = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
  const expectedLen = job.width * job.height;
  if (gray.length !== expectedLen) {
    throw new Error(`raw buffer length ${gray.length} != ${job.width}x${job.height} (${expectedLen})`);
  }
  const res = cropLinesFromGray(gray, job.width, job.height, {
    angle: job.angle,
    planOnly: !!job.planOnly,
    boxes: job.boxes || null,
  });

  const savedCrops = [];
  if (!job.planOnly && job.outDir) {
    fs.mkdirSync(job.outDir, { recursive: true });
    const stem = job.stem || 'page';
    for (const c of res.crops) {
      const filename = `${stem}_l${String(c.lineIndex).padStart(2, '0')}.png`;
      const fullPath = path.join(job.outDir, filename);
      fs.writeFileSync(fullPath, c.png);
      savedCrops.push({
        lineIndex: c.lineIndex,
        file: filename,
        box: [c.box.x, c.box.y, c.box.w, c.box.h],
        w: c.w,
        h: c.h,
      });
    }
  } else {
    for (const c of res.crops) {
      savedCrops.push({
        lineIndex: c.lineIndex,
        box: [c.box.x, c.box.y, c.box.w, c.box.h],
        w: c.w,
        h: c.h,
      });
    }
  }

  return {
    id: job.id || job.stem || '',
    width: res.width,
    height: res.height,
    angle: res.angle,
    medH: res.medH,
    printed: res.printed,
    lines: res.lines,
    crops: savedCrops,
  };
}

function main() {
  const args = process.argv.slice(2);
  const flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => {
    const i = a.indexOf('=');
    return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)];
  }));
  const rawJson = flags.request
    ? fs.readFileSync(String(flags.request), 'utf8')
    : fs.readFileSync(0, 'utf8');
  const payload = JSON.parse(rawJson);
  const jobs = Array.isArray(payload) ? payload : (Array.isArray(payload.jobs) ? payload.jobs : [payload]);
  const results = jobs.map(handleJob);
  process.stdout.write(JSON.stringify(Array.isArray(payload) ? results : (payload.jobs ? { results } : results[0])));
}

if (require.main === module) {
  try {
    main();
    process.exit(0);
  } catch (err) {
    console.error(String((err && err.stack) || err));
    process.exit(1);
  }
}

module.exports = {
  HW_MODULES,
  loadHwModules,
  clampBox,
  planPage,
  cropLinesFromGray,
  handleJob,
};
