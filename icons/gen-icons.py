#!/usr/bin/env python3
"""Render the Codex Usage Monitor icons (16/48/128 PNG) procedurally.

Pillow-based — does not rely on qlmanage (which adds macOS thumbnail padding
that makes the icon render at ~1/3 size inside its canvas) or rsvg-convert
(not installed by default on macOS). Draws at 4x and downsamples with Lanczos
for crisp anti-aliased output at all toolbar sizes.

Run from this directory:
    python3 gen-icons.py
"""
from PIL import Image, ImageDraw
import math

try:
    LANCZOS = Image.Resampling.LANCZOS  # Pillow >= 9.1
except AttributeError:
    LANCZOS = Image.LANCZOS  # type: ignore[attr-defined]  # Pillow < 9.1

SCALE = 4
SIZE = 128 * SCALE
CENTER = SIZE // 2
BG_RADIUS = 24 * SCALE
HEX_RADIUS = 58 * SCALE
BRACKET_INNER = 15 * SCALE
BRACKET_TOP = 18 * SCALE
BRACKET_TIP = 27 * SCALE
BRACKET_WIDTH = 7 * SCALE

img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)

draw.rounded_rectangle((0, 0, SIZE - 1, SIZE - 1), radius=BG_RADIUS, fill="#1a1a1a")

hex_points = []
for i in range(6):
    angle = math.radians(-90 + 60 * i)
    x = CENTER + HEX_RADIUS * math.cos(angle)
    y = CENTER + HEX_RADIUS * math.sin(angle)
    hex_points.append((x, y))
draw.polygon(hex_points, fill="#10a37f", outline="#0c7c5f")

left_bracket = [
    (CENTER - BRACKET_INNER, CENTER - BRACKET_TOP),
    (CENTER - BRACKET_TIP,   CENTER),
    (CENTER - BRACKET_INNER, CENTER + BRACKET_TOP),
]
right_bracket = [
    (CENTER + BRACKET_INNER, CENTER - BRACKET_TOP),
    (CENTER + BRACKET_TIP,   CENTER),
    (CENTER + BRACKET_INNER, CENTER + BRACKET_TOP),
]
for pts in (left_bracket, right_bracket):
    draw.line(pts, fill="#1a1a1a", width=BRACKET_WIDTH, joint="curve")
    r = BRACKET_WIDTH // 2
    for (x, y) in (pts[0], pts[-1]):
        draw.ellipse((x - r, y - r, x + r, y + r), fill="#1a1a1a")

for size in (128, 48, 16):
    out = img.resize((size, size), LANCZOS)
    out.save(f"icon{size}.png")
    print(f"icon{size}.png ({size}x{size})")
