"""MarkFlow app icon — bold letter M on premium blue glass."""

from __future__ import annotations

import math
import os

from PIL import Image, ImageChops, ImageDraw, ImageFilter

SIZE = 1024
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT = os.path.join(ROOT, "app-icon.png")
PREVIEW_DIR = os.path.join(ROOT, "preview")
PREVIEW = os.path.join(PREVIEW_DIR, "app-icon-m-preview.png")
SVG_OUT = os.path.join(PREVIEW_DIR, "app-icon-m.svg")


def lerp(a, b, t):
    return a + (b - a) * t


def lerp_color(c1, c2, t):
    return tuple(int(lerp(a, b, t)) for a, b in zip(c1, c2))


def clamp(v, lo=0, hi=255):
    return max(lo, min(hi, int(v)))


def rounded_rect_mask(size, radius):
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).rounded_rectangle(
        [0, 0, size[0] - 1, size[1] - 1], radius=radius, fill=255
    )
    return m


def linear_gradient(size, c1, c2, angle_deg=150):
    img = Image.new("RGBA", size)
    px = img.load()
    w, h = size
    ang = math.radians(angle_deg)
    dx, dy = math.cos(ang), math.sin(ang)
    dots = [x * dx + y * dy for x, y in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1))]
    mn, mx = min(dots), max(dots)
    span = mx - mn + 1e-9
    for y in range(h):
        for x in range(w):
            t = ((x * dx + y * dy) - mn) / span
            px[x, y] = (*lerp_color(c1, c2, t), 255)
    return img


def radial(size, center, radius, color, peak=80, power=2.0):
    layer = Image.new("RGBA", size, (0, 0, 0, 0))
    px = layer.load()
    cx, cy = center
    cr, cg, cb = color
    r = max(radius, 1)
    for y in range(size[1]):
        dy = y - cy
        for x in range(size[0]):
            dx = x - cx
            d = math.sqrt(dx * dx + dy * dy) / r
            if d >= 1:
                continue
            a = (1 - d) ** power
            px[x, y] = (cr, cg, cb, clamp(peak * a))
    return layer


def soft_shadow(mask, blur=36, opacity=90, offset=(0, 16), color=(0, 0, 0)):
    alpha = mask.point(lambda p: int(p * opacity / 255))
    layer = Image.new("RGBA", mask.size, (*color, 255))
    layer.putalpha(alpha)
    layer = layer.filter(ImageFilter.GaussianBlur(blur))
    out = Image.new("RGBA", mask.size, (0, 0, 0, 0))
    out.paste(layer, offset, layer)
    return out


def round_mask_corners(mask, radius):
    """Intersect mask with its own slightly blurred version for softer corners."""
    soft = mask.filter(ImageFilter.GaussianBlur(radius))
    # re-boost center opacity
    return ImageChops.lighter(mask, soft).point(lambda p: min(255, int(p * 1.05)))


def render_m_mask(size, cx, cy, scale):
    """
    Optically balanced bold M.
    - thicker legs for small-size clarity
    - slightly raised optical center
    - rounded terminals via supersample + blur
    """
    ss = 4
    S = size[0] * ss
    m = Image.new("L", (S, S), 0)
    d = ImageDraw.Draw(m)

    cx_s, cy_s, sc = cx * ss, cy * ss, scale * ss

    # Wider, bolder proportions (app-icon friendly)
    W = 0.62 * sc
    H = 0.58 * sc
    t = 0.182 * sc  # leg thickness
    L = cx_s - W / 2
    R = cx_s + W / 2
    top = cy_s - H / 2
    bot = cy_s + H / 2

    # Valley a touch above geometric mid for optical balance
    valley_outer = top + H * 0.56
    valley_inner = valley_outer + t * 0.84

    # Classic silhouette polygon with clean flat terminals
    pts = [
        (L, bot),
        (L, top),
        (L + t, top),
        (cx_s, valley_outer),
        (R - t, top),
        (R, top),
        (R, bot),
        (R - t, bot),
        (R - t, top + t * 1.05),
        (cx_s, valley_inner),
        (L + t, top + t * 1.05),
        (L + t, bot),
    ]
    d.polygon(pts, fill=255)

    # Soften geometry before downsample (keeps clean flat terminals)
    m = m.filter(ImageFilter.GaussianBlur(ss * 0.42))
    m = m.point(lambda p: 255 if p > 130 else int(p * 255 / 130) if p > 36 else 0)
    return m.resize(size, Image.Resampling.LANCZOS)


def render_plate_mask(size, cx, cy, side, radius_ratio=0.30):
    m = Image.new("L", size, 0)
    half = side / 2
    r = int(side * radius_ratio)
    ImageDraw.Draw(m).rounded_rectangle(
        [cx - half, cy - half, cx + half, cy + half],
        radius=r,
        fill=255,
    )
    # slight AA
    return m.filter(ImageFilter.GaussianBlur(0.6)).point(
        lambda p: min(255, int(p * 1.08))
    )


def edge_highlight(mask, dx=0, dy=3, blur=2.0, strength=0.75):
    edge = ImageChops.subtract(mask, ImageChops.offset(mask, dx, dy))
    edge = edge.filter(ImageFilter.GaussianBlur(blur))
    layer = Image.new("RGBA", mask.size, (255, 255, 255, 0))
    layer.putalpha(edge.point(lambda p: min(255, int(p * strength))))
    return layer


def write_svg():
    svg = """<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0.12" y1="0" x2="0.88" y2="1">
      <stop offset="0%" stop-color="#3b82f6"/>
      <stop offset="42%" stop-color="#2563eb"/>
      <stop offset="100%" stop-color="#0284c7"/>
    </linearGradient>
    <linearGradient id="plate" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#dbeafe" stop-opacity="0.14"/>
    </linearGradient>
    <linearGradient id="m" x1="0.1" y1="0" x2="0.3" y2="1">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="55%" stop-color="#f0f9ff"/>
      <stop offset="100%" stop-color="#bae6fd"/>
    </linearGradient>
    <filter id="ms" x="-25%" y="-25%" width="150%" height="150%">
      <feDropShadow dx="0" dy="16" stdDeviation="16" flood-color="#0c2a6b" flood-opacity="0.38"/>
    </filter>
    <clipPath id="sq">
      <rect width="1024" height="1024" rx="228" ry="228"/>
    </clipPath>
  </defs>
  <g clip-path="url(#sq)">
    <rect width="1024" height="1024" fill="url(#bg)"/>
    <circle cx="300" cy="240" r="300" fill="#fff" opacity="0.16"/>
    <circle cx="780" cy="800" r="280" fill="#22d3ee" opacity="0.14"/>
    <rect x="188" y="188" width="648" height="648" rx="194" fill="url(#plate)"/>
    <path filter="url(#ms)" fill="url(#m)" d="
      M286 760 V280 h118
      L512 560
      620 280 h118 V760 h-118 V470
      L512 700
      404 470 V760 Z"/>
  </g>
</svg>
"""
    with open(SVG_OUT, "w", encoding="utf-8") as f:
        f.write(svg)


def main():
    os.makedirs(PREVIEW_DIR, exist_ok=True)
    size = (SIZE, SIZE)
    cx = cy = SIZE // 2

    # --- Background: cleaner, richer blue (less muddy teal) ---
    bg = linear_gradient(size, (59, 130, 246), (2, 132, 199), angle_deg=148)
    canvas = bg.convert("RGBA")

    # Top-left specular bloom
    canvas = Image.alpha_composite(
        canvas,
        radial(size, (int(SIZE * 0.28), int(SIZE * 0.22)), int(SIZE * 0.58), (255, 255, 255), peak=88, power=2.2),
    )
    # Bottom-right cyan lift
    canvas = Image.alpha_composite(
        canvas,
        radial(size, (int(SIZE * 0.78), int(SIZE * 0.84)), int(SIZE * 0.48), (56, 189, 248), peak=48, power=2.0),
    )
    # Center brand pulse
    canvas = Image.alpha_composite(
        canvas,
        radial(size, (cx, cy), int(SIZE * 0.36), (37, 99, 235), peak=22, power=1.8),
    )

    # Soft vignette
    vig = Image.new("RGBA", size, (0, 0, 0, 0))
    vpx = vig.load()
    for y in range(SIZE):
        for x in range(SIZE):
            nx = (x - cx) / (SIZE * 0.58)
            ny = (y - cy) / (SIZE * 0.58)
            d = math.sqrt(nx * nx + ny * ny)
            if d > 0.72:
                a = clamp((d - 0.72) / 0.45 * 48)
                vpx[x, y] = (8, 28, 70, a)
    canvas = Image.alpha_composite(canvas, vig)

    # --- Frosted plate (clearer than before) ---
    plate_side = int(SIZE * 0.64)
    plate_cy = cy + int(SIZE * 0.008)
    plate_mask = render_plate_mask(size, cx, plate_cy, plate_side, radius_ratio=0.30)

    # layered shadows for floating glass
    canvas = Image.alpha_composite(
        canvas, soft_shadow(plate_mask, blur=48, opacity=55, offset=(0, 28), color=(8, 30, 70))
    )
    canvas = Image.alpha_composite(
        canvas, soft_shadow(plate_mask, blur=14, opacity=35, offset=(0, 8), color=(15, 50, 100))
    )

    # plate fill: brighter glass with vertical gradient
    plate = Image.new("RGBA", size, (0, 0, 0, 0))
    ppx = plate.load()
    half = plate_side / 2
    y0 = plate_cy - half
    for y in range(SIZE):
        t = max(0.0, min(1.0, (y - y0) / plate_side))
        col = lerp_color((255, 255, 255), (210, 230, 250), t)
        base_a = int(lerp(62, 40, t))  # more visible glass
        for x in range(SIZE):
            mv = plate_mask.getpixel((x, y))
            if mv > 6:
                ppx[x, y] = (*col, int(base_a * mv / 255))
    canvas = Image.alpha_composite(canvas, plate)

    # plate top sheen
    sheen = Image.new("RGBA", size, (0, 0, 0, 0))
    ImageDraw.Draw(sheen).ellipse(
        [
            cx - plate_side * 0.58,
            plate_cy - plate_side * 0.72,
            cx + plate_side * 0.58,
            plate_cy + plate_side * 0.02,
        ],
        fill=(255, 255, 255, 36),
    )
    sheen = sheen.filter(ImageFilter.GaussianBlur(30))
    sa = ImageChops.multiply(sheen.split()[-1], plate_mask)
    sheen.putalpha(sa)
    canvas = Image.alpha_composite(canvas, sheen)

    # crisp glass rim
    rim = plate_mask.filter(ImageFilter.FIND_EDGES).filter(ImageFilter.GaussianBlur(1.1))
    rim_layer = Image.new("RGBA", size, (255, 255, 255, 0))
    rim_layer.putalpha(rim.point(lambda p: min(255, int(p * 0.7))))
    canvas = Image.alpha_composite(canvas, rim_layer)
    # darker bottom rim for depth
    dark_rim = Image.new("RGBA", size, (30, 80, 140, 0))
    dark_rim.putalpha(
        ImageChops.subtract(plate_mask, ImageChops.offset(plate_mask, 0, -2))
        .filter(ImageFilter.GaussianBlur(1.5))
        .point(lambda p: min(255, int(p * 0.35)))
    )
    canvas = Image.alpha_composite(canvas, dark_rim)

    # --- Hero M ---
    m_scale = SIZE * 0.90
    m_cy = plate_cy - int(SIZE * 0.005)
    m_mask = render_m_mask(size, cx, m_cy, m_scale)

    # deep + contact shadows
    canvas = Image.alpha_composite(
        canvas, soft_shadow(m_mask, blur=30, opacity=95, offset=(0, 18), color=(10, 35, 85))
    )
    canvas = Image.alpha_composite(
        canvas, soft_shadow(m_mask, blur=7, opacity=45, offset=(0, 3), color=(20, 55, 110))
    )

    # M material: bright white with cool blue falloff (stronger contrast)
    m_body = linear_gradient(size, (255, 255, 255), (165, 220, 250), angle_deg=168)
    m_layer = Image.composite(m_body, Image.new("RGBA", size, (0, 0, 0, 0)), m_mask)

    # top specular edge
    m_layer = Image.alpha_composite(m_layer, edge_highlight(m_mask, 0, 4, 2.0, 0.9))
    # left rim light
    m_layer = Image.alpha_composite(m_layer, edge_highlight(m_mask, 3, 0, 1.6, 0.4))
    # right soft shade edge
    right_edge = ImageChops.subtract(m_mask, ImageChops.offset(m_mask, -3, 0))
    right_edge = right_edge.filter(ImageFilter.GaussianBlur(1.6))
    re = Image.new("RGBA", size, (40, 100, 160, 0))
    re.putalpha(right_edge.point(lambda p: min(255, int(p * 0.28))))
    m_layer = Image.alpha_composite(m_layer, re)

    # volumetric bottom shade
    shade = Image.new("RGBA", size, (0, 0, 0, 0))
    spx = shade.load()
    y_start = int(SIZE * 0.36)
    y_span = SIZE * 0.42
    for y in range(SIZE):
        t = max(0.0, (y - y_start) / y_span)
        a = int(min(58, t * 58))
        if a <= 0:
            continue
        for x in range(SIZE):
            mv = m_mask.getpixel((x, y))
            if mv > 10:
                spx[x, y] = (25, 75, 130, int(a * mv / 255))
    m_layer = Image.alpha_composite(m_layer, shade)

    # inner soft gloss on upper half of M
    gloss = Image.new("RGBA", size, (0, 0, 0, 0))
    ImageDraw.Draw(gloss).ellipse(
        [cx - SIZE * 0.28, m_cy - SIZE * 0.34, cx + SIZE * 0.28, m_cy + SIZE * 0.02],
        fill=(255, 255, 255, 40),
    )
    gloss = gloss.filter(ImageFilter.GaussianBlur(22))
    gloss.putalpha(ImageChops.multiply(gloss.split()[-1], m_mask))
    m_layer = Image.alpha_composite(m_layer, gloss)

    canvas = Image.alpha_composite(canvas, m_layer)

    # subtle under-glow (brand, not ribbon)
    canvas = Image.alpha_composite(
        canvas,
        radial(size, (cx, int(SIZE * 0.74)), int(SIZE * 0.26), (125, 211, 252), peak=32, power=2.2),
    )

    # global polish specular
    top_spec = Image.new("RGBA", size, (0, 0, 0, 0))
    ImageDraw.Draw(top_spec).ellipse(
        [-SIZE * 0.18, -SIZE * 0.48, SIZE * 1.18, SIZE * 0.46],
        fill=(255, 255, 255, 20),
    )
    canvas = Image.alpha_composite(canvas, top_spec.filter(ImageFilter.GaussianBlur(44)))

    # squircle
    icon_mask = rounded_rect_mask(size, int(SIZE * 0.223)).filter(
        ImageFilter.GaussianBlur(0.4)
    )
    final = Image.new("RGBA", size, (0, 0, 0, 0))
    final.paste(canvas, (0, 0))
    final.putalpha(icon_mask)
    final = final.filter(ImageFilter.UnsharpMask(radius=1.05, percent=60, threshold=2))

    final.save(OUT, "PNG", optimize=True)
    final.save(PREVIEW, "PNG", optimize=True)
    final.save(os.path.join(ROOT, "public", "app-icon.png"), "PNG", optimize=True)
    write_svg()

    for dim in (512, 256, 128, 64, 32):
        final.resize((dim, dim), Image.Resampling.LANCZOS).save(
            os.path.join(PREVIEW_DIR, f"app-icon-m-{dim}.png"), "PNG", optimize=True
        )

    print(f"Saved: {OUT}")
    print(f"Preview: {PREVIEW}")
    print(f"Mode: {final.size} {final.mode}")


if __name__ == "__main__":
    main()
