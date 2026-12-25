import gzip
import json
import os
import struct
from pathlib import Path
from PIL import Image

SOURCE_MODELS = [
    {
        "id": "furina",
        "name": "芙宁娜",
        "subtitle": "芒性形态",
        "category": "原神",
        "accent": "#48a9ff",
        "pmx": r"F:\model\芙宁娜\【芙宁娜】.pmx",
    },
    {
        "id": "furina-ousia",
        "name": "芙宁娜 · 荒",
        "subtitle": "荒性形态",
        "category": "原神",
        "accent": "#4359e0",
        "pmx": r"F:\model\芙宁娜\【芙宁娜_荒】.pmx",
    },
    {
        "id": "camellya",
        "name": "椿",
        "subtitle": "湮灭共鸣者",
        "category": "鸣潮",
        "accent": "#e84566",
        "pmx": r"F:\model\椿_更新\椿.pmx",
    },
    {
        "id": "fioni",
        "name": "菲欧妮",
        "subtitle": "精选模型",
        "category": "精选角色",
        "accent": "#a675ff",
        "pmx": r"F:\model\菲欧妮\菲欧妮.pmx",
    },
    {
        "id": "claret",
        "name": "克拉蕾",
        "subtitle": "精选模型",
        "category": "精选角色",
        "accent": "#f06884",
        "pmx": r"F:\model\克拉蕾\克拉蕾.pmx",
    },
    {
        "id": "dania-white",
        "name": "达妮娅 · 白裙",
        "subtitle": "白裙形态",
        "category": "鸣潮",
        "accent": "#c8beff",
        "pmx": r"F:\model\达尼亚\鸣潮_达妮娅_白裙绷带1.02（额头前碎发修复）.pmx",
    },
    {
        "id": "dania-red",
        "name": "达妮娅 · 红",
        "subtitle": "一形态",
        "category": "鸣潮",
        "accent": "#ff5768",
        "pmx": r"F:\model\鸣潮_达妮娅（红色一形态-修模绑骨后\鸣潮_达妮娅（红色毛茸袖形态）\鸣潮_达妮娅1.4(red ver).pmx",
    },
    {
        "id": "dania-blue",
        "name": "达妮娅 · 蓝",
        "subtitle": "二形态",
        "category": "鸣潮",
        "accent": "#38bdf8",
        "pmx": r"F:\model\鸣潮_达妮娅（蓝色二形态-修模绑骨后\鸣潮_达妮娅（蓝色形态）\鸣潮_达妮娅1.2（blue ver）.pmx",
    },
]

OUT_ROOT = Path(r"f:\Project\xianshizhaohuan\public\models")
MAX_TEX_DIM = 2048


def read_text(data: bytes, offset: int, enc: int):
    length = struct.unpack_from("<i", data, offset)[0]
    offset += 4
    raw = data[offset : offset + length]
    offset += length
    text = raw.decode("utf-16-le" if enc == 0 else "utf-8", errors="replace")
    return text, offset


def encode_text(text: str, enc: int) -> bytes:
    raw = text.encode("utf-16-le" if enc == 0 else "utf-8")
    return struct.pack("<i", len(raw)) + raw


def find_texture_table_span(data: bytes):
    offset = 0
    sig = data[0:4]
    if sig != b"PMX ":
        raise ValueError(f"Not a PMX file: {sig!r}")
    offset += 8  # sig + version
    gcount = data[offset]
    offset += 1
    g = list(data[offset : offset + gcount])
    offset += gcount
    enc, add_uv, v_idx, t_idx, m_idx, b_idx, morph_idx, rb_idx = g[:8]

    for _ in range(4):
        _, offset = read_text(data, offset, enc)

    v_count = struct.unpack_from("<i", data, offset)[0]
    offset += 4
    for _ in range(v_count):
        offset += 32 + add_uv * 16
        wt = data[offset]
        offset += 1
        if wt == 0:
            offset += b_idx
        elif wt == 1:
            offset += b_idx * 2 + 4
        elif wt == 2:
            offset += b_idx * 4 + 16
        elif wt == 3:
            offset += b_idx * 2 + 4 + 36
        elif wt == 4:
            offset += b_idx * 4 + 16
        else:
            raise ValueError(f"Unsupported weight type {wt}")
        offset += 4  # edge scale

    idx_count = struct.unpack_from("<i", data, offset)[0]
    offset += 4 + idx_count * v_idx

    tex_start = offset
    tex_count = struct.unpack_from("<i", data, offset)[0]
    offset += 4
    textures = []
    for _ in range(tex_count):
        t, offset = read_text(data, offset, enc)
        textures.append(t)
    tex_end = offset
    return enc, v_count, idx_count // 3, tex_start, tex_end, textures


def resolve_texture_path(base_dir: Path, rel_path: str) -> Path | None:
    norm = rel_path.replace("\\", "/")
    candidate = base_dir / norm
    if candidate.exists():
        return candidate
    # Case-insensitive fallback scan
    parts = [p for p in norm.split("/") if p]
    cur = base_dir
    for part in parts:
        if not cur.is_dir():
            return None
        match = None
        low = part.lower()
        for child in cur.iterdir():
            if child.name.lower() == low:
                match = child
                break
        if match is None:
            return None
        cur = match
    return cur if cur.is_file() else None


def convert_texture(src: Path | None, dst: Path):
    if src is None:
        # 1x1 black transparent placeholder for missing spa/tex
        img = Image.new("RGBA", (1, 1), (0, 0, 0, 0))
        img.save(dst, "WEBP", lossless=True)
        return {"hasAlpha": True, "hasPartialAlpha": False, "missing": True, "w": 1, "h": 1}

    with Image.open(src) as im:
        has_alpha_band = im.mode in ("RGBA", "LA") or (
            im.mode == "P" and "transparency" in im.info
        )
        rgba = im.convert("RGBA")
        w, h = rgba.size

        # Keep tiny toon ramps / sphere strips lossless without resize
        is_tiny = max(w, h) <= 128
        if max(w, h) > MAX_TEX_DIM:
            scale = MAX_TEX_DIM / max(w, h)
            nw = max(1, int(round(w * scale)))
            nh = max(1, int(round(h * scale)))
            rgba = rgba.resize((nw, nh), Image.Resampling.LANCZOS)
            w, h = nw, nh

        has_alpha = False
        has_partial_alpha = False
        if has_alpha_band:
            alpha = rgba.getchannel("A")
            mn, mx = alpha.getextrema()
            if mn < 250:
                has_alpha = True
                # Check if alpha has soft semi-transparent pixels (between 16 and 240)
                hist = alpha.histogram()
                mid_count = sum(hist[16:240])
                total = w * h
                if mid_count > max(16, total * 0.002):
                    has_partial_alpha = True

        if is_tiny:
            rgba.save(dst, "WEBP", lossless=True)
        elif has_alpha:
            rgba.save(dst, "WEBP", quality=90, alpha_quality=96, method=6)
        else:
            rgba.convert("RGB").save(dst, "WEBP", quality=90, method=6)

        return {
            "hasAlpha": has_alpha,
            "hasPartialAlpha": has_partial_alpha,
            "missing": False,
            "w": w,
            "h": h,
        }


def process_all():
    OUT_ROOT.mkdir(parents=True, exist_ok=True)
    catalog = []

    for entry in SOURCE_MODELS:
        pmx_path = Path(entry["pmx"])
        if not pmx_path.exists():
            print(f"[SKIP] Missing: {pmx_path}")
            continue

        raw = pmx_path.read_bytes()
        enc, v_count, tri_count, tex_start, tex_end, textures = find_texture_table_span(raw)

        model_dir = OUT_ROOT / entry["id"]
        tex_dir = model_dir / "tex"
        tex_dir.mkdir(parents=True, exist_ok=True)

        new_tex_paths = []
        tex_meta = {}
        base_dir = pmx_path.parent

        for i, orig_rel in enumerate(textures):
            new_rel = f"tex/t{i:02d}.webp"
            new_tex_paths.append(new_rel)
            src = resolve_texture_path(base_dir, orig_rel)
            dst = model_dir / new_rel
            info = convert_texture(src, dst)
            info["orig"] = orig_rel
            tex_meta[new_rel] = info

        # Rebuild PMX with clean ASCII .webp texture paths and pre-compress with gzip level 9
        # (Cloudflare Pages does not auto-compress application/octet-stream, so .pmx.gz cuts download size ~55%!)
        new_tex_block = struct.pack("<i", len(new_tex_paths)) + b"".join(
            encode_text(p, enc) for p in new_tex_paths
        )
        patched_pmx = raw[:tex_start] + new_tex_block + raw[tex_end:]
        old_raw_pmx = model_dir / "model.pmx"
        if old_raw_pmx.exists():
            old_raw_pmx.unlink()
        gz_pmx = gzip.compress(patched_pmx, compresslevel=9, mtime=0)
        (model_dir / "model.pmx.gz").write_bytes(gz_pmx)

        meta = {
            "id": entry["id"],
            "name": entry["name"],
            "subtitle": entry["subtitle"],
            "accent": entry["accent"],
            "verts": v_count,
            "tris": tri_count,
            "textures": tex_meta,
        }
        (model_dir / "meta.json").write_text(
            json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8"
        )

        # Calculate optimized total size
        total_bytes = sum(p.stat().st_size for p in model_dir.rglob("*") if p.is_file())
        size_mb = round(total_bytes / (1024 * 1024), 2)
        print(
            f"[OK] {entry['id']:13s} | {entry['name']:10s} | tris={tri_count:6d} | tex={len(textures):2d} | size={size_mb:.2f} MB"
        )

        catalog.append(
            {
                "id": entry["id"],
                "name": entry["name"],
                "subtitle": entry["subtitle"],
                "category": entry.get("category", "精选角色"),
                "accent": entry["accent"],
                "pmxUrl": f"./models/{entry['id']}/model.pmx.gz",
                "metaUrl": f"./models/{entry['id']}/meta.json",
                "tris": tri_count,
                "sizeMB": size_mb,
            }
        )

    (OUT_ROOT / "catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"\nDone! Wrote {len(catalog)} models to {OUT_ROOT}")


if __name__ == "__main__":
    process_all()
