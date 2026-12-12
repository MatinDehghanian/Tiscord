#!/usr/bin/env python3
"""Download official Steam app icons (the same assets SteamDB displays) for the
game catalog in `src/games.rs` and store them under `assets/games/`.

Data source: api.steamcmd.net (public mirror of Steam PICS app info, which is
what SteamDB uses) + Steam's community CDN. SteamDB itself is not scraped.

Usage:  python crates/server/scripts/fetch_game_icons.py
"""
import json
import struct
import sys
import urllib.request
import zlib
from pathlib import Path

# catalog id -> Steam app id
STEAM_APPS = {
    "cs2": 730,
    "dota2": 570,
    "gtav": 271590,
    "apex": 1172470,
    "warzone": 1938090,
    "pubg": 578080,
    "overwatch2": 2357570,
    "rocketleague": 252950,
    "r6siege": 359550,
    "rust": 252490,
    "eldenring": 1245620,
    "cyberpunk2077": 1091500,
    "rdr2": 1174180,
    "eafc": 2669320,
    "terraria": 105600,
    "stardew": 413150,
    "bg3": 1086940,
    "dbd": 381210,
    "helldivers2": 553850,
    "lethalcompany": 1966720,
    "tarkov": 3932890,
    "witcher3": 292030,
    "palworld": 1623730,
}

CDNS = (
    "https://shared.fastly.steamstatic.com/community_assets/images/apps",
    "https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps",
    "https://cdn.akamai.steamstatic.com/steamcommunity/public/images/apps",
)
OUT = Path(__file__).resolve().parent.parent / "assets" / "games"
UA = {"User-Agent": "tiscord-icon-fetcher/1.0"}


def get(url: str) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


def get_cdn(path: str) -> bytes:
    err: Exception | None = None
    for base in CDNS:
        try:
            return get(f"{base}/{path}")
        except Exception as e:  # noqa: BLE001
            err = e
    raise err  # type: ignore[misc]


def encode_png(w: int, h: int, rgba: bytes) -> bytes:
    def chunk(tag: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body))

    raw = b"".join(b"\x00" + rgba[y * w * 4 : (y + 1) * w * 4] for y in range(h))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )


def bmp_frame_to_png(frame: bytes) -> bytes | None:
    """Decode a BMP (DIB) icon frame (32/24/8/4/1 bpp + AND mask) into PNG."""
    hsize, w, h2, _, bpp = struct.unpack_from("<IiiHH", frame, 0)
    h = abs(h2) // 2
    if w <= 0 or h <= 0:
        return None
    ncolors = struct.unpack_from("<I", frame, 32)[0] or (1 << bpp if bpp <= 8 else 0)
    pal_off = hsize
    pix_off = pal_off + ncolors * 4
    stride = ((w * bpp + 31) // 32) * 4
    mask_off = pix_off + stride * h
    mstride = ((w + 31) // 32) * 4
    out = bytearray(w * h * 4)
    has_alpha = False
    for y in range(h):
        row = pix_off + (h - 1 - y) * stride
        mrow = mask_off + (h - 1 - y) * mstride
        for x in range(w):
            if bpp == 32:
                b, g, r, a = frame[row + x * 4 : row + x * 4 + 4]
                has_alpha |= a != 0
            elif bpp == 24:
                b, g, r = frame[row + x * 3 : row + x * 3 + 3]
                a = 255
            elif bpp in (8, 4, 1):
                bit = x * bpp
                idx = (frame[row + bit // 8] >> (8 - bpp - bit % 8)) & ((1 << bpp) - 1)
                b, g, r = frame[pal_off + idx * 4 : pal_off + idx * 4 + 3]
                a = 255
            else:
                return None
            if bpp != 32 and mrow + x // 8 < len(frame) and (frame[mrow + x // 8] >> (7 - x % 8)) & 1:
                a = 0
            o = (y * w + x) * 4
            out[o : o + 4] = bytes((r, g, b, a))
    if bpp == 32 and not has_alpha:  # alpha channel unused -> fall back to AND mask
        for y in range(h):
            mrow = mask_off + (h - 1 - y) * mstride
            for x in range(w):
                masked = mrow + x // 8 < len(frame) and (frame[mrow + x // 8] >> (7 - x % 8)) & 1
                out[(y * w + x) * 4 + 3] = 0 if masked else 255
    return encode_png(w, h, bytes(out))


def largest_png_from_ico(data: bytes) -> bytes | None:
    """Return the largest frame inside an .ico file, as PNG."""
    if len(data) < 6:
        return None
    _, kind, count = struct.unpack_from("<HHH", data, 0)
    if kind != 1:
        return None
    frames = []
    for i in range(count):
        w, h, _, _, _, bpp, size, off = struct.unpack_from("<BBBBHHII", data, 6 + i * 16)
        frames.append(((w or 256) * (h or 256), bpp, data[off : off + size]))
    for _, _, frame in sorted(frames, key=lambda f: (f[0], f[1]), reverse=True):
        if frame[:8] == b"\x89PNG\r\n\x1a\n":
            return frame
        try:
            png = bmp_frame_to_png(frame)
        except Exception:  # noqa: BLE001
            png = None
        if png:
            return png
    return None


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    failed = []
    for gid, appid in STEAM_APPS.items():
        try:
            info = json.loads(get(f"https://api.steamcmd.net/v1/info/{appid}"))
            common = info["data"][str(appid)]["common"]
            name = common.get("name", "?")
            png = None
            if common.get("clienticon"):
                try:
                    png = largest_png_from_ico(get_cdn(f"{appid}/{common['clienticon']}.ico"))
                except Exception:
                    png = None
            for old in OUT.glob(f"{gid}.*"):
                old.unlink()
            if png:
                (OUT / f"{gid}.png").write_bytes(png)
                print(f"{gid:14} {appid:>8}  {name}  -> png (clienticon)")
            elif common.get("icon"):
                (OUT / f"{gid}.jpg").write_bytes(get_cdn(f"{appid}/{common['icon']}.jpg"))
                print(f"{gid:14} {appid:>8}  {name}  -> jpg (community icon)")
            else:
                raise RuntimeError("no icon in app info")
        except Exception as e:  # noqa: BLE001
            failed.append(gid)
            print(f"{gid:14} {appid:>8}  FAILED: {e}", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
