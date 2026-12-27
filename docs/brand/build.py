#!/usr/bin/env python3
"""Cuts every Code Beaver brand asset out of the approved board (board.png) and traces it to SVG.

    pip install numpy scipy pillow vtracer resvg-py
    python3 docs/brand/build.py

Nothing is redrawn: each asset is a region of the board, snapped to the brand colours.
"""
import base64
import io
import pathlib
import re
import tempfile

import numpy as np
import resvg_py
import vtracer
from PIL import Image, ImageDraw
from scipy import ndimage

OUT = pathlib.Path(__file__).resolve().parent
ROOT = OUT.parents[1]
BOARD = Image.open(OUT / "board.png").convert("RGB")
CREAM, NAVY, KEY = (244, 241, 233), (16, 35, 51), (255, 0, 255)
RING_MATCH, RING = (188, 86, 30), (199, 94, 34)  # matched darker so grain in the logs never reaches it
COLOURS = [
    CREAM, NAVY, (231, 119, 50), (219, 103, 39), RING_MATCH, (255, 210, 166),
    (102, 199, 160), (102, 119, 131), (163, 174, 182), (23, 80, 107),
]
DARK_ORANGES = [(219, 103, 39), RING_MATCH]
ZOOM = 4


def region(box, erase=None):
    """A board region, enlarged and reduced to flat brand colours with smooth outlines."""
    image = BOARD.crop(box)
    if erase:  # a board caption that falls inside the box
        x0, y0, x1, y1 = erase
        ImageDraw.Draw(image).rectangle((x0 - box[0], y0 - box[1], x1 - box[0], y1 - box[1]), fill=CREAM)
    image = image.resize((image.width * ZOOM, image.height * ZOOM), Image.LANCZOS)
    pixels = ndimage.gaussian_filter(np.asarray(image, np.float32), (1, 1, 0))
    palette = np.array(COLOURS, float)
    labels = np.argmin([((pixels - colour) ** 2).sum(axis=2) for colour in palette], axis=0)
    labels = whole_rings(even_oranges(labels))
    # A soft edge passes through in-between colours: drop those hairlines, then grow the real areas back.
    # The colours of the fine drawing (log outlines, rings, claws) keep their thin strokes.
    solid = np.zeros(labels.shape, bool)
    for index, colour in enumerate(COLOURS):
        radius = 1 if colour in (CREAM, NAVY) else 2 if colour in DARK_ORANGES else 4
        y, x = np.ogrid[-radius : radius + 1, -radius : radius + 1]
        disc = x * x + y * y <= radius * radius
        solid |= ndimage.binary_opening(np.pad(labels == index, 8, mode="edge"), disc)[8:-8, 8:-8]
    nearest = ndimage.distance_transform_edt(~solid, return_distances=False, return_indices=True)
    labels = labels[tuple(nearest)]
    share = [ndimage.gaussian_filter((labels == index).astype(np.float32), 1.8) for index in range(len(COLOURS))]
    palette[COLOURS.index(RING_MATCH)] = RING
    return Image.fromarray(palette.astype(np.uint8)[np.argmax(share, axis=0)])


def whole_rings(labels):
    """A small orange loop with only log end around it is a growth ring, whatever orange the grain gave it."""
    ring, peach = COLOURS.index(RING_MATCH), COLOURS.index((255, 210, 166))
    parts, _ = ndimage.label(np.isin(labels, [COLOURS.index(c) for c in DARK_ORANGES + [(231, 119, 50)]]))
    for part, box in enumerate(ndimage.find_objects(parts), 1):
        box = tuple(slice(max(side.start - 2, 0), side.stop + 2) for side in box)
        here = parts[box] == part
        if 60 < here.sum() < 20000:
            around = labels[box][ndimage.binary_dilation(here, iterations=2) & ~here]
            if (around == peach).mean() > 0.9:
                labels[box][here] = ring
    return labels


def even_oranges(labels):
    """The board's grain flips between the two close oranges: settle each flat area on one."""
    fur, bark = COLOURS.index((231, 119, 50)), COLOURS.index((219, 103, 39))
    either = (labels == fur) | (labels == bark)
    lean = ndimage.uniform_filter((labels == bark) * 1.0 - (labels == fur), 41)
    labels = np.where(either, np.where(lean > 0, bark, fur), labels)
    for one, other in ((bark, fur), (fur, bark)):
        parts, count = ndimage.label(labels == one)
        sizes = np.bincount(parts.ravel())
        touching = ndimage.binary_dilation(labels == other, iterations=2)
        flip = np.zeros(count + 1, bool)
        flip[np.unique(parts[touching])] = True
        flip &= sizes < 4000
        flip[0] = False
        labels[flip[parts]] = other
    return labels


def cut_out(image):
    """Marks the background reachable from the edges, so tracing can drop it."""
    image = image.copy()
    w, h = image.size
    edge = [(x, y) for x in range(0, w, 8) for y in (0, h - 1)] + [(x, y) for y in range(0, h, 8) for x in (0, w - 1)]
    for point in edge:
        if image.getpixel(point) == CREAM:
            ImageDraw.floodfill(image, point, KEY)
    return image


def trace(name, image, label):
    """One path per colour, so every fill is exactly a brand colour."""
    pixels = np.asarray(image)
    w, h = image.size
    paths = []
    colours, counts = np.unique(pixels.reshape(-1, 3), axis=0, return_counts=True)
    for colour in colours[np.argsort(-counts)]:
        if tuple(colour) == KEY:
            continue
        with tempfile.TemporaryDirectory() as work:
            source, target = pathlib.Path(work, "in.png"), pathlib.Path(work, "out.svg")
            Image.fromarray(np.where((pixels == colour).all(axis=2), 0, 255).astype(np.uint8)).convert("RGB").save(source)
            vtracer.Config(
                clustering="bw", mode="spline", filter_speckle=8,
                corner_threshold=60, length_threshold=4.0, splice_threshold=45, path_precision=1,
            ).convert_file(str(source), str(target))
            tags = re.findall(r"<path [^>]*/>", target.read_text())
        fill = "#%02x%02x%02x" % tuple(colour)
        body = "".join(re.sub(r' fill="[^"]*"', "", tag) for tag in tags)
        # The hairline stroke closes the seams between neighbouring colours.
        paths.append(f'<g fill="{fill}" stroke="{fill}" stroke-width="1">{body}</g>')
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w // ZOOM}" height="{h // ZOOM}" '
        f'viewBox="0 0 {w} {h}" role="img" aria-label="{label}">{"".join(paths)}</svg>\n'
    )
    (OUT / f"{name}.svg").write_text(svg)
    return svg


def png(svg, path, width):
    path.write_bytes(bytes(resvg_py.svg_to_bytes(svg_string=svg, width=width)))


mascot = trace("mascot", cut_out(region((42, 190, 832, 649), erase=(0, 0, 200, 204))), "Code Beaver mascot")
mark = trace("mark", cut_out(region((50, 17, 253, 125))), "Code Beaver")
icon = trace("icon", cut_out(region((903, 230, 1183, 510))), "Code Beaver")
logo = cut_out(region((50, 17, 1012, 127)))
split = (262 - 50) * ZOOM
letters = np.array(logo)
letters[:, split:][(letters[:, split:] == CREAM).all(axis=2)] = KEY  # see-through letter holes
trace("logo-light", Image.fromarray(letters), "Code Beaver")
# On dark pages the wordmark turns cream and the tail slate; the face keeps its colours.
navy = (letters == NAVY).all(axis=2)
letters[:, split:][navy[:, split:]] = CREAM
tail = np.zeros(navy.shape, bool)
tail[:, : 92 * ZOOM] = navy[:, : 92 * ZOOM]
letters[tail] = (163, 174, 182)
trace("logo-dark", Image.fromarray(letters), "Code Beaver")
scene = cut_out(region((26, 688, 1512, 1002), erase=(0, 688, 200, 722)))
TAGLINE = "Code Beaver: Reviews that outlive the chat."


def banner_svg(name, image, fill):
    svg = trace(name, image, TAGLINE)
    svg = re.sub(r"(<svg [^>]*>)", rf'\1<rect width="100%" height="100%" rx="80" fill="{fill}"/>', svg)
    (OUT / f"{name}.svg").write_text(svg)
    return svg


hero = banner_svg("hero", scene, "#f4f1e9")
# GitHub's dark theme gets the banner on navy, with the same swaps as logo-dark.
night = np.array(scene)
navy = (night == NAVY).all(axis=2)
cream = (night == CREAM).all(axis=2)
words = np.zeros(navy.shape, bool)
words[: 190 * ZOOM, 215 * ZOOM : 760 * ZOOM] = True
words[190 * ZOOM : 242 * ZOOM, 55 * ZOOM : 760 * ZOOM] = True
night[words & cream] = KEY
night[words & navy] = CREAM
parts, _ = ndimage.label(navy & ~words)
for part, (rows, cols) in enumerate(ndimage.find_objects(parts), 1):
    for x0, y0, x1, y1, slate in (
        (30, 88, 117, 182, (163, 174, 182)),  # the logo's tail
        (930, 22, 1030, 130, (163, 174, 182)),  # the big beaver's tail
        (1022, 102, 1168, 135, (102, 119, 131)),  # its paws, which would sink into the navy
    ):
        if x0 * ZOOM <= cols.start and cols.stop <= x1 * ZOOM and y0 * ZOOM <= rows.start and rows.stop <= y1 * ZOOM:
            night[parts == part] = slate
crosshatch, _ = ndimage.label(cream)
night[crosshatch == crosshatch[60 * ZOOM : 100 * ZOOM, 960 * ZOOM : 1000 * ZOOM].max()] = KEY
banner_svg("hero-dark", Image.fromarray(night), "#102333")

card = Image.new("RGB", (1280, 640), CREAM)
banner = Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_string=hero, width=1280)))).convert("RGBA")
top = 250
card.paste((23, 80, 107), (0, top + banner.height - 1, 1280, 640))  # the water runs to the bottom
card.paste(banner, (0, top), banner)
card.save(OUT / "social-card.png")

png(icon, OUT / "icon-512.png", 512)
png(icon, OUT / "favicon.png", 256)
png(mascot, ROOT / "packages/orca/assets/beaver-full.png", 400)
png(icon, ROOT / "packages/orca/assets/beaver.png", 160)  # outlined tail: reads on dark themes

# Explainer pages are single files, so the icon goes in as a data URI (Rust and TypeScript renderers).
uri = "data:image/png;base64," + base64.b64encode(bytes(resvg_py.svg_to_bytes(svg_string=icon, height=72))).decode()
(ROOT / "crates/cb-core/src/brand-mark.txt").write_text(uri)
(ROOT / "packages/opencode/plugins/code-beaver/src/modules/presentations/domain/brand-mark.ts").write_text(
    f'// Written by docs/brand/build.py.\nexport const BRAND_MARK =\n  "{uri}"\n'
)

beaver = ROOT / "packages/opencode/plugins/code-beaver/src/ui/shared/beaver"
(beaver / "beaver.svg").write_text(mascot)

# The one-row title strip: the mark centred in a 3:1 frame.
strip = Image.new("RGBA", (2172, 724))
art = Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_string=mark, height=724)))).convert("RGBA")
strip.paste(art, ((2172 - art.width) // 2, 0))
strip.save(beaver / "beaver-eyes-tails.png")


def grid(svg, width, height):
    """The art sampled to terminal pixels, bottom-aligned in a width x height grid."""
    art = Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_string=svg, width=width * 10)))).convert("RGBA")
    art = art.crop(art.getbbox())
    rows = min(height, round(art.height / 10))
    art = art.resize((width * 10, rows * 10), Image.LANCZOS)
    letters = {"a": (231, 119, 50), "b": (199, 94, 34), "c": (255, 210, 166), "d": NAVY, "h": CREAM}
    result = ["." * width] * (height - rows)
    for y in range(rows):
        line = ""
        for x in range(width):
            solid = [p for p in art.crop((x * 10, y * 10, x * 10 + 10, y * 10 + 10)).getdata() if p[3] > 127]
            near = [min(letters, key=lambda k: sum((p[i] - letters[k][i]) ** 2 for i in range(3))) for p in solid]
            line += max(letters, key=near.count) if len(solid) >= 45 else "."
        result.append(line)
    return result


sprites = beaver / "sprites.ts"
source = sprites.read_text()
# HEAD, the one the terminal shows, is placed by hand: sampling loses the teeth and the crosshatch.
for name, art, size in (("FULL", mascot, (40, 26)),):
    lines = "".join(f'  "{row}",\n' for row in grid(art, *size))
    source = re.sub(rf"(export const {name}: readonly string\[\] = \[\n).*?(\n\])", lambda m: m[1] + lines.rstrip("\n") + m[2], source, flags=re.S)
sprites.write_text(source)
