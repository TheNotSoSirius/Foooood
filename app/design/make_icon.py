"""Foooood app icon: a warm bowl of curry with a herb leaf and rising steam.
Original artwork drawn with cairo. Writes iOS (full-bleed, light / dark / tinted) and macOS (rounded tile) PNGs."""
import math
import sys
import cairocffi as cairo

OUT = sys.argv[1] if len(sys.argv) > 1 else "."

SAFFRON = (0.953, 0.584, 0.106)
SAFFRON_DEEP = (0.851, 0.392, 0.071)
GOLD = (0.886, 0.722, 0.290)
CHILI = (0.784, 0.216, 0.176)
CURRY = (0.902, 0.443, 0.137)
HERB = (0.247, 0.561, 0.306)
HERB_LIGHT = (0.424, 0.753, 0.478)
CREAM = (0.984, 0.965, 0.933)
CHARCOAL = (0.110, 0.090, 0.075)
CHARCOAL_2 = (0.200, 0.157, 0.125)


def rounded_rect(ctx, x, y, w, h, r):
    ctx.new_sub_path()
    ctx.arc(x + w - r, y + r, r, -math.pi / 2, 0)
    ctx.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
    ctx.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
    ctx.arc(x + r, y + r, r, math.pi, 3 * math.pi / 2)
    ctx.close_path()


def background(ctx, s, dark):
    g = cairo.LinearGradient(0, 0, 0, s)
    if dark:
        g.add_color_stop_rgb(0, *CHARCOAL_2)
        g.add_color_stop_rgb(1, *CHARCOAL)
    else:
        g.add_color_stop_rgb(0, *SAFFRON)
        g.add_color_stop_rgb(1, *SAFFRON_DEEP)
    ctx.set_source(g)
    ctx.paint()


def artwork(ctx, s, dark):
    """The bowl, curry, leaf and steam, drawn in a square of side s."""
    cx = s / 2
    ctx.save()
    ctx.translate(0, s * 0.035)  # optical centering
    # Steam: three soft curls.
    ctx.set_line_cap(cairo.LINE_CAP_ROUND)
    ctx.set_line_width(s * 0.034)
    steam = (*CREAM, 0.85) if not dark else (*SAFFRON, 0.9)
    ctx.set_source_rgba(*steam)
    for dx, top in ((-0.12, 0.25), (0.0, 0.21), (0.12, 0.25)):
        x = cx + dx * s
        bottom = s * 0.43
        mid = (bottom + s * top) / 2
        ctx.move_to(x, bottom)
        ctx.curve_to(x - s * 0.045, bottom - s * 0.04, x - s * 0.045, mid + s * 0.02, x, mid)
        ctx.curve_to(x + s * 0.045, mid - s * 0.02, x + s * 0.045, s * top + s * 0.04, x, s * top)
        ctx.stroke()

    rim_y = s * 0.52
    rx = s * 0.34  # bowl half-width
    # Curry surface (ellipse) peeking above the rim.
    ctx.save()
    ctx.translate(cx, rim_y)
    ctx.scale(rx * 0.92, s * 0.07)
    ctx.arc(0, 0, 1, 0, 2 * math.pi)
    ctx.restore()
    g = cairo.RadialGradient(cx - s * 0.06, rim_y - s * 0.02, s * 0.02, cx, rim_y, rx)
    g.add_color_stop_rgb(0, 0.83, 0.33, 0.13)
    g.add_color_stop_rgb(1, 0.62, 0.18, 0.09)
    ctx.set_source(g)
    ctx.fill()

    # Herb leaf on top of the curry.
    ctx.save()
    ctx.translate(cx + s * 0.03, rim_y - s * 0.03)
    ctx.rotate(-0.6)
    L = s * 0.17
    ctx.move_to(0, 0)
    ctx.curve_to(L * 0.3, -L * 0.42, L * 0.85, -L * 0.36, L, 0)
    ctx.curve_to(L * 0.85, L * 0.36, L * 0.3, L * 0.42, 0, 0)
    lg = cairo.LinearGradient(0, -L * 0.3, 0, L * 0.3)
    lg.add_color_stop_rgb(0, *HERB_LIGHT)
    lg.add_color_stop_rgb(1, *HERB)
    ctx.set_source(lg)
    ctx.fill()
    ctx.set_source_rgba(1, 1, 1, 0.45)
    ctx.set_line_width(s * 0.008)
    ctx.move_to(L * 0.08, 0)
    ctx.line_to(L * 0.88, 0)
    ctx.stroke()
    ctx.restore()
    # A red chili sliver beside it.
    ctx.save()
    ctx.translate(cx - s * 0.12, rim_y - s * 0.02)
    ctx.rotate(0.25)
    ctx.move_to(0, 0)
    ctx.curve_to(s * 0.03, -s * 0.03, s * 0.09, -s * 0.03, s * 0.12, s * 0.005)
    ctx.curve_to(s * 0.08, -s * 0.005, s * 0.03, s * 0.012, 0, 0)
    ctx.set_source_rgb(0.86, 0.23, 0.17)
    ctx.fill()
    ctx.restore()

    # Bowl body: a half-ellipse below the rim.
    ctx.move_to(cx - rx, rim_y)
    ctx.curve_to(cx - rx, rim_y + s * 0.26, cx + rx, rim_y + s * 0.26, cx + rx, rim_y)
    ctx.close_path()
    bg = cairo.LinearGradient(0, rim_y, 0, rim_y + s * 0.22)
    if dark:
        bg.add_color_stop_rgb(0, 0.96, 0.93, 0.88)
        bg.add_color_stop_rgb(1, 0.82, 0.77, 0.70)
    else:
        bg.add_color_stop_rgb(0, *CREAM)
        bg.add_color_stop_rgb(1, 0.92, 0.87, 0.80)
    ctx.set_source(bg)
    ctx.fill()
    # Gold band around the bowl.
    ctx.set_source_rgb(*GOLD)
    ctx.set_line_width(s * 0.022)
    ctx.move_to(cx - rx * 0.93, rim_y + s * 0.045)
    ctx.curve_to(cx - rx * 0.8, rim_y + s * 0.125, cx + rx * 0.8, rim_y + s * 0.125, cx + rx * 0.93, rim_y + s * 0.045)
    ctx.stroke()
    # Rim highlight.
    ctx.set_source_rgb(*GOLD)
    ctx.set_line_width(s * 0.016)
    ctx.move_to(cx - rx, rim_y)
    ctx.line_to(cx + rx, rim_y)
    ctx.stroke()
    # Little foot.
    rounded_rect(ctx, cx - s * 0.11, rim_y + s * 0.185, s * 0.22, s * 0.04, s * 0.015)
    ctx.set_source_rgb(*GOLD)
    ctx.fill()
    ctx.restore()


def ios(size, dark=False, tinted=False):
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
    ctx = cairo.Context(surf)
    if tinted:
        ctx.set_source_rgb(0, 0, 0)
        ctx.paint()
        artwork(ctx, size, dark=True)
    else:
        background(ctx, size, dark)
        artwork(ctx, size, dark)
    return surf


def mac(size):
    """macOS: rounded tile with margin and a soft shadow, as on the Dock."""
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
    ctx = cairo.Context(surf)
    inset = size * 0.098
    tile = size - 2 * inset
    r = tile * 0.225
    for i in range(6, 0, -1):  # shadow
        ctx.set_source_rgba(0, 0, 0, 0.035)
        rounded_rect(ctx, inset, inset + size * 0.012 + i * size * 0.002, tile, tile, r)
        ctx.fill()
    ctx.save()
    rounded_rect(ctx, inset, inset, tile, tile, r)
    ctx.clip()
    ctx.translate(inset, inset)
    background(ctx, tile, False)
    artwork(ctx, tile, False)
    ctx.restore()
    return surf


def to_gray(surf):
    """Tinted variant: grayscale (the system adds the tint)."""
    w, h = surf.get_width(), surf.get_height()
    data = surf.get_data()  # BGRA bytes
    buf = bytearray(bytes(data))
    for i in range(0, w * h * 4, 4):
        y = int(0.299 * buf[i + 2] + 0.587 * buf[i + 1] + 0.114 * buf[i])
        buf[i] = buf[i + 1] = buf[i + 2] = y
    data[:] = bytes(buf)
    surf.mark_dirty()
    return surf


if __name__ == "__main__":
    ios(1024).write_to_png(f"{OUT}/icon-ios.png")
    ios(1024, dark=True).write_to_png(f"{OUT}/icon-ios-dark.png")
    to_gray(ios(1024, tinted=True)).write_to_png(f"{OUT}/icon-ios-tinted.png")
    for px in (16, 32, 64, 128, 256, 512, 1024):
        mac(px).write_to_png(f"{OUT}/icon-mac-{px}.png")
    print("done")
