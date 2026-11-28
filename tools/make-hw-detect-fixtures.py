#!/usr/bin/env python3
"""Deterministically generate realistic vector, annotation-ink, and composite PDF fixtures
for the Handwriting Detection Benchmark under vendor/hw/detect-corpus/pdfs/.

Covers both train and eval splits (disjoint layouts, seeds, and content):
  Positives (hasHandwriting=True):
    - Typed slides & textbook pages with multi-vertex Bezier/polyline stylus margin notes
      (including short 3-5 word cursive notes of 5-10 strokes and wide cursive equations >150pt)
    - Typed pages with PDF Subtype /Ink annotations (including tight clusters + stray dot test)
    - Typed slides with embedded raster handwritten sticky/margin note images
    - Pure vector stylus notes page (GoodNotes/Notability export style)
  Hard Negatives (hasHandwriting=False):
    - Bar/line/scatter plots with 50+ axis ticks, gridlines, filled bars, and markers
    - Geometric and electronic circuit schematics (boxes, dashed wires, circles, arrows)
    - Multi-column ruled tables and diagonally hatched callout boxes
    - Typed slides with embedded decorative smooth-gradient photo or clean bar/pie chart images
    - Clean digital textbook/slide pages with rules, bullets, and small logo boxes

Developer tool only; uses Python stdlib + Pillow (for raster image XObjects).
Usage:
  python tools/make-hw-detect-fixtures.py [--dest=vendor/hw/detect-corpus/pdfs]
"""
import argparse
import hashlib
import json
import math
import os
import random
import sys
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DEST = os.path.normpath(os.path.join(HERE, "..", "vendor", "hw", "detect-corpus", "pdfs"))

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\Inkfree.ttf",
    r"C:\Windows\Fonts\segoepr.ttf",
    r"C:\Windows\Fonts\segoesc.ttf",
    "/System/Library/Fonts/Supplemental/Bradley Hand Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf",
]


def pdf_escape(text):
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def text_op(x, y, text, size=12, font="F1"):
    return f"BT /{font} {size} Tf {x:.2f} {y:.2f} Td ({pdf_escape(text)}) Tj ET"


def cursive_word_stroke(rng, x0, y0, width, height, loops=6, points_per_loop=3):
    """Build one realistic open multi-vertex cubic Bezier cursive stroke in PDF user space (y-up).
    Returns (pdf_ops_str, ink_list_flat_floats, bbox_pdf_xywh).
    """
    pts = []
    cx = x0
    step_x = width / max(1, loops * points_per_loop)
    min_x, max_x = x0, x0
    min_y, max_y = y0, y0

    def rec(px, py):
        nonlocal min_x, max_x, min_y, max_y
        min_x = min(min_x, px)
        max_x = max(max_x, px)
        min_y = min(min_y, py)
        max_y = max(max_y, py)

    sx = x0
    sy = y0 + rng.uniform(-0.15, 0.15) * height
    rec(sx, sy)
    ops = [f"{sx:.2f} {sy:.2f} m"]
    flat = [round(sx, 2), round(sy, 2)]

    for k in range(loops):
        amp = height * rng.uniform(0.38, 0.95)
        asc = 1.35 if rng.random() < 0.25 else (0.55 if rng.random() < 0.35 else 0.95)
        # Upward slanted loop + downward cursive return via cubic Bezier curves
        c1x = cx + step_x * rng.uniform(0.4, 1.1)
        c1y = y0 + amp * asc
        c2x = cx + step_x * rng.uniform(1.3, 2.2)
        c2y = y0 + amp * asc * rng.uniform(0.6, 1.1)
        ex = cx + step_x * rng.uniform(1.6, 2.4)
        ey = y0 + rng.uniform(-0.22, 0.22) * height
        ops.append(f"{c1x:.2f} {c1y:.2f} {c2x:.2f} {c2y:.2f} {ex:.2f} {ey:.2f} c")
        for px, py in ((c1x, c1y), (c2x, c2y), (ex, ey)):
            rec(px, py)
        flat.extend([round(c1x, 2), round(c1y, 2), round(ex, 2), round(ey, 2)])

        # Connecting trough / descender dip
        d_amp = -height * rng.uniform(0.15, 0.55) if rng.random() < 0.3 else rng.uniform(-0.1, 0.15) * height
        c3x = ex + step_x * rng.uniform(0.2, 0.7)
        c3y = y0 + d_amp
        c4x = ex + step_x * rng.uniform(0.5, 1.1)
        c4y = y0 + rng.uniform(-0.15, 0.25) * height
        nx = ex + step_x * rng.uniform(0.7, 1.3)
        ny = y0 + rng.uniform(-0.12, 0.18) * height
        ops.append(f"{c3x:.2f} {c3y:.2f} {c4x:.2f} {c4y:.2f} {nx:.2f} {ny:.2f} c")
        for px, py in ((c3x, c3y), (c4x, c4y), (nx, ny)):
            rec(px, py)
        flat.extend([round(c3x, 2), round(c3y, 2), round(nx, 2), round(ny, 2)])
        cx = nx

    ops.append("S")
    return "\n".join(ops), flat, (min_x, min_y, max_x - min_x, max_y - min_y)


def pdf_bbox_to_topleft(bbox, page_h):
    x, y, w, h = bbox
    return {
        "x": round(x, 1),
        "y": round(page_h - (y + h), 1),
        "w": round(w, 1),
        "h": round(h, 1),
    }


def union_boxes(boxes):
    x0 = min(b["x"] for b in boxes)
    y0 = min(b["y"] for b in boxes)
    x1 = max(b["x"] + b["w"] for b in boxes)
    y1 = max(b["y"] + b["h"] for b in boxes)
    return {"x": round(x0, 1), "y": round(y0, 1), "w": round(x1 - x0, 1), "h": round(y1 - y0, 1)}


def build_pdf(page_w, page_h, content_ops, images=None, ink_annots=None):
    """Assemble a valid single-page PDF-1.4 with optional Flate images and /Subtype /Ink annotations."""
    images = images or []
    ink_annots = ink_annots or []

    objs = []
    # 1: Catalog, 2: Pages, 3: Page, 4: Helvetica font, 5: Content stream
    objs.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objs.append(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
    objs.append(b"")  # placeholder for Page object (3)
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")

    content_bytes = ("\n".join(content_ops) + "\n").encode("latin-1")
    objs.append(
        b"<< /Length %d >>\nstream\n" % len(content_bytes) + content_bytes + b"\nendstream"
    )

    xobj_entries = []
    for idx, img in enumerate(images):
        obj_num = len(objs) + 1
        data = zlib.compress(img["raw"], 6)
        cs = "/DeviceGray" if img["channels"] == 1 else "/DeviceRGB"
        body = (
            f"<< /Type /XObject /Subtype /Image /Width {img['w']} /Height {img['h']} "
            f"/ColorSpace {cs} /BitsPerComponent 8 /Filter /FlateDecode /Length {len(data)} >>\nstream\n"
        ).encode("ascii") + data + b"\nendstream"
        objs.append(body)
        xobj_entries.append(f"/Im{idx} {obj_num} 0 R")

    annot_refs = []
    for an in ink_annots:
        obj_num = len(objs) + 1
        rx0, ry0, rx1, ry1 = an["rect"]
        lists_str = " ".join(
            "[ " + " ".join(f"{v:.2f}" for v in stroke) + " ]" for stroke in an["inkLists"]
        )
        body = (
            f"<< /Type /Annot /Subtype /Ink /Rect [{rx0:.2f} {ry0:.2f} {rx1:.2f} {ry1:.2f}] "
            f"/InkList [ {lists_str} ] /C [0.1 0.2 0.75] /BS << /W 1.5 >> >>"
        ).encode("ascii")
        objs.append(body)
        annot_refs.append(f"{obj_num} 0 R")

    xobj_part = f" /XObject << {' '.join(xobj_entries)} >>" if xobj_entries else ""
    annot_part = f" /Annots [ {' '.join(annot_refs)} ]" if annot_refs else ""
    objs[2] = (
        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {page_w} {page_h}] "
        f"/Resources << /Font << /F1 4 0 R >>{xobj_part} >>{annot_part} /Contents 5 0 R >>"
    ).encode("ascii")

    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for n, body in enumerate(objs, start=1):
        offsets.append(len(out))
        out += f"{n} 0 obj\n".encode("ascii") + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii")
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode("ascii")
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode("ascii")
    return bytes(out)


def find_hw_font():
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            return p
    return None


def make_handwritten_sticky_raster(seed, lines, w=680, h=460):
    """Render a realistic handwritten sticky/margin note raster with ruled paper + organic handwriting."""
    from PIL import Image, ImageDraw, ImageFont

    rng = random.Random(seed)
    # Warm off-white note paper with subtle ruled lines
    img = Image.new("RGB", (w, h), (248, 245, 228))
    draw = ImageDraw.Draw(img)
    for ry in range(58, h - 20, 52):
        draw.line([(16, ry), (w - 16, ry)], fill=(205, 218, 232), width=1)

    font_path = find_hw_font()
    y = 32
    ink = (28, 42, 112)
    for line in lines:
        if font_path:
            fsize = rng.randint(30, 35)
            font = ImageFont.truetype(font_path, fsize)
            cx = 26 + rng.randint(-6, 8)
            for word in line.split(" "):
                wy = y + rng.randint(-4, 5)
                draw.text((cx, wy), word, font=font, fill=ink)
                # Slight organic stroke thickening on select letters
                if rng.random() < 0.45:
                    draw.text((cx + 1, wy), word, font=font, fill=ink)
                bbox = draw.textbbox((cx, wy), word + " ", font=font)
                cx = bbox[2] + rng.randint(-2, 4)
        else:
            # Pure cursive polyline fallback if no system handwriting font exists
            cx = 28
            for _ in range(max(3, len(line) // 5)):
                pts = []
                for k in range(14):
                    pts.append((cx + k * 7, y + 18 + int(11 * math.sin(k * 1.4 + rng.random()))))
                draw.line(pts, fill=ink, width=2)
                cx += 108
        y += 52 + rng.randint(-3, 5)

    # Hand-drawn wavy underline under first line
    u_pts = [(30 + i * 12, 68 + int(3.5 * math.sin(i * 0.9 + rng.random() * 0.6))) for i in range(26)]
    draw.line(u_pts, fill=(170, 35, 35), width=2)

    return {"w": w, "h": h, "channels": 3, "raw": img.tobytes()}


def make_photo_landscape_raster(seed, w=640, h=420):
    """Render a smooth-gradient natural landscape photo (sky, mountains, lake) with ZERO text/handwriting."""
    from PIL import Image, ImageDraw

    rng = random.Random(seed)
    img = Image.new("RGB", (w, h))
    px = img.load()
    # Smooth sky-to-horizon gradient
    for y in range(h):
        t = y / max(1, h - 1)
        if y < int(h * 0.58):
            r = int(70 + 135 * (y / (h * 0.58)))
            g = int(125 + 95 * (y / (h * 0.58)))
            b = int(205 + 35 * (y / (h * 0.58)))
        else:
            wt = (y - h * 0.58) / (h * 0.42)
            r = int(55 + 40 * (1 - wt))
            g = int(95 + 50 * (1 - wt))
            b = int(135 + 45 * (1 - wt))
        for x in range(w):
            ripple = int(6 * math.sin(x * 0.04 + y * 0.15)) if y >= int(h * 0.58) else 0
            px[x, y] = (max(0, min(255, r + ripple)), max(0, min(255, g + ripple)), max(0, min(255, b + ripple)))

    draw = ImageDraw.Draw(img)
    # Soft layered mountain silhouettes
    for layer, (base_y, amp, col) in enumerate([
        (int(h * 0.58), 120, (82, 98, 128)),
        (int(h * 0.60), 85, (58, 86, 78)),
        (int(h * 0.62), 55, (42, 74, 54)),
    ]):
        poly = [(0, int(h * 0.60))]
        phase = rng.uniform(0, 6.28)
        for x in range(0, w + 8, 8):
            my = base_y - int(amp * (0.5 + 0.5 * math.sin(x * 0.011 + phase + layer) * math.cos(x * 0.005 + layer)))
            poly.append((x, my))
        poly.append((w, int(h * 0.60)))
        draw.polygon(poly, fill=col)

    # Soft sun disc
    draw.ellipse((w - 150, 42, w - 82, 110), fill=(252, 236, 178))
    return {"w": w, "h": h, "channels": 3, "raw": img.tobytes()}


def make_clean_chart_raster(seed, w=640, h=420):
    """Render a clean flat-color scientific bar chart raster with ZERO handwriting."""
    from PIL import Image, ImageDraw

    rng = random.Random(seed)
    img = Image.new("RGB", (w, h), (255, 255, 255))
    draw = ImageDraw.Draw(img)
    # Axes + light horizontal grid
    ox, oy, rx, ty = 70, h - 55, w - 35, 35
    for gy in range(ty, oy, 55):
        draw.line([(ox, gy), (rx, gy)], fill=(226, 230, 236), width=1)
    draw.line([(ox, ty), (ox, oy), (rx, oy)], fill=(45, 50, 58), width=3)
    # Tick marks
    for gy in range(ty, oy + 1, 28):
        draw.line([(ox - 6, gy), (ox, gy)], fill=(45, 50, 58), width=2)
    colors = [(52, 118, 196), (76, 165, 124), (218, 138, 52), (146, 98, 184), (66, 152, 176), (196, 86, 86)]
    n_bars = 8
    slot = (rx - ox - 30) // n_bars
    for i in range(n_bars):
        bh = rng.randint(65, oy - ty - 35)
        bx0 = ox + 18 + i * slot
        bx1 = bx0 + int(slot * 0.68)
        draw.rectangle([bx0, oy - bh, bx1, oy - 1], fill=colors[i % len(colors)], outline=(35, 40, 48), width=1)
    return {"w": w, "h": h, "channels": 3, "raw": img.tobytes()}


def generate_all(dest):
    os.makedirs(dest, exist_ok=True)
    entries = []

    def save(fid, split, has_hw, page_class, mode, channel, pdf_bytes, expected_boxes, desc):
        fname = f"{fid}.pdf"
        path = os.path.join(dest, fname)
        with open(path, "wb") as fh:
            fh.write(pdf_bytes)
        sha = hashlib.sha256(pdf_bytes).hexdigest()
        entries.append({
            "id": fid,
            "file": fname,
            "split": split,
            "hasHandwriting": has_hw,
            "pageClass": page_class,
            "mode": mode,
            "detectionChannel": channel,
            "expectedBoxes": expected_boxes,
            "bytes": len(pdf_bytes),
            "sha256": sha,
            "description": desc,
        })

    # ------------------------------------------------------------------
    # 1. vec-train-01: Landscape slide + short 3-4 word cursive margin note (7 strokes)
    # ------------------------------------------------------------------
    rng = random.Random(1001)
    pw, ph = 792, 612
    ops = [
        text_op(54, 540, "Lecture 4: Gradient Descent and Convergence", 22),
        text_op(64, 480, "- Minimize differentiable loss L(w) iteratively", 14),
        text_op(64, 446, "- Update rule: w_{t+1} = w_t - eta * grad L(w_t)", 14),
        text_op(64, 412, "- Step size eta controls stability vs speed", 14),
        text_op(64, 378, "- Convex objectives guarantee global minimum", 14),
        text_op(64, 344, "- Stochastic mini-batches reduce per-step cost", 14),
        "q 1 J 1 j 1.5 w 0.12 0.22 0.68 RG",
    ]
    hw_boxes = []
    # 7 multi-vertex Bezier strokes forming a short 2-line margin note on right
    stroke_specs = [
        (490, 290, 62, 16, 5), (560, 289, 54, 15, 5), (622, 291, 68, 17, 6),
        (495, 256, 74, 16, 6), (578, 254, 48, 15, 4), (634, 257, 64, 16, 5),
        (512, 224, 88, 15, 6),
    ]
    for sx, sy, sw, sh, lp in stroke_specs:
        s_ops, _, bb = cursive_word_stroke(rng, sx, sy, sw, sh, loops=lp)
        ops.append(s_ops)
        hw_boxes.append(pdf_bbox_to_topleft(bb, ph))
    ops.append("Q")
    save(
        "vec-train-01-slide-short-cursive", "train", True, "mixed-vector", "slides", "vector",
        build_pdf(pw, ph, ops), [union_boxes(hw_boxes)],
        "Typed slide with 7-stroke short cursive stylus margin note (tests low-stroke-count cursive trigger)",
    )

    # ------------------------------------------------------------------
    # 2. vec-train-02: Portrait textbook page + wide continuous cursive equation > 180pt
    # ------------------------------------------------------------------
    rng = random.Random(1002)
    pw, ph = 595, 842
    ops = [text_op(68, 770, "Chapter 3: Integration by Parts", 18)]
    book_lines = [
        "Suppose u(x) and v(x) are continuously differentiable functions on [a, b].",
        "By the product rule, d(u v) = u dv + v du for every x in the interval.",
        "Integrating both sides over [a, b] yields the fundamental identity below.",
        "Choose u to simplify upon differentiation and dv to integrate cleanly.",
        "Repeated application handles products of polynomials and exponentials.",
        "Boundary terms vanish when periodic or compactly supported functions apply.",
        "In Hilbert spaces, integration by parts defines weak derivatives.",
        "This principle underlies Green identities and variational formulations.",
        "Verify every boundary evaluation carefully before combining constants.",
        "Check sign flips whenever applying the rule twice in succession.",
    ]
    for i, line in enumerate(book_lines):
        ops.append(text_op(68, 725 - i * 24, line, 11))
    ops.append("q 1 J 1 j 1.4 w 0.1 0.15 0.55 RG")
    hw_boxes = []
    # Wide continuous cursive equation (> 200pt wide, text-scale height ~22pt) + 4 companion strokes
    wide_specs = [
        (82, 340, 215, 22, 14),  # wide >180pt continuous cursive equation!
        (312, 342, 95, 19, 7),
        (95, 302, 168, 20, 11),
        (276, 304, 110, 18, 7),
        (110, 266, 140, 18, 9),
    ]
    for sx, sy, sw, sh, lp in wide_specs:
        s_ops, _, bb = cursive_word_stroke(rng, sx, sy, sw, sh, loops=lp)
        ops.append(s_ops)
        hw_boxes.append(pdf_bbox_to_topleft(bb, ph))
    ops.append("Q")
    save(
        "vec-train-02-book-wide-equation", "train", True, "mixed-vector", "book", "vector",
        build_pdf(pw, ph, ops), [union_boxes(hw_boxes)],
        "Typed book page with wide (>200pt) continuous cursive equation (tests MAX_PAGE_SHARE and book-mode vector paths)",
    )

    # ------------------------------------------------------------------
    # 3. vec-train-03: Typed notes + PDF Subtype /Ink annotation with 2 tight clusters
    # ------------------------------------------------------------------
    rng = random.Random(1003)
    pw, ph = 595, 842
    ops = [
        text_op(68, 760, "Thermodynamics: Second Law Summary", 16),
        text_op(68, 720, "Total entropy of an isolated system never decreases over time.", 11),
        text_op(68, 696, "Reversible Carnot cycles achieve maximum thermal efficiency.", 11),
        text_op(68, 672, "Heat flows spontaneously from hot reservoirs to cold reservoirs.", 11),
        text_op(68, 648, "Efficiency eta = 1 - T_cold / T_hot in Kelvin temperatures.", 11),
    ]
    ink_lists = []
    annot_boxes = []
    for sx, sy, sw, sh, lp in [
        (360, 520, 65, 16, 5), (432, 521, 58, 15, 5), (365, 492, 78, 16, 6), (450, 490, 52, 15, 4),
        (90, 240, 72, 17, 6), (170, 241, 66, 16, 5), (96, 210, 82, 16, 6), (185, 212, 55, 15, 4),
    ]:
        _, flat, bb = cursive_word_stroke(rng, sx, sy, sw, sh, loops=lp)
        ink_lists.append(flat)
        annot_boxes.append(pdf_bbox_to_topleft(bb, ph))
    # Intentionally oversized /Rect covering most of page so inkAnnotations must cluster tightly via inkLists
    annots = [{"rect": [70, 190, 530, 560], "inkLists": ink_lists}]
    save(
        "vec-train-03-annot-ink-notes", "train", True, "mixed-annot-ink", "book", "annot-ink",
        build_pdf(pw, ph, ops, ink_annots=annots), [union_boxes(annot_boxes[:4]), union_boxes(annot_boxes[4:])],
        "Typed page with PDF Subtype /Ink annotation containing 8 strokes in 2 clusters inside a giant /Rect",
    )

    # ------------------------------------------------------------------
    # 4. vec-train-04: Landscape slide + embedded raster handwritten sticky note
    # ------------------------------------------------------------------
    pw, ph = 792, 612
    sticky = make_handwritten_sticky_raster(
        2004,
        [
            "Exam tip: check units!",
            "F = m * a  (Newtons)",
            "Work = integral F dx",
            "Remember sign of friction",
            "See problem 4.12 tonight",
        ],
    )
    # Place raster note on right side covering ~31% of slide area (x=420..750, y=100..470 in PDF y-up)
    ix, iy, iw, ih = 420, 110, 330, 370
    ops = [
        text_op(48, 545, "Classical Mechanics: Work-Energy Theorem", 20),
        text_op(56, 480, "- Net work equals change in kinetic energy", 13),
        text_op(56, 444, "- Conservative forces derive from potentials", 13),
        text_op(56, 408, "- Friction dissipates mechanical energy", 13),
        text_op(56, 372, "- Always draw a complete free-body diagram", 13),
        f"q {iw} 0 0 {ih} {ix} {iy} cm /Im0 Do Q",
    ]
    save(
        "vec-train-04-slide-raster-sticky", "train", True, "mixed-raster-hw", "slides", "raster-in-pdf",
        build_pdf(pw, ph, ops, images=[sticky]), [pdf_bbox_to_topleft((ix, iy, iw, ih), ph)],
        "Typed slide with embedded raster handwritten sticky note (~25% area, 0 typed words over image)",
    )

    # ------------------------------------------------------------------
    # 5. vec-train-05: Pure vector stylus handwritten page (0 typed text, 32 cursive strokes)
    # ------------------------------------------------------------------
    rng = random.Random(1005)
    pw, ph = 595, 842
    ops = ["q 1 J 1 j 1.5 w 0.1 0.12 0.25 RG"]
    hw_boxes = []
    for row in range(6):
        ry = 710 - row * 72
        rx = 72
        for _w in range(5):
            sw = rng.uniform(55, 82)
            sh = rng.uniform(15, 22)
            s_ops, _, bb = cursive_word_stroke(rng, rx, ry, sw, sh, loops=rng.randint(4, 7))
            ops.append(s_ops)
            hw_boxes.append(pdf_bbox_to_topleft(bb, ph))
            rx += sw + rng.uniform(12, 20)
    ops.append("Q")
    save(
        "vec-train-05-vector-only-notes", "train", True, "handwritten-vector", "book", "vector",
        build_pdf(pw, ph, ops), [union_boxes(hw_boxes)],
        "Pure vector stylus notes page (0 typed words, 30 multi-vertex Bezier strokes across 6 lines)",
    )

    # ------------------------------------------------------------------
    # 6. vec-eval-01: Held-out landscape slide + 6-stroke short cursive margin note
    # ------------------------------------------------------------------
    rng = random.Random(2001)
    pw, ph = 792, 612
    ops = [
        text_op(54, 540, "Operating Systems: Virtual Memory Paging", 21),
        text_op(64, 480, "- Page tables map virtual pages to physical frames", 14),
        text_op(64, 446, "- TLB caches recent address translations in hardware", 14),
        text_op(64, 412, "- Page fault triggers OS disk fetch and frame eviction", 14),
        text_op(64, 378, "- Multi-level tables avoid allocating unused ranges", 14),
        "q 1 J 1 j 1.4 w 0.65 0.12 0.18 RG",
    ]
    hw_boxes = []
    for sx, sy, sw, sh, lp in [
        (485, 260, 68, 16, 6), (562, 258, 72, 17, 6), (642, 262, 58, 15, 5),
        (492, 226, 82, 16, 6), (584, 224, 64, 15, 5), (510, 194, 94, 16, 7),
    ]:
        s_ops, _, bb = cursive_word_stroke(rng, sx, sy, sw, sh, loops=lp)
        ops.append(s_ops)
        hw_boxes.append(pdf_bbox_to_topleft(bb, ph))
    ops.append("Q")
    save(
        "vec-eval-01-slide-short-margin", "eval", True, "mixed-vector", "slides", "vector",
        build_pdf(pw, ph, ops), [union_boxes(hw_boxes)],
        "Held-out typed slide with 6-stroke cursive stylus margin note",
    )

    # ------------------------------------------------------------------
    # 7. vec-eval-02: Held-out portrait book page + wide cursive derivation (>190pt)
    # ------------------------------------------------------------------
    rng = random.Random(2002)
    pw, ph = 595, 842
    ops = [text_op(68, 770, "Section 7.2: Fourier Series Convergence", 18)]
    eval_book = [
        "Every piecewise smooth periodic function admits a trigonometric expansion.",
        "Fourier coefficients decay inversely with frequency for smooth signals.",
        "Near jump discontinuities, partial sums exhibit the Gibbs overshoot.",
        "Parseval identity equates signal energy in time and frequency domains.",
        "Orthogonality of complex exponentials decouples coefficient integrals.",
        "Uniform convergence holds whenever the function is continuous and periodic.",
        "Windowing reduces spectral leakage in discrete finite-length transforms.",
        "Convolution in time corresponds to pointwise multiplication in frequency.",
    ]
    for i, line in enumerate(eval_book):
        ops.append(text_op(68, 725 - i * 24, line, 11))
    ops.append("q 1 J 1 j 1.35 w 0.12 0.25 0.58 RG")
    hw_boxes = []
    for sx, sy, sw, sh, lp in [
        (78, 390, 204, 21, 13),
        (296, 392, 112, 19, 8),
        (88, 352, 176, 19, 11),
        (278, 354, 98, 18, 6),
        (102, 316, 152, 18, 9),
    ]:
        s_ops, _, bb = cursive_word_stroke(rng, sx, sy, sw, sh, loops=lp)
        ops.append(s_ops)
        hw_boxes.append(pdf_bbox_to_topleft(bb, ph))
    ops.append("Q")
    save(
        "vec-eval-02-book-wide-derivation", "eval", True, "mixed-vector", "book", "vector",
        build_pdf(pw, ph, ops), [union_boxes(hw_boxes)],
        "Held-out typed book page with wide (>200pt) cursive math derivation",
    )

    # ------------------------------------------------------------------
    # 8. vec-eval-03: Held-out slide + /Subtype /Ink annotation + 1 stray tiny dot
    # ------------------------------------------------------------------
    rng = random.Random(2003)
    pw, ph = 792, 612
    ops = [
        text_op(54, 540, "Organic Chemistry: SN1 vs SN2 Mechanisms", 20),
        text_op(64, 480, "- SN2 proceeds via concerted backside attack with inversion", 13),
        text_op(64, 446, "- SN1 forms a planar carbocation intermediate first", 13),
        text_op(64, 412, "- Polar aprotic solvents accelerate SN2 reactions", 13),
    ]
    ink_lists = []
    annot_boxes = []
    for sx, sy, sw, sh, lp in [
        (90, 290, 74, 17, 6), (172, 288, 66, 16, 5), (246, 291, 62, 16, 5),
        (96, 256, 86, 16, 6), (190, 255, 70, 15, 5), (105, 224, 92, 16, 6),
    ]:
        _, flat, bb = cursive_word_stroke(rng, sx, sy, sw, sh, loops=lp)
        ink_lists.append(flat)
        annot_boxes.append(pdf_bbox_to_topleft(bb, ph))
    annots = [
        {"rect": [60, 195, 360, 330], "inkLists": ink_lists},
        # Single tiny stray 1pt dot annotation (should be ignored)
        {"rect": [700, 100, 701, 101], "inkLists": [[700.2, 100.2, 700.8, 100.7]]},
    ]
    save(
        "vec-eval-03-annot-ink-slide", "eval", True, "mixed-annot-ink", "slides", "annot-ink",
        build_pdf(pw, ph, ops, ink_annots=annots), [union_boxes(annot_boxes)],
        "Held-out slide with 6-stroke /Subtype /Ink annotation plus 1 tiny stray dot annotation",
    )

    # ------------------------------------------------------------------
    # 9. vec-eval-04: Held-out slide + embedded raster handwritten math notes
    # ------------------------------------------------------------------
    pw, ph = 792, 612
    sticky_eval = make_handwritten_sticky_raster(
        2009,
        [
            "Bayes Rule derivation:",
            "P(A|B) = P(B|A) P(A) / P(B)",
            "Prior x Likelihood -> Posterior",
            "Normalize over all hypotheses",
            "Check independence assumption!",
        ],
    )
    ix, iy, iw, ih = 415, 95, 340, 385
    ops = [
        text_op(48, 545, "Probability: Conditional Inference", 20),
        text_op(56, 480, "- Joint probability factors via chain rule", 13),
        text_op(56, 444, "- Marginalization sums over latent states", 13),
        text_op(56, 408, "- Posterior updates prior with observed data", 13),
        f"q {iw} 0 0 {ih} {ix} {iy} cm /Im0 Do Q",
    ]
    save(
        "vec-eval-04-slide-raster-hw-crop", "eval", True, "mixed-raster-hw", "slides", "raster-in-pdf",
        build_pdf(pw, ph, ops, images=[sticky_eval]), [pdf_bbox_to_topleft((ix, iy, iw, ih), ph)],
        "Held-out typed slide with embedded raster handwritten math notes image",
    )

    # ==================================================================
    # HARD NEGATIVES (hasHandwriting = False)
    # ==================================================================

    # 10. neg-train-01: Bar + scatter plot with 60+ axis ticks, gridlines, filled bars & markers
    rng = random.Random(3001)
    pw, ph = 792, 612
    ops = [
        text_op(54, 550, "Experimental Throughput Across Cluster Sizes", 20),
        text_op(54, 520, "Measured jobs/sec across 16 configurations (dashed line = linear scaling).", 12),
        "q 0.9 w 0.15 0.15 0.18 RG",
        "90 95 m 730 95 l 90 95 m 90 475 l S",  # X and Y axes
    ]
    # 40 X-axis ticks + 25 Y-axis ticks = 65 axis ticks!
    for k in range(40):
        tx = 100 + k * 15.5
        ops.append(f"{tx:.1f} 95 m {tx:.1f} 88 l S")
    for k in range(25):
        ty = 105 + k * 14.5
        ops.append(f"90 {ty:.1f} m 83 {ty:.1f} l S")
    # Dashed horizontal gridlines
    ops.append("[4 4] 0 d 0.7 0.72 0.76 RG")
    for k in range(1, 9):
        gy = 95 + k * 45
        ops.append(f"90 {gy} m 730 {gy} l S")
    ops.append("[] 0 d")
    # 16 filled vertical bars
    ops.append("0.22 0.48 0.78 rg")
    for k in range(16):
        bx = 106 + k * 38
        bh = 55 + rng.randint(25, 290)
        ops.append(f"{bx} 96 22 {bh} re f")
    # 30 filled diamond scatter markers + straight polyline trend
    ops.append("0.82 0.25 0.2 rg")
    trend = []
    for k in range(30):
        sx = 108 + k * 20.5
        sy = 130 + k * 10 + rng.randint(-18, 18)
        ops.append(f"{sx:.1f} {sy+4:.1f} m {sx+4:.1f} {sy:.1f} l {sx:.1f} {sy-4:.1f} l {sx-4:.1f} {sy:.1f} l h f")
        trend.append((sx, sy))
    ops.append("1.2 w 0.82 0.25 0.2 RG")
    ops.append(f"{trend[0][0]:.1f} {trend[0][1]:.1f} m " + " ".join(f"{x:.1f} {y:.1f} l" for x, y in trend[1:]) + " S")
    ops.append("Q")
    save(
        "neg-train-01-scatter-bar-plot", "train", False, "negative-vector-chart", "slides", "vector",
        build_pdf(pw, ph, ops), [],
        "Hard-negative vector slide with bar/scatter plot, 65 axis ticks, dashed gridlines, filled bars, and markers",
    )

    # 11. neg-train-02: Circuit / flowchart schematic diagram
    pw, ph = 595, 842
    ops = [
        text_op(68, 770, "Figure 4.3: Feedback Control Block Diagram", 16),
        text_op(68, 742, "Closed-loop proportional-integral controller with sensor feedback path.", 11),
        "q 1.1 w 0.1 0.1 0.1 RG",
    ]
    # Closed rectangular blocks
    boxes = [(90, 520, 95, 48), (245, 520, 105, 48), (410, 520, 95, 48), (245, 360, 105, 48)]
    for bx, by, bw, bh in boxes:
        ops.append(f"{bx} {by} {bw} {bh} re S")
    # Orthogonal connecting wires + arrowheads
    wires = [
        (60, 544, 90, 544), (185, 544, 245, 544), (350, 544, 410, 544), (505, 544, 545, 544),
        (458, 520, 458, 384), (458, 384, 350, 384), (245, 384, 138, 384), (138, 384, 138, 520),
    ]
    for x0, y0, x1, y1 in wires:
        ops.append(f"{x0} {y0} m {x1} {y1} l S")
    # Dashed subsystem boundary
    ops.append("[5 3] 0 d 0.35 0.35 0.4 RG 225 338 145 250 re S [] 0 d")
    # Zigzag resistor symbols (straight line segments, zero curves)
    ops.append("0.1 0.1 0.1 RG")
    for ry in (250, 195):
        pts = [f"120 {ry} m 150 {ry} l"]
        for k in range(8):
            pts.append(f"{155 + k * 10} {ry + (9 if k % 2 == 0 else -9)} l")
        pts.append(f"240 {ry} l 275 {ry} l S")
        ops.append(" ".join(pts))
    # Filled junction dots
    ops.append("0.1 0.1 0.1 rg")
    for jx, jy in [(138, 544), (458, 544), (458, 384), (138, 384)]:
        ops.append(f"{jx-3} {jy-3} 6 6 re f")
    ops.append("Q")
    save(
        "neg-train-02-circuit-diagram", "train", False, "negative-vector-diagram", "book", "vector",
        build_pdf(pw, ph, ops), [],
        "Hard-negative vector circuit/control schematic with boxes, orthogonal wires, dashed boundary, and resistors",
    )

    # 12. neg-train-03: Multi-column ruled table + diagonally hatched callout box
    pw, ph = 595, 842
    ops = [
        text_op(68, 770, "Table 2.1: Material Thermal Conductivity Reference", 15),
        "q 0.8 w 0.2 0.2 0.2 RG",
    ]
    # 12-row x 5-col table grid
    for r in range(13):
        y = 730 - r * 26
        ops.append(f"68 {y} m 528 {y} l S")
    for c_x in (68, 178, 268, 358, 448, 528):
        ops.append(f"{c_x} 730 m {c_x} 418 l S")
    # Populate table cells with typed text
    rows_txt = [
        ("Material", "k (W/mK)", "Density", "Cp (J/kgK)", "Phase"),
        ("Copper", "401", "8960", "385", "Solid"),
        ("Aluminum", "237", "2700", "897", "Solid"),
        ("Silicon", "148", "2330", "700", "Solid"),
        ("Steel", "50.2", "7850", "490", "Solid"),
        ("Glass", "1.05", "2500", "840", "Solid"),
        ("Water", "0.60", "998", "4184", "Liquid"),
    ]
    for ri, cols in enumerate(rows_txt):
        for ci, val in enumerate(cols):
            ops.append(text_op(76 + ci * 92, 712 - ri * 26, val, 10))
    # Diagonally hatched callout box (45 parallel straight lines inside a rectangle)
    hx, hy, hw_box, hh_box = 90, 180, 410, 140
    ops.append(f"{hx} {hy} {hw_box} {hh_box} re S")
    for d in range(12, hw_box + hh_box, 12):
        x0 = hx + max(0, d - hh_box)
        y0 = hy + min(d, hh_box)
        x1 = hx + min(d, hw_box)
        y1 = hy + max(0, d - hw_box)
        ops.append(f"{x0:.1f} {y0:.1f} m {x1:.1f} {y1:.1f} l S")
    ops.append("Q")
    save(
        "neg-train-03-hatched-table", "train", False, "negative-vector-table", "book", "vector",
        build_pdf(pw, ph, ops), [],
        "Hard-negative vector page with multi-column ruled table and 45-line diagonally hatched box",
    )

    # 13. neg-train-04: Typed slide with embedded smooth-gradient landscape photo
    pw, ph = 792, 612
    photo = make_photo_landscape_raster(3004)
    ix, iy, iw, ih = 425, 115, 325, 340
    ops = [
        text_op(48, 545, "Atmospheric Scattering and Alpine Hydrology", 20),
        text_op(56, 480, "- Rayleigh scattering produces blue daytime skies", 13),
        text_op(56, 444, "- Snowpack melt regulates downstream watersheds", 13),
        text_op(56, 408, "- Elevation lowers atmospheric pressure exponentially", 13),
        f"q {iw} 0 0 {ih} {ix} {iy} cm /Im0 Do Q",
    ]
    save(
        "neg-train-04-slide-photo-image", "train", False, "negative-raster-photo", "slides", "raster-in-pdf",
        build_pdf(pw, ph, ops, images=[photo]), [],
        "Hard-negative typed slide with decorative smooth-gradient landscape photograph (~23% area, zero handwriting)",
    )

    # 14. neg-eval-01: Held-out dual-axis line chart with 70+ tick marks & dashed grid
    rng = random.Random(4001)
    pw, ph = 792, 612
    ops = [
        text_op(54, 550, "Frequency Response: Second-Order Butterworth Filter", 20),
        text_op(54, 520, "Gain attenuation (dB) and phase shift across 4 decades of frequency.", 12),
        "q 1.0 w 0.1 0.1 0.12 RG",
        "85 95 m 735 95 l 85 95 m 85 470 l 735 95 m 735 470 l S",
    ]
    # 50 bottom ticks + 24 left/right ticks = 74 ticks
    for k in range(50):
        tx = 95 + k * 12.8
        ops.append(f"{tx:.1f} 95 m {tx:.1f} 89 l S")
    for k in range(12):
        ty = 115 + k * 30
        ops.append(f"85 {ty} m 79 {ty} l S")
        ops.append(f"735 {ty} m 741 {ty} l S")
    # Dashed grid
    ops.append("[3 4] 0 d 0.72 0.74 0.78 RG")
    for k in range(1, 10):
        gx = 85 + k * 65
        ops.append(f"{gx} 95 m {gx} 470 l S")
    ops.append("[] 0 d")
    # Two clean polygonal response curves
    c1 = []
    c2 = []
    for k in range(45):
        x = 90 + k * 14.2
        y1 = 420 - 260 / (1.0 + math.exp(-(k - 24) * 0.28))
        y2 = 380 - 220 / (1.0 + math.exp(-(k - 18) * 0.22))
        c1.append((x, y1))
        c2.append((x, y2))
    ops.append("1.6 w 0.15 0.35 0.78 RG")
    ops.append(f"{c1[0][0]:.1f} {c1[0][1]:.1f} m " + " ".join(f"{x:.1f} {y:.1f} l" for x, y in c1[1:]) + " S")
    ops.append("[6 3] 0 d 0.78 0.25 0.22 RG")
    ops.append(f"{c2[0][0]:.1f} {c2[0][1]:.1f} m " + " ".join(f"{x:.1f} {y:.1f} l" for x, y in c2[1:]) + " S")
    ops.append("[] 0 d 0.2 0.2 0.2 RG 560 405 155 52 re S Q")
    save(
        "neg-eval-01-line-chart-ticks", "eval", False, "negative-vector-chart", "slides", "vector",
        build_pdf(pw, ph, ops), [],
        "Held-out hard-negative dual-axis line chart with 74 axis ticks, dashed grid, and response curves",
    )

    # 15. neg-eval-02: Held-out geometric schematic with concentric circles, polygons, hatching
    pw, ph = 595, 842
    ops = [
        text_op(68, 770, "Appendix B: Planar Truss and Circle Geometry", 16),
        text_op(68, 742, "Regular inscribed polygons and symmetric cross-bracing.", 11),
        "q 1.0 w 0.15 0.15 0.18 RG",
    ]
    # 5 concentric circles via 4 cubic Beziers each (closed geometric circles!)
    cx, cy = 295, 520
    k_bez = 0.55228475
    for rad in (40, 75, 110, 145, 180):
        kr = rad * k_bez
        ops.append(
            f"{cx+rad:.1f} {cy:.1f} m "
            f"{cx+rad:.1f} {cy+kr:.1f} {cx+kr:.1f} {cy+rad:.1f} {cx:.1f} {cy+rad:.1f} c "
            f"{cx-kr:.1f} {cy+rad:.1f} {cx-rad:.1f} {cy+kr:.1f} {cx-rad:.1f} {cy:.1f} c "
            f"{cx-rad:.1f} {cy-kr:.1f} {cx-kr:.1f} {cy-rad:.1f} {cx:.1f} {cy-rad:.1f} c "
            f"{cx+kr:.1f} {cy-rad:.1f} {cx+rad:.1f} {cy-kr:.1f} {cx+rad:.1f} {cy:.1f} c h S"
        )
    # 12 radial spokes + truss triangles below
    for a in range(12):
        th = a * math.pi / 6.0
        ops.append(f"{cx} {cy} m {cx + 180*math.cos(th):.1f} {cy + 180*math.sin(th):.1f} l S")
    # Truss below
    for i in range(6):
        x0 = 95 + i * 65
        ops.append(f"{x0} 180 m {x0+65} 180 l {x0+32.5:.1f} 255 l h S")
        ops.append(f"{x0+32.5:.1f} 255 m {x0+97.5:.1f} 255 l S")
    ops.append("Q")
    save(
        "neg-eval-02-geometric-schematic", "eval", False, "negative-vector-diagram", "book", "vector",
        build_pdf(pw, ph, ops), [],
        "Held-out hard-negative geometric schematic with concentric Bezier circles, radial spokes, and truss triangles",
    )

    # 16. neg-eval-03: Held-out slide with embedded clean raster bar chart (no handwriting)
    pw, ph = 792, 612
    chart = make_clean_chart_raster(4003)
    ix, iy, iw, ih = 420, 110, 330, 345
    ops = [
        text_op(48, 545, "Quarterly Benchmark Comparison", 20),
        text_op(56, 480, "- Median latency across 8 hardware targets", 13),
        text_op(56, 444, "- Normalized against single-thread baseline", 13),
        text_op(56, 408, "- Memory footprint stays below 128 MB cap", 13),
        f"q {iw} 0 0 {ih} {ix} {iy} cm /Im0 Do Q",
    ]
    save(
        "neg-eval-03-slide-chart-image", "eval", False, "negative-raster-diagram", "slides", "raster-in-pdf",
        build_pdf(pw, ph, ops, images=[chart]), [],
        "Held-out hard-negative typed slide with clean raster bar chart image (zero handwriting)",
    )

    # 17. neg-eval-04: Clean digital textbook page with header rule, bullets, small logo box
    pw, ph = 595, 842
    ops = [
        text_op(68, 770, "Chapter 9: Graph Shortest Paths", 18),
        "q 1.2 w 0.2 0.2 0.2 RG 68 758 m 528 758 l S Q",
    ]
    clean_lines = [
        "Given a weighted directed graph G = (V, E) with nonnegative edge weights,",
        "Dijkstra algorithm maintains a priority queue of tentative distances.",
        "Each vertex is settled once when extracted with minimum distance.",
        "Using a binary heap gives O((V + E) log V) worst-case running time.",
        "Bellman-Ford relaxes every edge |V| - 1 times to handle negative weights.",
        "If any edge still relaxes on pass |V|, a negative cycle is reachable.",
        "All-pairs shortest paths are computed cleanly via Floyd-Warshall DP.",
        "A* search adds an admissible heuristic h(v) to focus exploration.",
        "Consistent heuristics ensure each expanded node reaches optimal cost.",
        "Verify nonnegative weights before choosing Dijkstra over Bellman-Ford.",
    ]
    for i, line in enumerate(clean_lines):
        ops.append(text_op(84 if i % 3 == 1 else 68, 725 - i * 26, line, 11))
        if i % 3 == 1:
            ops.append(f"q 0.1 0.1 0.1 rg 73 {728 - i * 26} 4 4 re f Q")
    # Small decorative publisher logo box in bottom-right corner
    ops.append("q 0.9 w 0.3 0.3 0.35 RG 488 52 38 24 re S 494 58 26 12 re S Q")
    save(
        "neg-eval-04-clean-digital-book", "eval", False, "negative-printed-digital", "book", "clean-digital",
        build_pdf(pw, ph, ops), [],
        "Held-out clean digital textbook page with header rule, bullet squares, and small logo box",
    )

    manifest = {
        "schemaVersion": 1,
        "generator": "tools/make-hw-detect-fixtures.py",
        "count": len(entries),
        "entries": entries,
    }
    mpath = os.path.join(dest, "MANIFEST.json")
    with open(mpath, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(manifest, fh, indent=2)
        fh.write("\n")
    return entries


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--dest", default=DEFAULT_DEST, help="output directory (default: vendor/hw/detect-corpus/pdfs)")
    args = ap.parse_args(argv)
    try:
        import PIL  # noqa: F401
    except ImportError:
        raise SystemExit("Pillow is required: pip install pillow")
    entries = generate_all(os.path.normpath(os.path.abspath(args.dest)))
    pos = sum(1 for e in entries if e["hasHandwriting"])
    neg = len(entries) - pos
    tr = sum(1 for e in entries if e["split"] == "train")
    ev = len(entries) - tr
    print(f"Generated {len(entries)} PDF fixtures ({pos} positive, {neg} hard-negative; {tr} train, {ev} eval) in {args.dest}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
