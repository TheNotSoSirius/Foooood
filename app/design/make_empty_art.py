"""Draws Foooood's empty-state illustrations (original, flat, warm): basket, fridge, bowl, pot.

pip install cairocffi; python3 make_empty_art.py <outdir>
Each is 480x360 px with a transparent background, used at 160x120 pt (@3x) in the app.
"""
import math
import sys

import cairocffi as cairo

W, H = 480, 360
INK = (0.36, 0.23, 0.13)        # warm brown outline
SAFFRON = (0.91, 0.54, 0.17)
SAFFRON_DARK = (0.77, 0.40, 0.10)
HERB = (0.25, 0.57, 0.31)
HERB_LIGHT = (0.45, 0.72, 0.42)
CHILI = (0.85, 0.33, 0.29)
CREAM = (1.0, 0.96, 0.89)
STEEL = (0.80, 0.83, 0.86)
STEEL_DARK = (0.60, 0.64, 0.68)


def canvas():
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    ctx = cairo.Context(surface)
    ctx.set_line_join(cairo.LINE_JOIN_ROUND)
    ctx.set_line_cap(cairo.LINE_CAP_ROUND)
    return surface, ctx


def shadow(ctx, cx, cy, rx, ry):
    ctx.save()
    ctx.translate(cx, cy)
    ctx.scale(rx, ry)
    ctx.arc(0, 0, 1, 0, 2 * math.pi)
    ctx.restore()
    ctx.set_source_rgba(0.36, 0.23, 0.13, 0.12)
    ctx.fill()


def fill_stroke(ctx, color, width=6):
    ctx.set_source_rgb(*color)
    ctx.fill_preserve()
    ctx.set_source_rgb(*INK)
    ctx.set_line_width(width)
    ctx.stroke()


def rounded(ctx, x, y, w, h, r):
    ctx.new_sub_path()
    ctx.arc(x + w - r, y + r, r, -math.pi / 2, 0)
    ctx.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
    ctx.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
    ctx.arc(x + r, y + r, r, math.pi, 3 * math.pi / 2)
    ctx.close_path()


def sparkle(ctx, x, y, s, color=SAFFRON):
    ctx.move_to(x, y - s)
    ctx.curve_to(x + s * 0.15, y - s * 0.15, x + s * 0.15, y - s * 0.15, x + s, y)
    ctx.curve_to(x + s * 0.15, y + s * 0.15, x + s * 0.15, y + s * 0.15, x, y + s)
    ctx.curve_to(x - s * 0.15, y + s * 0.15, x - s * 0.15, y + s * 0.15, x - s, y)
    ctx.curve_to(x - s * 0.15, y - s * 0.15, x - s * 0.15, y - s * 0.15, x, y - s)
    ctx.set_source_rgb(*color)
    ctx.fill()


def leaf(ctx, x, y, length, angle, color=HERB):
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(angle)
    ctx.move_to(0, 0)
    ctx.curve_to(length * 0.3, -length * 0.35, length * 0.8, -length * 0.3, length, 0)
    ctx.curve_to(length * 0.8, length * 0.3, length * 0.3, length * 0.35, 0, 0)
    ctx.close_path()
    fill_stroke(ctx, color, 5)
    ctx.move_to(length * 0.1, 0)
    ctx.line_to(length * 0.8, 0)
    ctx.set_line_width(3)
    ctx.stroke()
    ctx.restore()


def basket(path):
    s, ctx = canvas()
    shadow(ctx, 240, 300, 150, 18)
    # handle
    ctx.arc(240, 170, 105, math.pi * 1.05, math.pi * 1.95)
    ctx.set_source_rgb(*INK)
    ctx.set_line_width(22)
    ctx.stroke()
    ctx.arc(240, 170, 105, math.pi * 1.05, math.pi * 1.95)
    ctx.set_source_rgb(*SAFFRON_DARK)
    ctx.set_line_width(12)
    ctx.stroke()
    # leaves peeking out
    leaf(ctx, 220, 165, 70, -2.2, HERB)
    leaf(ctx, 250, 168, 62, -1.0, HERB_LIGHT)
    # body
    ctx.move_to(105, 165)
    ctx.line_to(375, 165)
    ctx.line_to(345, 295)
    ctx.line_to(135, 295)
    ctx.close_path()
    fill_stroke(ctx, SAFFRON)
    # weave
    ctx.save()
    ctx.move_to(105, 165); ctx.line_to(375, 165); ctx.line_to(345, 295); ctx.line_to(135, 295); ctx.close_path()
    ctx.clip()
    ctx.set_source_rgb(*SAFFRON_DARK)
    ctx.set_line_width(5)
    for y in (205, 245):
        ctx.move_to(90, y); ctx.line_to(390, y); ctx.stroke()
    for x in range(140, 360, 44):
        ctx.move_to(x, 165); ctx.line_to(x + (240 - x) * 0.12, 295); ctx.stroke()
    ctx.restore()
    # rim
    rounded(ctx, 92, 150, 296, 28, 14)
    fill_stroke(ctx, SAFFRON_DARK)
    sparkle(ctx, 80, 95, 16)
    sparkle(ctx, 405, 120, 11, HERB)
    sparkle(ctx, 390, 60, 7)
    s.write_to_png(path)


def fridge(path):
    s, ctx = canvas()
    shadow(ctx, 240, 322, 120, 14)
    rounded(ctx, 160, 30, 160, 290, 26)
    fill_stroke(ctx, CREAM)
    ctx.move_to(160, 130); ctx.line_to(320, 130)
    ctx.set_line_width(6); ctx.set_source_rgb(*INK); ctx.stroke()
    # handles
    for y0, y1 in ((70, 110), (150, 215)):
        ctx.move_to(290, y0); ctx.line_to(290, y1)
        ctx.set_line_width(12); ctx.set_source_rgb(*INK); ctx.stroke()
        ctx.move_to(290, y0); ctx.line_to(290, y1)
        ctx.set_line_width(5); ctx.set_source_rgb(*STEEL); ctx.stroke()
    # magnets: a little note and a leaf
    ctx.save(); ctx.translate(205, 175); ctx.rotate(-0.12)
    rounded(ctx, -28, -24, 56, 48, 6); fill_stroke(ctx, (1, 1, 1), 4)
    ctx.set_source_rgb(*SAFFRON_DARK); ctx.set_line_width(4)
    for y in (-8, 4, 14):
        ctx.move_to(-16, y); ctx.line_to(14 if y < 14 else 2, y); ctx.stroke()
    ctx.restore()
    ctx.arc(205, 152, 7, 0, 2 * math.pi); fill_stroke(ctx, CHILI, 3)
    leaf(ctx, 200, 80, 44, -0.5, HERB_LIGHT)
    # feet
    for x in (185, 295):
        rounded(ctx, x - 12, 318, 24, 10, 4); fill_stroke(ctx, STEEL_DARK, 4)
    sparkle(ctx, 120, 80, 14)
    sparkle(ctx, 355, 230, 10, HERB)
    sparkle(ctx, 360, 70, 7)
    s.write_to_png(path)


def bowl(path):
    s, ctx = canvas()
    shadow(ctx, 240, 305, 140, 16)
    # steam
    ctx.set_source_rgba(*SAFFRON_DARK, 0.55)
    ctx.set_line_width(8)
    for x in (195, 240, 285):
        ctx.move_to(x, 140)
        ctx.curve_to(x - 22, 115, x + 22, 95, x, 65)
        ctx.stroke()
    # bowl
    ctx.move_to(110, 170)
    ctx.curve_to(115, 260, 170, 295, 240, 295)
    ctx.curve_to(310, 295, 365, 260, 370, 170)
    ctx.close_path()
    fill_stroke(ctx, SAFFRON)
    ctx.save()
    ctx.translate(240, 170); ctx.scale(130, 22)
    ctx.arc(0, 0, 1, 0, 2 * math.pi)
    ctx.restore()
    fill_stroke(ctx, (0.94, 0.72, 0.30))
    # band on the bowl
    ctx.move_to(130, 215); ctx.curve_to(180, 240, 300, 240, 350, 215)
    ctx.set_source_rgb(*SAFFRON_DARK); ctx.set_line_width(6); ctx.stroke()
    # bookmark ribbon over the rim
    ctx.move_to(318, 158); ctx.line_to(348, 158); ctx.line_to(348, 238); ctx.line_to(333, 225); ctx.line_to(318, 238); ctx.close_path()
    fill_stroke(ctx, CHILI, 5)
    leaf(ctx, 205, 168, 40, -0.4, HERB_LIGHT)
    sparkle(ctx, 95, 95, 15)
    sparkle(ctx, 395, 105, 10, HERB)
    s.write_to_png(path)


def pot(path):
    s, ctx = canvas()
    shadow(ctx, 230, 305, 140, 16)
    # body
    rounded(ctx, 125, 150, 210, 150, 34)
    fill_stroke(ctx, SAFFRON)
    ctx.move_to(125, 200); ctx.line_to(335, 200)
    ctx.set_source_rgb(*SAFFRON_DARK); ctx.set_line_width(6); ctx.stroke()
    # handles
    for x, d in ((125, -1), (335, 1)):
        rounded(ctx, x + (d * 4 if d > 0 else -40), 170, 36, 22, 10); fill_stroke(ctx, SAFFRON_DARK, 5)
    # tilted lid, asleep
    ctx.save(); ctx.translate(232, 140); ctx.rotate(-0.14)
    rounded(ctx, -115, -14, 230, 26, 13); fill_stroke(ctx, SAFFRON_DARK)
    rounded(ctx, -22, -38, 44, 26, 10); fill_stroke(ctx, INK, 4)
    ctx.restore()
    # sleepy eyes and smile
    ctx.set_source_rgb(*INK); ctx.set_line_width(6)
    for x in (195, 265):
        ctx.arc(x, 238, 14, 0.15 * math.pi, 0.85 * math.pi); ctx.stroke()
    ctx.arc(230, 262, 12, 0.2 * math.pi, 0.8 * math.pi); ctx.stroke()
    # z z z
    ctx.select_font_face("sans-serif", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
    for x, y, size in ((350, 120, 30), (380, 85, 38), (415, 45, 46)):
        ctx.set_font_size(size); ctx.move_to(x, y); ctx.set_source_rgb(*HERB); ctx.show_text("z")
    sparkle(ctx, 85, 110, 14)
    s.write_to_png(path)


if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else "."
    basket(f"{out}/EmptyBasket.png")
    fridge(f"{out}/EmptyFridge.png")
    bowl(f"{out}/EmptyBowl.png")
    pot(f"{out}/SleepyPot.png")
