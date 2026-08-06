"""Generate a clean transparent .md document icon for Windows shell associations."""

from __future__ import annotations

import os
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "src-tauri" / "icons"
PREVIEW = ROOT / "preview"
SIZE = 1024

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\arialbd.ttf",
    r"C:\Windows\Fonts\segoeuib.ttf",
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\arial.ttf",
]


def load_font(size: int) -> ImageFont.ImageFont:
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def render_master() -> Image.Image:
    canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))

    margin_x = 150
    margin_y = 80
    left, top = margin_x, margin_y
    right, bottom = SIZE - margin_x, SIZE - margin_y
    radius = 22
    fold = 150

    # Soft drop shadow
    shadow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.rounded_rectangle(
        [left + 26, top + 34, right + 26, bottom + 34],
        radius=radius + 2,
        fill=(18, 22, 28, 72),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(26))
    canvas = Image.alpha_composite(canvas, shadow)

    shadow2 = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    sd2 = ImageDraw.Draw(shadow2)
    sd2.rounded_rectangle(
        [left + 8, top + 12, right + 8, bottom + 12],
        radius=radius,
        fill=(24, 28, 34, 36),
    )
    shadow2 = shadow2.filter(ImageFilter.GaussianBlur(8))
    canvas = Image.alpha_composite(canvas, shadow2)

    # Paper with top-left corner cut out for fold
    paper = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    pd = ImageDraw.Draw(paper)
    pd.rounded_rectangle(
        [left, top, right, bottom],
        radius=radius,
        fill=(252, 252, 250, 255),
        outline=(214, 216, 220, 255),
        width=2,
    )

    cut = Image.new("L", (SIZE, SIZE), 255)
    ImageDraw.Draw(cut).polygon(
        [(left - 2, top - 2), (left + fold + 2, top - 2), (left - 2, top + fold + 2)],
        fill=0,
    )
    rounded = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(rounded).rounded_rectangle(
        [left, top, right, bottom], radius=radius, fill=255
    )
    paper.putalpha(ImageChops.multiply(rounded, cut))

    # Underside triangle under the fold
    under = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(under).polygon(
        [
            (left, top + fold),
            (left + fold, top),
            (left + fold, top + fold),
        ],
        fill=(228, 229, 232, 255),
    )

    # Curl flap
    curl_shadow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(curl_shadow).polygon(
        [
            (left + fold + 2, top + 8),
            (left + 10, top + fold + 2),
            (left + int(fold * 0.72), top + int(fold * 0.72)),
        ],
        fill=(0, 0, 0, 42),
    )
    curl_shadow = curl_shadow.filter(ImageFilter.GaussianBlur(5))

    curl = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    cd = ImageDraw.Draw(curl)
    cd.polygon(
        [
            (left + fold, top),
            (left, top + fold),
            (left + int(fold * 0.22), top + int(fold * 0.22)),
        ],
        fill=(248, 248, 246, 255),
    )
    cd.line(
        [(left + fold, top), (left, top + fold)],
        fill=(168, 170, 176, 200),
        width=4,
    )
    cd.line(
        [
            (left + fold - 4, top + 6),
            (left + int(fold * 0.42), top + int(fold * 0.28)),
        ],
        fill=(255, 255, 255, 210),
        width=3,
    )

    canvas = Image.alpha_composite(canvas, under)
    canvas = Image.alpha_composite(canvas, paper)
    canvas = Image.alpha_composite(canvas, curl_shadow)
    canvas = Image.alpha_composite(canvas, curl)

    draw = ImageDraw.Draw(canvas)
    font_m = load_font(270)
    draw.text((left + 108, top + 150), "M", font=font_m, fill=(18, 20, 22, 255))

    font_label = load_font(44)
    label = ".md"
    lb = draw.textbbox((0, 0), label, font=font_label)
    lw, lh = lb[2] - lb[0], lb[3] - lb[1]
    draw.text(
        (left + 52, bottom - 78 - lh),
        label,
        font=font_label,
        fill=(148, 152, 158, 255),
    )

    return canvas


def render_small(size: int, master: Image.Image) -> Image.Image:
    if size >= 48:
        return master.resize((size, size), Image.Resampling.LANCZOS)

    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    m = max(1, size // 18)
    l = max(1, int(size * 0.16))
    t = max(1, int(size * 0.09))
    r = size - l
    b = size - t
    rad = max(1, size // 18)
    fold = max(3, size // 5)

    d.rounded_rectangle([l + m, t + m, r + m, b + m], radius=rad, fill=(0, 0, 0, 55))
    d.rounded_rectangle(
        [l, t, r, b],
        radius=rad,
        fill=(252, 252, 250, 255),
        outline=(208, 210, 214, 255),
    )
    d.polygon([(l, t), (l + fold, t), (l, t + fold)], fill=(0, 0, 0, 0))
    # punch corner
    corner = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    corner.paste(img)
    cpx = corner.load()
    for y in range(t, min(t + fold + 1, size)):
        for x in range(l, min(l + fold + 1, size)):
            if (x - l) + (y - t) <= fold:
                cpx[x, y] = (0, 0, 0, 0)
    img = corner
    d = ImageDraw.Draw(img)
    d.polygon(
        [(l, t + fold), (l + fold, t), (l + fold, t + fold)],
        fill=(228, 229, 232, 255),
    )
    d.polygon(
        [
            (l + fold, t),
            (l, t + fold),
            (l + max(1, fold // 4), t + max(1, fold // 4)),
        ],
        fill=(248, 248, 246, 255),
    )

    font_m = load_font(max(8, int(size * 0.36)))
    d.text((l + size * 0.10, t + size * 0.16), "M", font=font_m, fill=(18, 20, 22, 255))
    if size >= 24:
        font_label = load_font(max(6, int(size * 0.13)))
        d.text(
            (l + size * 0.08, b - size * 0.20),
            ".md",
            font=font_label,
            fill=(140, 144, 150, 255),
        )
    return img


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    PREVIEW.mkdir(parents=True, exist_ok=True)

    master = render_master()
    master_path = OUT_DIR / "md-file.png"
    master.save(master_path, "PNG", optimize=True)
    master.save(PREVIEW / "md-file-icon-clean-1024.png", "PNG", optimize=True)

    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    for s in sizes:
        icon = render_small(s, master)
        icon.save(OUT_DIR / f"md-file-{s}.png", "PNG", optimize=True)
        if s in (64, 128):
            icon.save(PREVIEW / f"md-file-icon-{s}.png", "PNG", optimize=True)

    ico_path = OUT_DIR / "md-file.ico"
    # Multi-size ICO for Windows Explorer
    master.resize((256, 256), Image.Resampling.LANCZOS).save(
        ico_path,
        format="ICO",
        sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)],
    )

    alpha = master.split()[-1]
    hist = alpha.histogram()
    print(f"master: {master_path} ({master_path.stat().st_size} bytes)")
    print(f"ico:    {ico_path} ({ico_path.stat().st_size} bytes)")
    print(f"alpha0={hist[0]} opaque={hist[255]} bbox={alpha.getbbox()}")
    print(f"corner={master.getpixel((2, 2))}")


if __name__ == "__main__":
    main()
