import math
import random
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = Path(r"f:\Project\xianshizhaohuan\public\targets")
OUT_DIR.mkdir(parents=True, exist_ok=True)
OUT_PNG = OUT_DIR / "summon-card.png"


def draw_star(draw: ImageDraw.ImageDraw, cx: float, cy: float, r_out: float, r_in: float, pts: int, fill, outline=None, rot=0.0):
    coords = []
    for i in range(pts * 2):
        ang = rot + i * math.pi / pts
        r = r_out if i % 2 == 0 else r_in
        coords.append((cx + math.cos(ang) * r, cy + math.sin(ang) * r))
    draw.polygon(coords, fill=fill, outline=outline)


def build_summon_card():
    S = 900
    cx = cy = S // 2
    img = Image.new("RGB", (S, S), (14, 19, 36))
    draw = ImageDraw.Draw(img)

    # Rich textured celestial background grid & asymmetric starfield (high FAST/FREAK feature density!)
    rng = random.Random(20260401)
    for y in range(28, S - 28, 36):
        for x in range(28, S - 28, 36):
            if (x + y) % 72 == 0:
                draw.line([(x - 5, y), (x + 5, y)], fill=(38, 54, 92), width=1)
                draw.line([(x, y - 5), (x, y + 5)], fill=(38, 54, 92), width=1)

    # Asymmetric constellation nodes & edges across 4 quadrants
    quad_colors = [
        (98, 196, 255),   # Q1 cyan
        (255, 198, 108),  # Q2 gold
        (244, 128, 176),  # Q3 rose
        (168, 152, 255),  # Q4 violet
    ]
    for q in range(4):
        qx = 1 if q in (0, 3) else -1
        qy = -1 if q in (0, 1) else 1
        col = quad_colors[q]
        nodes = []
        for _ in range(18 + q * 3):
            px = cx + qx * rng.randint(150, 405)
            py = cy + qy * rng.randint(150, 405)
            if math.hypot(px - cx, py - cy) > 250:
                nodes.append((px, py))
        for i in range(len(nodes) - 1):
            a, b = nodes[i], nodes[i + 1]
            if math.hypot(a[0] - b[0], a[1] - b[1]) < 150:
                draw.line([a, b], fill=(col[0] // 2, col[1] // 2, col[2] // 2), width=2)
        for idx, (px, py) in enumerate(nodes):
            r = 4 + (idx % 4) * 2
            if idx % 3 == 0:
                draw_star(draw, px, py, r + 4, r * 0.45, 4, fill=col)
            else:
                draw.ellipse([px - r, py - r, px + r, py + r], fill=col, outline=(255, 255, 255))

    # Crisp double outer ornamental border with asymmetric notches
    draw.rectangle([18, 18, S - 18, S - 18], outline=(228, 196, 122), width=6)
    draw.rectangle([34, 34, S - 34, S - 34], outline=(110, 188, 255), width=3)

    # Asymmetric border tick pattern (unique per edge)
    for i in range(24):
        t = 64 + i * ((S - 128) / 23)
        # Top: tall gold chevrons
        h = 18 if i % 2 == 0 else 10
        draw.line([(t, 18), (t, 18 + h)], fill=(255, 224, 156), width=3)
        # Bottom: double dots + diamonds
        draw.rectangle([t - 4, S - 32, t + 4, S - 24], fill=(120, 210, 255))
        # Left: stair blocks
        w = 10 + (i % 3) * 6
        draw.line([(18, t), (18 + w, t)], fill=(244, 148, 188), width=3)
        # Right: circles
        r = 3 + (i % 3) * 2
        draw.ellipse([S - 28 - r, t - r, S - 28 + r, t + r], outline=(186, 170, 255), width=2)

    # 4 Distinct Asymmetric Corner Crests (critical for unambiguous 360-deg MindAR pose!)
    # Top-Left: Crescent Moon + 5-pt star
    tlx, tly = 112, 112
    draw.ellipse([tlx - 56, tly - 56, tlx + 56, tly + 56], fill=(24, 36, 68), outline=(255, 212, 128), width=4)
    draw.ellipse([tlx - 34, tly - 34, tlx + 34, tly + 34], fill=(255, 224, 148))
    draw.ellipse([tlx - 16, tly - 38, tlx + 42, tly + 24], fill=(24, 36, 68))
    draw_star(draw, tlx + 18, tly - 8, 16, 7, 5, fill=(118, 214, 255))

    # Top-Right: Radiant Sunburst (12 rays)
    trx, try_ = S - 112, 112
    draw.ellipse([trx - 56, try_ - 56, trx + 56, try_ + 56], fill=(34, 24, 52), outline=(255, 132, 168), width=4)
    draw_star(draw, trx, try_, 44, 18, 12, fill=(255, 186, 98), outline=(255, 246, 210))
    draw.ellipse([trx - 14, try_ - 14, trx + 14, try_ + 14], fill=(255, 96, 128))

    # Bottom-Left: Geometric Compass Rose (8-point sharp crystal)
    blx, bly = 112, S - 112
    draw.rectangle([blx - 52, bly - 52, blx + 52, bly + 52], fill=(18, 40, 58), outline=(104, 224, 255), width=4)
    draw_star(draw, blx, bly, 44, 14, 4, fill=(104, 224, 255), rot=0)
    draw_star(draw, blx, bly, 32, 10, 4, fill=(255, 232, 168), rot=math.pi / 4)

    # Bottom-Right: Asymmetric Triple-Diamond Seal
    brx, bry = S - 112, S - 112
    draw.polygon([(brx, bry - 58), (brx + 58, bry), (brx, bry + 58), (brx - 58, bry)],
                 fill=(38, 24, 62), outline=(196, 168, 255), width=4)
    for dx, dy, c in [(-18, -10, (255, 124, 168)), (18, -10, (118, 214, 255)), (0, 20, (255, 218, 122))]:
        draw.polygon([(brx + dx, bry + dy - 16), (brx + dx + 14, bry + dy), (brx + dx, bry + dy + 16), (brx + dx - 14, bry + dy)], fill=c)

    # Central Summoning Magic Circle
    for r, w, col in [
        (338, 7, (118, 208, 255)),
        (318, 3, (255, 218, 138)),
        (268, 6, (240, 248, 255)),
        (252, 2, (118, 208, 255)),
        (178, 5, (255, 198, 112)),
        (122, 3, (244, 136, 180)),
    ]:
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=col, width=w)

    # Asymmetric rune band glyphs between r=268 and r=318
    for i in range(32):
        ang = (i / 32.0) * math.tau
        r_mid = 293
        gx = cx + math.cos(ang) * r_mid
        gy = cy + math.sin(ang) * r_mid
        mode = (i * 7 + 3) % 5
        if mode == 0:
            draw_star(draw, gx, gy, 13, 5, 4, fill=(255, 224, 140), rot=ang)
        elif mode == 1:
            draw.ellipse([gx - 9, gy - 9, gx + 9, gy + 9], outline=(118, 214, 255), width=3)
            draw.ellipse([gx - 3, gy - 3, gx + 3, gy + 3], fill=(255, 255, 255))
        elif mode == 2:
            tx1 = cx + math.cos(ang) * 274
            ty1 = cy + math.sin(ang) * 274
            tx2 = cx + math.cos(ang) * 312
            ty2 = cy + math.sin(ang) * 312
            draw.line([(tx1, ty1), (tx2, ty2)], fill=(255, 166, 198), width=4)
        elif mode == 3:
            pts = [
                (gx + math.cos(ang) * 12, gy + math.sin(ang) * 12),
                (gx + math.cos(ang + 2.2) * 11, gy + math.sin(ang + 2.2) * 11),
                (gx + math.cos(ang - 2.2) * 11, gy + math.sin(ang - 2.2) * 11),
            ]
            draw.polygon(pts, fill=(142, 232, 255))
        else:
            draw.rectangle([gx - 7, gy - 7, gx + 7, gy + 7], outline=(255, 220, 148), width=3)

    # Overlaid asymmetric sacred geometry polygons (pentagon + triangle + off-axis star)
    for sides, rad, rot, col, w in [
        (5, 250, -math.pi / 2, (124, 212, 255), 5),
        (3, 248, -math.pi / 2, (255, 206, 118), 5),
        (3, 248, math.pi / 2 + 0.18, (244, 128, 176), 4),
        (7, 176, -0.3, (236, 244, 255), 3),
    ]:
        pts = [(cx + math.cos(rot + k * math.tau / sides) * rad,
                cy + math.sin(rot + k * math.tau / sides) * rad) for k in range(sides)]
        for k in range(sides):
            draw.line([pts[k], pts[(k + 1) % sides]], fill=col, width=w)
            draw.ellipse([pts[k][0] - 8, pts[k][1] - 8, pts[k][0] + 8, pts[k][1] + 8],
                         fill=(14, 19, 36), outline=col, width=3)

    # Central asymmetric emblem (forward-pointing North arrow + ornate core)
    draw_star(draw, cx, cy, 92, 34, 8, fill=(26, 44, 82), outline=(124, 214, 255), rot=0.12)
    draw_star(draw, cx, cy, 62, 22, 5, fill=(255, 212, 128), outline=(255, 255, 255), rot=-math.pi / 2)
    # Forward orientation pointer ("FRONT" arrow pointing toward top)
    draw.polygon([(cx, cy - 156), (cx + 22, cy - 114), (cx, cy - 126), (cx - 22, cy - 114)],
                 fill=(255, 116, 152), outline=(255, 255, 255))

    # Bold high-contrast title text at top & bottom (adds strong asymmetric anchors!)
    try:
        font_lg = ImageFont.truetype(r"C:\Windows\Fonts\msyhbd.ttc", 36)
        font_sm = ImageFont.truetype(r"C:\Windows\Fonts\consolab.ttf", 22)
    except Exception:
        font_lg = ImageFont.load_default()
        font_sm = ImageFont.load_default()

    draw.text((cx, 66), "现 世 召 唤 阵", fill=(255, 232, 168), font=font_lg, anchor="mm")
    draw.text((cx, S - 66), "XIANSHI · AR 6DOF ANCHOR", fill=(136, 218, 255), font=font_sm, anchor="mm")

    img.save(OUT_PNG, "PNG", optimize=True)
    print(f"Generated high-feature summon card: {OUT_PNG} ({OUT_PNG.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    build_summon_card()
