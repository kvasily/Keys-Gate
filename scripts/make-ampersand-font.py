#!/usr/bin/env python3
"""Draws Key's Gate's own "&" and writes it as two one-character fonts.

The app's windows put these fonts first in their font lists (see KeysGate Ampersand in
src/renderer/styles.css); terminals do not. Only needed when the drawing changes:

    pip install fonttools shapely brotli
    python3 scripts/make-ampersand-font.py
"""
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from shapely.geometry import LineString
from shapely.geometry.polygon import orient

OUT = Path(__file__).resolve().parent.parent / "src/renderer/fonts"
EM = 2048

# The pen's path, x right and y down: a line from the top right, two open curves bulging left,
# and a tail to the bottom left. Each curve is a cubic Bezier (four points).
PATH = [
    ((201, 10), (187, 38), (170, 70), (156, 100)),
    ((156, 100), (150, 90), (132, 91), (118, 91)),
    ((118, 91), (88, 93), (66, 112), (66, 131)),
    ((66, 131), (66, 153), (100, 162), (131, 171)),
    ((131, 171), (108, 171), (90, 168), (72, 170)),
    ((72, 170), (44, 173), (32, 190), (32, 210)),
    ((32, 210), (34, 232), (78, 248), (120, 250)),
    ((120, 250), (100, 268), (80, 294), (62, 320)),
]
LEFT, RIGHT, TOP, BOTTOM = 32, 201, 10, 320


def centerline(steps=16):
    points = [PATH[0][0]]
    for a, b, c, d in PATH:
        for i in range(1, steps + 1):
            t = i / steps
            u = 1 - t
            points.append(tuple(u**3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t**3 * d[k] for k in (0, 1)))
    return points


def build(family, file, advance, pen, top, bottom, side):
    """advance, pen, top, bottom and side are in thousandths of the font size."""
    unit = EM / 1000
    half = pen / 2
    sx = (advance - 2 * side - pen) / (RIGHT - LEFT)
    sy = (top - bottom - pen) / (BOTTOM - TOP)
    line = LineString([((side + half + (x - LEFT) * sx) * unit, (bottom + half + (BOTTOM - y) * sy) * unit) for x, y in centerline()])
    outline = orient(line.buffer(half * unit, quad_segs=6).simplify(1.5), sign=-1)

    glyph = TTGlyphPen(None)
    for ring in (outline.exterior, *outline.interiors):
        points = [(round(x), round(y)) for x, y in ring.coords[:-1]]
        glyph.moveTo(points[0])
        for p in points[1:]:
            glyph.lineTo(p)
        glyph.closePath()
    amp, empty = glyph.glyph(), TTGlyphPen(None).glyph()

    width = round(advance * unit)
    fb = FontBuilder(EM, isTTF=True)
    fb.setupGlyphOrder([".notdef", "ampersand"])
    fb.setupCharacterMap({0x26: "ampersand"})
    fb.setupGlyf({".notdef": empty, "ampersand": amp})
    fb.setupHorizontalMetrics({".notdef": (width, 0), "ampersand": (width, amp.xMin)})
    # Kept low so that a line holding an "&" is no taller than its neighbours.
    ascent, descent = round(0.8 * EM), round(0.2 * EM)
    fb.setupHorizontalHeader(ascent=ascent, descent=-descent)
    fb.setupNameTable({"familyName": family, "styleName": "Regular"})
    fb.setupOS2(sTypoAscender=ascent, sTypoDescender=-descent, sTypoLineGap=0, usWinAscent=ascent, usWinDescent=descent)
    fb.setupPost()
    fb.font["head"].created = fb.font["head"].modified = 3_849_000_000  # the same bytes on every run
    fb.font.recalcTimestamp = False
    fb.font.flavor = "woff2"
    OUT.mkdir(parents=True, exist_ok=True)
    fb.save(OUT / file)
    print(OUT / file, (OUT / file).stat().st_size, "bytes")


build("KeysGate Ampersand", "ampersand.woff2", advance=680, pen=74, top=840, bottom=-160, side=50)
# As wide as the letters of Menlo and DejaVu Sans Mono, so that columns still line up.
build("KeysGate Ampersand Mono", "ampersand-mono.woff2", advance=602, pen=74, top=840, bottom=-160, side=30)
