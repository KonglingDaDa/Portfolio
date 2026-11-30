#!/usr/bin/env python3
"""Seed comprehensive Futures (GC/MGC/NQ/MNQ/ES/MES/CL) & US Stock demo data into Portfolio."""

from __future__ import annotations

import argparse
import datetime as dt
import http.client
import json
import math
import random
import struct
import urllib.parse
import zlib
from typing import Any

FONT_5X7: dict[str, list[str]] = {
    "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
    "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
    "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
    ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
    "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
    "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
    ":": ["00000", "01100", "01100", "00000", "01100", "01100", "00000"],
    "/": ["00001", "00010", "00100", "01000", "10000", "00000", "00000"],
    " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "B": ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
    "C": ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
    "D": ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
    "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    "F": ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
    "G": ["01111", "10000", "10000", "10011", "10001", "10001", "01111"],
    "H": ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    "I": ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
    "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
    "M": ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
    "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    "P": ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
    "Q": ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
    "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
    "U": ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
    "V": ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
    "W": ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
    "X": ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
    "Y": ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
    "Z": ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
}


def render_chart_png_bytes(
    label: str,
    prices: list[tuple[float, float, float, float]],
    markers: list[tuple[int, float, str, str]],
) -> bytes:
    """Pure-Python zero-dependency 1200x675 dark candlestick + EMA20 + OR/MM PNG generator."""
    w, h = 1200, 675
    bg = bytes((13, 19, 24))
    buf = bytearray(bg * (w * h))

    def fill_rect(x0: int, y0: int, x1: int, y1: int, rgb: tuple[int, int, int]) -> None:
        xa, xb = max(0, min(x0, x1)), min(w, max(x0, x1))
        ya, yb = max(0, min(y0, y1)), min(h, max(y0, y1))
        if xa >= xb or ya >= yb:
            return
        row_bytes = bytes(rgb) * (xb - xa)
        span = (xb - xa) * 3
        for y in range(ya, yb):
            off = (y * w + xa) * 3
            buf[off : off + span] = row_bytes

    def draw_line(x0: int, y0: int, x1: int, y1: int, rgb: tuple[int, int, int], thick: int = 1, dashed: bool = False) -> None:
        steps = max(abs(x1 - x0), abs(y1 - y0), 1)
        for s in range(steps + 1):
            if dashed and (s // 6) % 2 == 1:
                continue
            px = x0 + (x1 - x0) * s // steps
            py = y0 + (y1 - y0) * s // steps
            fill_rect(px - thick // 2, py - thick // 2, px + thick // 2 + 1, py + thick // 2 + 1, rgb)

    def draw_text(x: int, y: int, text: str, rgb: tuple[int, int, int], scale: int = 2) -> None:
        cx = x
        for ch in text.upper():
            glyph = FONT_5X7.get(ch, FONT_5X7[" "])
            for gy, row in enumerate(glyph):
                for gx, bit in enumerate(row):
                    if bit == "1":
                        fill_rect(cx + gx * scale, y + gy * scale, cx + (gx + 1) * scale, y + (gy + 1) * scale, rgb)
            cx += 6 * scale

    pad_l, pad_r, pad_t, pad_b = 56, 108, 68, 48
    pw, ph = w - pad_l - pad_r, h - pad_t - pad_b
    fill_rect(pad_l, pad_t, w - pad_r, h - pad_b, (18, 27, 34))
    draw_line(pad_l, pad_t, w - pad_r, pad_t, (38, 54, 64))
    draw_line(pad_l, h - pad_b, w - pad_r, h - pad_b, (38, 54, 64))
    draw_text(pad_l, 24, label, (232, 242, 245), scale=3)

    lo = min(c[2] for c in prices)
    hi = max(c[1] for c in prices)
    rng = max(hi - lo, 1.0)
    lo -= rng * 0.08
    hi += rng * 0.12

    def y_of(p: float) -> int:
        return int(pad_t + (hi - p) / (hi - lo) * ph)

    for i in range(6):
        val = lo + (hi - lo) * i / 5.0
        yy = y_of(val)
        draw_line(pad_l, yy, w - pad_r, yy, (30, 44, 53), dashed=True)
        draw_text(w - pad_r + 10, yy - 7, f"{val:.1f}", (145, 166, 176), scale=2)

    step = pw / max(len(prices), 1)
    if len(prices) >= 8:
        or_hi = max(c[1] for c in prices[:8])
        or_lo = min(c[2] for c in prices[:8])
        or_x2 = int(pad_l + step * 8)
        draw_line(pad_l, y_of(or_hi), or_x2, y_of(or_hi), (88, 166, 255), thick=2, dashed=True)
        draw_line(pad_l, y_of(or_lo), or_x2, y_of(or_lo), (88, 166, 255), thick=2, dashed=True)
        mm = or_hi + (or_hi - or_lo)
        if lo < mm < hi:
            ym = y_of(mm)
            draw_line(or_x2, ym, w - pad_r, ym, (240, 196, 131), thick=2, dashed=True)
            draw_text(or_x2 + 12, ym - 18, f"2X MM {mm:.1f}", (240, 196, 131), scale=2)

    ema = prices[0][3]
    k = 2.0 / 11.0
    prev_pt: tuple[int, int] | None = None
    for idx, c in enumerate(prices):
        ema = c[3] * k + ema * (1.0 - k)
        pt = (int(pad_l + (idx + 0.5) * step), y_of(ema))
        if prev_pt is not None:
            draw_line(prev_pt[0], prev_pt[1], pt[0], pt[1], (217, 119, 245), thick=2)
        prev_pt = pt

    bw = max(4, int(step * 0.6))
    for idx, (op, hg, lw, cl) in enumerate(prices):
        cx = int(pad_l + (idx + 0.5) * step)
        col = (79, 209, 149) if cl >= op else (255, 123, 114)
        draw_line(cx, y_of(hg), cx, y_of(lw), col, thick=2)
        yt, yb = y_of(max(op, cl)), y_of(min(op, cl))
        fill_rect(cx - bw // 2, yt, cx + bw // 2 + 1, max(yt + 2, yb), col)
        if idx % 6 == 0:
            draw_text(cx - 8, h - pad_b + 12, f"B{idx + 1}", (112, 132, 142), scale=2)

    for bar_idx, px, kind, tag in markers:
        if 0 <= bar_idx < len(prices):
            cx = int(pad_l + (bar_idx + 0.5) * step)
            cy = y_of(px)
            mcol = (88, 166, 255) if kind == "BUY" else (255, 166, 87)
            fill_rect(cx - 5, cy - 5, cx + 6, cy + 6, mcol)
            draw_text(cx + 9, cy - 7, tag, mcol, scale=2)

    raw_scanlines = bytearray()
    stride = w * 3
    for y in range(h):
        raw_scanlines.append(0)
        raw_scanlines.extend(buf[y * stride : (y + 1) * stride])

    def png_chunk(ctype: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw_scanlines), level=6)
    return b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", ihdr) + png_chunk(b"IDAT", idat) + png_chunk(b"IEND", b"")


class Client:
    def __init__(self, base_url: str) -> None:
        if not base_url.startswith(("http://127.0.0.1:", "http://localhost:")):
            raise ValueError("Demo seeder only connects to local loopback Portfolio instances")
        parsed = urllib.parse.urlsplit(base_url.rstrip("/"))
        self.host = parsed.hostname or "127.0.0.1"
        self.port = parsed.port or 8791
        self.origin = f"http://{self.host}:{self.port}"

    def request(self, method: str, path: str, payload: Any = None, raw_body: bytes | None = None, content_type: str | None = None) -> Any:
        headers = {"Origin": self.origin}
        data = raw_body
        if payload is not None:
            data = json.dumps(payload).encode()
            headers["Content-Type"] = "application/json"
        elif content_type:
            headers["Content-Type"] = content_type
        conn = http.client.HTTPConnection(self.host, self.port, timeout=15)
        try:
            conn.request(method, f"/api/v1{path}", body=data, headers=headers)
            resp = conn.getresponse()
            body = resp.read()
            if resp.status >= 400:
                detail = body.decode(errors="replace")
                raise RuntimeError(f"{method} {path} -> {resp.status}: {detail}")
            if resp.status == 204 or not body:
                return None
            return json.loads(body.decode())
        finally:
            conn.close()

    def upload_png_bytes(self, filename: str, png_bytes: bytes) -> str:
        boundary = "----PortfolioDemoSeedBoundary9482"
        body = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            f"Content-Type: image/png\r\n\r\n"
        ).encode() + png_bytes + f"\r\n--{boundary}--\r\n".encode()
        res = self.request("POST", "/attachments", raw_body=body, content_type=f"multipart/form-data; boundary={boundary}")
        return str(res["id"])


def gen_series(start: float, bars: int, drift: float, vol: float, seed: int) -> list[tuple[float, float, float, float]]:
    rng = random.Random(seed)
    out = []
    cur = start
    for i in range(bars):
        wave = math.sin(i / 5.5) * vol * 0.45
        chg = drift + wave + rng.uniform(-vol, vol)
        op = round(cur, 2)
        cl = round(op + chg, 2)
        hg = round(max(op, cl) + abs(rng.uniform(0.2, vol * 0.85)), 2)
        lw = round(min(op, cl) - abs(rng.uniform(0.2, vol * 0.85)), 2)
        out.append((op, hg, lw, cl))
        cur = cl
    return out


def business_days(start: dt.date, end: dt.date) -> list[dt.date]:
    days = []
    cur = start
    while cur <= end:
        if cur.weekday() < 5 and cur != dt.date(2026, 11, 27):
            days.append(cur)
        cur += dt.timedelta(days=1)
    return days


def iso_z(t: dt.datetime) -> str:
    return t.astimezone(dt.UTC).isoformat().replace("+00:00", "Z")


def build_scaled_legs(
    opened: dt.datetime,
    hold_mins: int,
    direction: str,
    entry_px: float,
    exit_px: float,
    unit_fee: float,
    qtys_in: list[int],
    qtys_out: list[int],
    winning_scale: bool,
) -> list[dict[str, str]]:
    """Build realistic multi-leg Flat-to-Flat execution fills (scale-ins + partial exits).

    Actions use absolute market semantics: BUY/SELL. A LONG trade opens with BUY
    and closes with SELL; a SHORT trade opens with SELL and closes with BUY.
    """
    open_act = "BUY" if direction == "LONG" else "SELL"
    close_act = "SELL" if direction == "LONG" else "BUY"
    sgn = 1.0 if direction == "LONG" else -1.0
    span = exit_px - entry_px
    legs: list[dict[str, str]] = []
    for idx, q in enumerate(qtys_in):
        t_leg = opened + dt.timedelta(minutes=idx * max(2, hold_mins // 6), seconds=idx * 12)
        if idx == 0:
            px = entry_px
            note = f"首仓试单 ({q}手)"
        elif winning_scale:
            px = round(entry_px + span * (0.18 * idx), 2)
            note = f"顺势突破确认第{idx}次加仓 (+{q}手)"
        else:
            px = round(entry_px - sgn * abs(span) * (0.28 * idx + 0.15), 2)
            note = f"逆势浮亏第{idx}次补仓 (+{q}手)"
        legs.append({
            "executed_at": iso_z(t_leg),
            "action": open_act,
            "qty": str(q),
            "price": f"{px:.2f}",
            "fee": f"{unit_fee * q:.2f}",
            "leg_note": note,
        })
    n_out = len(qtys_out)
    for idx, q in enumerate(qtys_out):
        frac = (idx + 1) / n_out
        t_leg = opened + dt.timedelta(minutes=max(idx + len(qtys_in) + 1, int(hold_mins * (0.55 + 0.45 * frac))), seconds=idx * 9)
        px = round(entry_px + span * (0.68 if (n_out > 1 and idx == 0) else 1.0), 2)
        note = "1x MM 分批减半锁利" if (n_out > 1 and idx == 0) else ("止损平仓出局" if sgn * span < 0 else "2x MM 目标位尾仓全平")
        legs.append({
            "executed_at": iso_z(t_leg),
            "action": close_act,
            "qty": str(q),
            "price": f"{px:.2f}",
            "fee": f"{unit_fee * q:.2f}",
            "leg_note": note,
        })
    return legs


def qty_note(qin: list[int]) -> str:
    if len(qin) > 1:
        return f"{qin[0]} -> {sum(qin)} 手"
    return f"{qin[0]} 手"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8791")
    args = parser.parse_args()

    cli = Client(args.base_url)
    existing = cli.request("GET", "/intraday/trades?limit=1")
    if int(existing["total"]) > 0:
        print(f"Ledger already has {existing['total']} intraday trades; skipping duplicate seed.")
        return

    insts = cli.request("GET", "/settings/instruments")
    if not any(i["symbol"] == "CL" for i in insts):
        cli.request("POST", "/settings/instruments", {
            "symbol": "CL", "name": "WTI Crude Oil Futures", "asset_class": "FUTURES",
            "root_symbol": "CL", "multiplier": "1000", "tick_size": "0.01",
            "default_fee_per_unit": "2.40", "currency": "USD", "is_active": True,
        })

    # Upload 6 annotated K-line PNG charts for daily reviews & trades
    s_mes30 = gen_series(7112.0, 44, 0.85, 3.2, 101)
    att_mes30 = cli.upload_png_bytes(
        "mes_20261130_my_review.png",
        render_chart_png_bytes(
            "MES / GC / NQ  2026-11-30  5 TRADES  LONG+SHORT",
            s_mes30,
            [(4, s_mes30[4][2], "BUY", "GC +2"), (9, s_mes30[9][1], "SELL", "NQ -1 SL"), (13, s_mes30[13][2], "BUY", "MES 2-8"), (27, s_mes30[27][1], "SELL", "MNQ -6")],
        ),
    )
    att_btc30 = cli.upload_png_bytes(
        "btc_20261130_official.png",
        render_chart_png_bytes(
            "ES 5M  OPENING RANGE BREAKOUT TO 2X MM",
            s_mes30,
            [(7, s_mes30[7][1], "BUY", "OR BO"), (20, s_mes30[20][2], "BUY", "EMA20 H2"), (34, s_mes30[34][1], "SELL", "2X MM")],
        ),
    )
    s_nq26 = gen_series(20945.0, 42, 0.72, 4.1, 166)
    att_nq26 = cli.upload_png_bytes(
        "nq_20261126_review.png",
        render_chart_png_bytes(
            "NQ / ES / GC  2026-11-26  5 TRADES  MIXED",
            s_nq26,
            [(6, s_nq26[6][2], "BUY", "MES 2-6"), (14, s_nq26[14][1], "SELL", "GC -2"), (24, s_nq26[24][2], "BUY", "NQ 1-3"), (36, s_nq26[36][1], "SELL", "EXIT")],
        ),
    )
    s_mes25 = gen_series(7055.0, 40, -0.95, 3.6, 202)
    att_mes25 = cli.upload_png_bytes(
        "mes_20261125_short_swing.png",
        render_chart_png_bytes(
            "MESZ6 5M  2026-11-25  SHORT 2-9 CONTRACTS",
            s_mes25,
            [(8, s_mes25[8][1], "SELL", "B9 -2"), (11, s_mes25[11][3], "SELL", "B12 -7"), (22, s_mes25[22][2], "BUY", "B23 +9"), (31, s_mes25[31][2], "BUY", "NQ +2")],
        ),
    )
    s_tilt24 = gen_series(7042.0, 46, -0.35, 4.8, 244)
    att_tilt24 = cli.upload_png_bytes(
        "mes_20261124_tilt_9trades.png",
        render_chart_png_bytes(
            "ES / MES  2026-11-24  9 TRADES  SWING + SCALP TILT",
            s_tilt24,
            [(7, s_tilt24[7][1], "SELL", "ES 1-3 WIN"), (18, s_tilt24[18][2], "BUY", "ADD LOSER 9"), (24, s_tilt24[24][1], "SELL", "FLIP -6"), (35, s_tilt24[35][2], "BUY", "STOP")],
        ),
    )
    s_gc = gen_series(2685.0, 38, 0.65, 2.4, 303)
    att_gc = cli.upload_png_bytes(
        "gc_opening_breakout.png",
        render_chart_png_bytes(
            "GCZ6 5M  GOLD OPENING BREAKOUT  1-3 CONTRACTS",
            s_gc,
            [(6, s_gc[6][2], "BUY", "B7 +1 GC"), (11, s_gc[11][3], "BUY", "B12 +2 GC"), (27, s_gc[27][1], "SELL", "B28 EXIT 3")],
        ),
    )

    # Create 4 Al Brooks / Price Action Pattern Cards
    card_specs = [
        {
            "title": "20-EMA 二次入场顺势波段 (Second Entry H2 / L2)",
            "category": "顺势回调 (Trend Pullback)",
            "summary": "在 Always-In 方向明确的窄通道或宽通道首次回调至 20-EMA 附近，等待第一腿反弹失败后再突破信号棒极值入场（H2 做多 / L2 做空），胜率与盈亏比兼备。",
            "book_name": "Trading Price Action Trends",
            "chapter_ref": "Ch.15 Always In & Ch.21 Pullbacks",
            "print_page": "296",
            "pdf_page": "324",
            "is_book_explicit": True,
            "attachment_id": att_mes30,
        },
        {
            "title": "开盘区间等距外推目标位 (Opening Range 2x Measured Move)",
            "category": "目标位测算 (Measured Move)",
            "summary": "前 8~18 根 5 分钟 K 线形成开盘震荡区间后，一旦出现带跟随棒的强实体突破，可将开盘区间高度翻倍作为当日主 Swing 止盈目标，分批减半留尾仓。",
            "book_name": "Trading Price Action Trading Ranges",
            "chapter_ref": "Ch.20 Measured Moves Based on Opening Range",
            "print_page": "342",
            "pdf_page": "370",
            "is_book_explicit": True,
            "attachment_id": att_btc30,
        },
        {
            "title": "均线下方多头突破失败顺空 (Failed Bull Breakout Below EMA)",
            "category": "突破失败反转 (Breakout Failure)",
            "summary": "跳空低开后多头尝试向上冲击 20-EMA，但连续上影线或大阴线吞没套牢追涨多头，跌破信号棒低点顺势做空往往走出急速主跌段。",
            "book_name": "Trading Price Action Reversals",
            "chapter_ref": "Ch.18 Patterns Related to Yesterday",
            "print_page": "358",
            "pdf_page": "386",
            "is_book_explicit": True,
            "attachment_id": att_mes25,
        },
        {
            "title": "宽止损日按单笔风险红线倒推手数公式",
            "category": "仓位风控推论 (Position Sizing)",
            "summary": "高波动日信号棒振幅扩大时严禁习惯性满手开仓；最大允许手数 = floor(单笔红线 $300 / (止损点数 × 合约乘数))，确保首仓 1R 恒定可控。",
            "book_name": "个人实盘风控推论（基于 Brooks 交易者方程）",
            "chapter_ref": "Risk Management & Trader's Equation",
            "print_page": "51",
            "pdf_page": "79",
            "is_book_explicit": False,
            "attachment_id": att_gc,
        },
    ]
    pattern_ids = [str(cli.request("POST", "/settings/pattern-cards", c)["id"]) for c in card_specs]

    # Workbooks: main LIVE ledger holds ALL major symbols for rich daily reviews
    wb_main = "wb_default_live"
    wb_gc = str(cli.request("POST", "/journal/workbooks", {
        "name": "GC 黄金突破专练", "kind": "LIVE", "include_in_stats": True, "sort_order": 2, "is_archived": False,
    })["id"])
    wb_sim = str(cli.request("POST", "/journal/workbooks", {
        "name": "模拟盘策略沙盒", "kind": "SIM", "include_in_stats": False, "sort_order": 3, "is_archived": False,
    })["id"])

    # Historical days (2026-10-05 -> 2026-11-20): 3~7 trades/day in wb_main with multi-leg EXECUTIONS
    rng = random.Random(20261130)
    hist_days = business_days(dt.date(2026, 10, 5), dt.date(2026, 11, 20))
    tilt_days = {dt.date(2026, 10, 15), dt.date(2026, 10, 28), dt.date(2026, 11, 10), dt.date(2026, 11, 18)}
    main_pool = [
        ("MESZ6", 5.0, 6980.0, 8.0, 0.85, [([2, 3], [3, 2]), ([2, 2, 3], [4, 3]), ([3], [3])]),
        ("NQZ6", 20.0, 20850.0, 12.0, 2.50, [([1, 2], [2, 1]), ([1, 1], [1, 1]), ([1], [1])]),
        ("MNQZ6", 2.0, 20850.0, 28.0, 0.85, [([2, 4], [3, 3]), ([3, 5], [4, 4]), ([4], [4])]),
        ("ESZ6", 50.0, 6980.0, 4.5, 2.50, [([1, 1], [1, 1]), ([1, 2], [2, 1]), ([1], [1])]),
        ("GCZ6", 100.0, 2670.0, 2.4, 2.50, [([1, 1], [1, 1]), ([1], [1])]),
        ("MGCZ6", 10.0, 2670.0, 7.5, 0.85, [([2, 3], [2, 3]), ([2, 4], [3, 3]), ([3], [3])]),
    ]
    setups_good = [
        ["Second Entry (H2/L2)", "20-EMA Gap Bar"],
        ["Opening Reversal", "Double Bottom/Top"],
        ["Failed Breakout", "Prior H/L"],
        ["Wedge Bottom/Top", "Measured Move"],
        ["Breakout Pullback", "Micro Channel"],
    ]
    cycles_good = ["Tight Channel", "Broad Channel", "Breakout"]

    for d in hist_days:
        is_tilt = d in tilt_days
        n_trades = rng.randint(6, 7) if is_tilt else rng.randint(3, 5)
        day_syms: list[str] = []
        for idx in range(n_trades):
            sym, _mult, base_px, stop_pts, unit_fee, plans = main_pool[(d.toordinal() * 3 + idx) % len(main_pool)]
            day_syms.append(sym)
            direction = "LONG" if (idx + d.day) % 2 == 0 else "SHORT"
            sgn = 1.0 if direction == "LONG" else -1.0
            hr = [13, 14, 15, 16, 17, 18, 19][idx % 7]
            mn = rng.randint(4, 42)
            opened = dt.datetime(d.year, d.month, d.day, hr, mn, 10, tzinfo=dt.UTC)
            hold_mins = rng.randint(4, 11) if (is_tilt and idx >= 2) else rng.randint(16, 54)
            entry_px = round(base_px + (d.day - 15) * 3.2 + idx * 1.75, 2)
            qin, qout = plans[(d.day + idx) % len(plans)]

            if is_tilt and idx >= 2:
                r_mult = rng.choice([-1.25, -0.95, -1.40, 0.35, -1.10])
                style = "SCALP"
                grade = "F" if r_mult < 0 else "C"
                adherence = "OFF_PLAN" if r_mult < 0 else "PARTIAL"
                mistakes = [rng.choice(["Added to Loser", "Wrong Context", "Impulsive Reversal", "Chased Late Breakout"])]
                if "Added to Loser" in mistakes and len(qin) == 1:
                    qin, qout = [2, 4], [6]
                cycle = "Trading Range"
                always_in = "Neutral"
                setup = ["Impulsive Scalp"]
            else:
                win = rng.random() < 0.68
                r_mult = round(rng.uniform(1.45, 3.35), 2) if win else round(rng.uniform(-0.98, -0.45), 2)
                style = "SWING" if (win or idx % 3 != 2) else "SCALP"
                grade = "A" if r_mult >= 1.5 or r_mult >= -0.80 else "B"
                adherence = "ON_PLAN"
                mistakes = []
                cycle = rng.choice(cycles_good)
                always_in = "Always In Long" if direction == "LONG" else "Always In Short"
                setup = setups_good[(d.toordinal() + idx) % len(setups_good)]

            stop_dist = round(stop_pts * rng.uniform(0.85, 1.15), 2)
            stop_px = round(entry_px - sgn * stop_dist, 2)
            target_px = round(entry_px + sgn * stop_dist * 2.4, 2)
            exit_px = round(entry_px + sgn * round(stop_dist * r_mult, 2), 2)
            mae_pts = round(stop_dist * (rng.uniform(0.18, 0.55) if r_mult > 0 else abs(r_mult) * 1.05), 2)
            mfe_pts = round(stop_dist * (r_mult * rng.uniform(1.08, 1.28) if r_mult > 0 else rng.uniform(0.25, 0.85)), 2)
            omit_stop = is_tilt and idx == n_trades - 1 and d in (dt.date(2026, 10, 28), dt.date(2026, 11, 10))
            use_legs = len(qin) > 1 or idx % 2 == 0

            common: dict[str, Any] = {
                "workbook_id": wb_main,
                "symbol": sym,
                "trade_style": style,
                "mae_price": f"{round(entry_px - sgn * mae_pts, 2):.2f}",
                "mfe_price": f"{round(entry_px + sgn * mfe_pts, 2):.2f}",
                "market_cycle": cycle,
                "always_in": always_in,
                "setup_tags": setup,
                "mistake_tags": mistakes,
                "plan_adherence": adherence,
                "grade": grade,
                "notes_md": (
                    f"**{setup[0]}**（{'做多' if direction == 'LONG' else '做空'} {qty_note(qin)}）· "
                    + ("顺应大级别通道信号棒极值入场，分批推进止盈。" if not mistakes else f"震荡拉锯区间违纪（{', '.join(mistakes)}），回吐日内利润。")
                ),
            }
            if not omit_stop:
                common["initial_stop_price"] = f"{stop_px:.2f}"
                common["target_price"] = f"{target_px:.2f}"

            if use_legs:
                common["mode"] = "EXECUTIONS"
                common["execution_legs"] = build_scaled_legs(
                    opened, hold_mins, direction, entry_px, exit_px, unit_fee, qin, qout,
                    winning_scale=(r_mult > 0 and "Added to Loser" not in mistakes),
                )
            else:
                common.update({
                    "mode": "QUICK",
                    "opened_at": iso_z(opened),
                    "closed_at": iso_z(opened + dt.timedelta(minutes=hold_mins)),
                    "direction": direction,
                    "total_qty": str(sum(qin)),
                    "avg_entry_price": f"{entry_px:.2f}",
                    "avg_exit_price": f"{exit_px:.2f}",
                })
            cli.request("POST", "/intraday/trades", common)

        # Populate full 6-section daily review for Nov 16..20 so recent days are rich
        if d >= dt.date(2026, 11, 16):
            cli.request("PUT", f"/journal/workbooks/{wb_main}/days/{d.isoformat()}", {
                "overview": {
                    "daily_grade": "F" if is_tilt else "A",
                    "grade_comment": (
                        "午盘震荡区间连续违纪打短线并出现浮亏补仓，触发风控红牌！"
                        if is_tilt else f"全天 {n_trades} 笔多空轮动节奏清晰，首仓严控 1R、顺势确认后再分批加仓并按等距目标锁利。"
                    ),
                    "executive_summary": (
                        "早盘顺势单盈利丰厚，但午盘进入宽震荡后未能及时收手，逆势抄底导致利润明显回撤。"
                        if is_tilt else f"围绕 {', '.join(sorted(set(day_syms)))} 开盘区间与 20-EMA 二次信号执行，多空切换果断、止损干脆。"
                    ),
                    "edge_note": "20-EMA Second Entry 顺势首仓 + 突破确认右侧加仓",
                    "danger_note": "震荡市强行逆势补仓与高频 Scalp" if is_tilt else "单笔初始止损与总仓位全部控制在红线阈值 70% 以内",
                    "market_phases": [
                        {"title": "美盘开盘区间定调 (09:30-10:15)", "start_time": "09:30", "end_time": "10:15", "first_bar": 1, "last_bar": 9, "bias": "NEUTRAL", "narrative": "测试隔夜高低点并确立当日关键支撑阻力边界。"},
                        {"title": "主波段顺势推进期 (10:15-12:00)", "start_time": "10:15", "end_time": "12:00", "first_bar": 10, "last_bar": 30, "bias": "BULL", "narrative": "突破开盘区间后沿 20-EMA 走出清晰单边通道，适合分批加减仓。"},
                        {"title": "午后收敛与尾盘对冲 (12:00-15:30)", "start_time": "12:00", "end_time": "15:30", "first_bar": 31, "last_bar": 72, "bias": "NEUTRAL", "narrative": "波动率回落进入双向拉锯，仅在区间极值轻仓快进快出。"},
                    ],
                },
                "reference": {
                    "my_chart_attachment_id": att_tilt24 if is_tilt else att_nq26,
                    "ref_chart_attachment_id": None,
                    "ref_source_title": "", "ref_source_url": "", "ref_english_text": "", "ref_chinese_translation": "",
                },
                "execution": {
                    "notes": [
                        {"category": "多空切换与信号质量", "comment": "做多与做空均等待 5 分钟实体棒收盘确认，不预判摸顶抄底。" if not is_tilt else "午盘在无明确信号棒情况下连续主观抢反弹。"},
                        {"category": "分批加减仓纪律", "comment": "首仓脱离成本区后再加仓，1x MM 先平一半锁定胜局，尾仓博取 2x MM。"},
                    ]
                },
                "conclusion": {
                    "what_worked": ["严格按首仓止损幅度锁定 1R 分母", "顺势波段拿住分批止盈节奏"],
                    "what_didnt": ["震荡时段手痒打 Scalp 拖累盈亏比" if is_tilt else "个别试错单离场略保守少吃 0.3R"],
                    "lessons": [{"title": "只在脱离成本后顺势加仓", "action": "浮亏状态下禁止任何加仓动作，触及初始止损无条件离场。"}],
                    "linked_pattern_i_ds": [pattern_ids[0], pattern_ids[3]],
                },
                "scratchpad": {"markdown": f"### {d.isoformat()} 盘后复盘要点\n- 当日共执行 **{n_trades} 笔**（多空兼备、含分批加减仓成交腿明细，可在『02 关键交易』逐行点开核对）。"},
            })

    # Dedicated Gold Breakouts into wb_gc (12 rich trades)
    for idx in range(12):
        d_gc = dt.date(2026, 11, 2 + (idx * 2))
        if d_gc.weekday() >= 5:
            d_gc += dt.timedelta(days=2)
        t0 = dt.datetime(d_gc.year, d_gc.month, d_gc.day, 13, 40 + (idx % 15), 0, tzinfo=dt.UTC)
        sym = "GCZ6" if idx % 2 == 0 else "MGCZ6"
        dirc = "LONG" if idx % 3 != 1 else "SHORT"
        sgn = 1.0 if dirc == "LONG" else -1.0
        epx = round(2668.0 + idx * 3.4, 2)
        win = idx % 4 != 2
        xpx = round(epx + sgn * (11.5 if win else -4.8), 2)
        cli.request("POST", "/intraday/trades", {
            "mode": "EXECUTIONS", "workbook_id": wb_gc, "symbol": sym, "trade_style": "SWING",
            "initial_stop_price": f"{round(epx - sgn * 5.2, 2):.2f}", "target_price": f"{round(epx + sgn * 13.0, 2):.2f}",
            "mae_price": f"{round(epx - sgn * (1.8 if win else 5.2), 2):.2f}", "mfe_price": f"{round(epx + sgn * (12.8 if win else 2.1), 2):.2f}",
            "market_cycle": "Breakout", "always_in": "Always In Long" if dirc == "LONG" else "Always In Short",
            "setup_tags": ["London-NY Gold Breakout"], "mistake_tags": [],
            "plan_adherence": "ON_PLAN", "grade": "A" if win else "B", "screenshot_attachment_id": att_gc if idx >= 9 else None,
            "notes_md": "黄金美盘开盘波动率扩张突破，首仓试单确认后加仓分两批止盈。",
            "execution_legs": build_scaled_legs(t0, 36, dirc, epx, xpx, 2.5 if sym == "GCZ6" else 0.85, [1, 1] if sym == "GCZ6" else [2, 3], [1, 1] if sym == "GCZ6" else [2, 3], winning_scale=win),
        })

    # =========================================================================
    # CURATED SHOWCASE WEEK (2026-11-23 Mon -> 2026-11-26 Thu + 2026-11-30 Today)
    # =========================================================================

    # --- 1) 2026-11-23 (Mon): 5 trades (3 Long, 2 Short across ES, GC, MES, MNQ, NQ) ---
    for spec in [
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "ESZ6", "trade_style": "SWING",
            "initial_stop_price": "7008.00", "target_price": "7034.00", "mae_price": "7012.50", "mfe_price": "7035.25",
            "market_cycle": "Tight Channel", "always_in": "Always In Long", "setup_tags": ["Opening Reversal", "Second Entry (H2/L2)"],
            "mistake_tags": [], "plan_adherence": "ON_PLAN", "grade": "A",
            "notes_md": "周一早盘标普回踩前日低点形成双底反转，1 手首仓入场，突破均线加 1 手，分两批稳拿大波段。",
            "execution_legs": [
                {"executed_at": "2026-11-23T14:42:10Z", "action": "BUY", "qty": "1", "price": "7015.00", "fee": "2.50", "leg_note": "首仓双底信号棒做多 (1手)"},
                {"executed_at": "2026-11-23T14:56:20Z", "action": "BUY", "qty": "1", "price": "7020.50", "fee": "2.50", "leg_note": "站稳 20-EMA 顺势加仓 (+1手)"},
                {"executed_at": "2026-11-23T15:24:00Z", "action": "SELL", "qty": "1", "price": "7032.00", "fee": "2.50", "leg_note": "1.5x MM 减半锁利 (-1手)"},
                {"executed_at": "2026-11-23T15:48:15Z", "action": "SELL", "qty": "1", "price": "7040.50", "fee": "2.50", "leg_note": "通道上沿尾仓止盈 (-1手)"},
            ],
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "GCZ6", "trade_style": "SWING",
            "initial_stop_price": "2694.50", "target_price": "2678.00", "mae_price": "2691.80", "mfe_price": "2676.90",
            "market_cycle": "Broad Channel", "always_in": "Always In Short", "setup_tags": ["Failed Breakout", "Double Top"],
            "mistake_tags": [], "plan_adherence": "ON_PLAN", "grade": "A", "screenshot_attachment_id": att_gc,
            "notes_md": "黄金冲高 2692 假突破回落做空，1 -> 2 手顺空拿满波段。",
            "execution_legs": [
                {"executed_at": "2026-11-23T15:30:05Z", "action": "SELL", "qty": "1", "price": "2689.50", "fee": "2.50", "leg_note": "假突破阴线吞没首仓做空"},
                {"executed_at": "2026-11-23T15:41:30Z", "action": "SELL", "qty": "1", "price": "2686.20", "fee": "2.50", "leg_note": "跌破颈线顺势加空"},
                {"executed_at": "2026-11-23T16:19:45Z", "action": "BUY", "qty": "2", "price": "2678.40", "fee": "5.00", "leg_note": "前低支撑区全平止盈"},
            ],
        },
        {
            "mode": "QUICK", "workbook_id": wb_main, "symbol": "NQZ6", "trade_style": "SWING",
            "opened_at": "2026-11-23T16:40:00Z", "closed_at": "2026-11-23T16:54:00Z", "direction": "LONG",
            "total_qty": "1", "avg_entry_price": "20910.00", "avg_exit_price": "20898.50", "initial_stop_price": "20898.00", "target_price": "20940.00",
            "mae_price": "20898.50", "mfe_price": "20916.00", "market_cycle": "Trading Range", "always_in": "Neutral",
            "setup_tags": ["Breakout Pullback"], "mistake_tags": [], "plan_adherence": "ON_PLAN", "grade": "B",
            "notes_md": "纳指午盘回踩试多 1 手，跟进乏力触及保护性窄止损正常离场 (约 -0.98R)。",
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "MESZ6", "trade_style": "SWING",
            "initial_stop_price": "7046.00", "target_price": "7018.00", "mae_price": "7041.25", "mfe_price": "7016.50",
            "market_cycle": "Broad Channel", "always_in": "Always In Short", "setup_tags": ["Wedge Top", "20-EMA Gap Bar"],
            "mistake_tags": [], "plan_adherence": "ON_PLAN", "grade": "A",
            "notes_md": "午后三推楔形顶反转做空 MES，首仓 2 手 -> 加至 6 手分两批平仓。",
            "execution_legs": [
                {"executed_at": "2026-11-23T18:05:00Z", "action": "SELL", "qty": "2", "price": "7038.50", "fee": "1.70", "leg_note": "楔形三推顶首仓做空 (2手)"},
                {"executed_at": "2026-11-23T18:18:10Z", "action": "SELL", "qty": "4", "price": "7033.00", "fee": "3.40", "leg_note": "跌破 20-EMA 右侧加空 (+4手)"},
                {"executed_at": "2026-11-23T18:45:00Z", "action": "BUY", "qty": "3", "price": "7022.00", "fee": "2.55", "leg_note": "前中枢减半锁利 (-3手)"},
                {"executed_at": "2026-11-23T19:08:30Z", "action": "BUY", "qty": "3", "price": "7017.50", "fee": "2.55", "leg_note": "目标位清尾仓 (-3手)"},
            ],
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "MNQZ6", "trade_style": "SCALP",
            "initial_stop_price": "20865.00", "target_price": "20915.00", "mae_price": "20874.00", "mfe_price": "20912.00",
            "market_cycle": "Trading Range", "always_in": "Always In Long", "setup_tags": ["Double Bottom"],
            "mistake_tags": [], "plan_adherence": "PARTIAL", "grade": "B",
            "notes_md": "尾盘微纳指前低双底反弹快进快出 2 -> 4 手。",
            "execution_legs": [
                {"executed_at": "2026-11-23T19:40:00Z", "action": "BUY", "qty": "2", "price": "20880.00", "fee": "1.70", "leg_note": "双底试多 (2手)"},
                {"executed_at": "2026-11-23T19:46:00Z", "action": "BUY", "qty": "2", "price": "20888.00", "fee": "1.70", "leg_note": "阳线确认补齐 (2手)"},
                {"executed_at": "2026-11-23T20:04:00Z", "action": "SELL", "qty": "4", "price": "20906.50", "fee": "3.40", "leg_note": "收盘前落袋平仓"},
            ],
        },
    ]:
        cli.request("POST", "/intraday/trades", spec)

    cli.request("PUT", f"/journal/workbooks/{wb_main}/days/2026-11-23", {
        "overview": {
            "daily_grade": "A",
            "grade_comment": "周一开门红：全天 5 笔涵盖 ES/GC/NQ/MES/MNQ 多空双向，4 胜 1 小损，全部严格按信号棒与分批止盈计划执行！",
            "executive_summary": "早盘抓住 ES 双底做多与 GC 假突破做空两波主行情，午盘 NQ 试单不顺果断小止损离场，下午再抓 MES 楔形顶做空。",
            "edge_note": "多品种强弱分化对冲（早盘股指强做多 ES、黄金弱做空 GC）",
            "danger_note": "尾盘第 5 笔 MNQ 偏短线，后续可精简至每日 4 笔以内",
            "market_phases": [
                {"title": "早盘股指双底走强 vs 黄金冲高回落", "start_time": "09:30", "end_time": "11:30", "first_bar": 1, "last_bar": 24, "bias": "BULL", "narrative": "风险偏好回升推动标普走强，避险资金流出黄金形成清晰负相关机会。"},
                {"title": "午后股指三推楔形见顶回落", "start_time": "13:00", "end_time": "15:15", "first_bar": 42, "last_bar": 69, "bias": "BEAR", "narrative": "MES 三推触及通道上轨出现十字星衰竭，顺势切换为空头思路。"},
            ],
        },
        "reference": {"my_chart_attachment_id": att_nq26, "ref_chart_attachment_id": None, "ref_source_title": "", "ref_source_url": "", "ref_english_text": "", "ref_chinese_translation": ""},
        "execution": {"notes": [{"category": "跨品种多空转换", "comment": "不死守单一多头执念，上午做多 ES、下午见顶果断切做空 MES。"}]},
        "conclusion": {
            "what_worked": ["NQ 试单不对劲立刻按 -1R 砍仓不扛单", "ES 与 MES 两笔波段均完美执行分批止盈"],
            "what_didnt": ["尾盘 MNQ 盈亏比略低于 1.5R"],
            "lessons": [{"title": "保持每日 3~5 笔精选节奏", "action": "下午 15:00 后非 A 级结构不开新仓。"}],
            "linked_pattern_i_ds": [pattern_ids[0], pattern_ids[1]],
        },
        "scratchpad": {"markdown": "### 11-23 周一复盘\n- 全天 **5 笔交易**（3 多 2 空，涵盖 1->2手 ES、1->2手 GC、2->6手 MES 等完整分批加减仓）。"},
    })

    # --- 2) 2026-11-24 (Tue): 9-trade classic F-grade tilt day ---
    for spec in [
        {
            "mode": "QUICK", "workbook_id": wb_main, "symbol": "MESZ6", "trade_style": "SCALP",
            "opened_at": "2026-11-24T14:34:00Z", "closed_at": "2026-11-24T14:41:00Z", "direction": "SHORT",
            "total_qty": "2", "avg_entry_price": "7042.00", "avg_exit_price": "7033.00", "initial_stop_price": "7050.00",
            "mae_price": "7045.00", "mfe_price": "7031.50", "market_cycle": "Trading Range", "always_in": "Neutral",
            "setup_tags": ["Opening Range Scalp"], "mistake_tags": [], "plan_adherence": "PARTIAL", "grade": "C",
            "notes_md": "开盘前高受阻试探短空 2 手小赚离场。",
        },
        {
            "mode": "QUICK", "workbook_id": wb_main, "symbol": "MNQZ6", "trade_style": "SCALP",
            "opened_at": "2026-11-24T14:50:00Z", "closed_at": "2026-11-24T14:56:00Z", "direction": "LONG",
            "total_qty": "3", "avg_entry_price": "20935.00", "avg_exit_price": "20908.00", "initial_stop_price": "20910.00",
            "mae_price": "20906.00", "mfe_price": "20942.00", "market_cycle": "Breakout", "always_in": "Always In Short",
            "setup_tags": ["Countertrend Scalp"], "mistake_tags": ["Wrong Context"], "plan_adherence": "OFF_PLAN", "grade": "F",
            "notes_md": "空头突破初期盲目挂限价单接飞刀抢反弹被扫损。",
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "ESZ6", "trade_style": "SWING",
            "initial_stop_price": "7046.00", "target_price": "7004.00", "mae_price": "7040.50", "mfe_price": "7001.25",
            "market_cycle": "Broad Channel", "always_in": "Always In Short", "setup_tags": ["S/R Reversal", "20-EMA Gap Bar"],
            "mistake_tags": [], "plan_adherence": "ON_PLAN", "grade": "A", "screenshot_attachment_id": att_tilt24,
            "notes_md": "全天最佳一单：及时纠偏顺应 Always In Short 做空大标普 ES（1 -> 3 手分两批止盈），单笔波段利润丰厚！",
            "execution_legs": [
                {"executed_at": "2026-11-24T15:07:10Z", "action": "SELL", "qty": "1", "price": "7038.00", "fee": "2.50", "leg_note": "首仓破位顺空 (1手 ES, 1R=$400)"},
                {"executed_at": "2026-11-24T15:14:35Z", "action": "SELL", "qty": "2", "price": "7031.50", "fee": "5.00", "leg_note": "反抽 20-EMA 失败顺势加空 (+2手 ES)"},
                {"executed_at": "2026-11-24T15:36:00Z", "action": "BUY", "qty": "1", "price": "7014.00", "fee": "2.50", "leg_note": "1x MM 落袋 1 手"},
                {"executed_at": "2026-11-24T15:46:20Z", "action": "BUY", "qty": "2", "price": "7002.00", "fee": "5.00", "leg_note": "2x MM 目标位完美清仓"},
            ],
        },
        {
            "mode": "QUICK", "workbook_id": wb_main, "symbol": "MESZ6", "trade_style": "SCALP",
            "opened_at": "2026-11-24T15:55:00Z", "closed_at": "2026-11-24T16:03:00Z", "direction": "LONG",
            "total_qty": "4", "avg_entry_price": "7004.00", "avg_exit_price": "6990.00", "initial_stop_price": "6992.00",
            "mae_price": "6989.50", "mfe_price": "7006.50", "market_cycle": "Trading Range", "always_in": "Neutral",
            "setup_tags": ["Impulsive Scalp"], "mistake_tags": ["Wrong Context"], "plan_adherence": "OFF_PLAN", "grade": "F",
            "notes_md": "大赚后心态膨胀，不等双底确认就重手抄底被止损。",
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "MESZ6", "trade_style": "SCALP",
            "initial_stop_price": "6990.00", "target_price": "7020.00", "mae_price": "6974.00", "mfe_price": "7003.50",
            "market_cycle": "Trading Range", "always_in": "Always In Short", "setup_tags": ["Impulsive Scalp"],
            "mistake_tags": ["Added to Loser", "Wrong Context"], "plan_adherence": "OFF_PLAN", "grade": "F",
            "notes_md": "最惨痛违纪单：首仓 2 手做多被套后不肯认输，连续在 6994、6986 逆势补仓至 9 手试图摊平成本，最终在最低点恐慌砍仓（严重击穿单笔 -$300 红线）！",
            "execution_legs": [
                {"executed_at": "2026-11-24T16:11:05Z", "action": "BUY", "qty": "2", "price": "7002.00", "fee": "1.70", "leg_note": "首仓左侧猜底做多 (2手)"},
                {"executed_at": "2026-11-24T16:14:40Z", "action": "BUY", "qty": "3", "price": "6994.00", "fee": "2.55", "leg_note": "违规浮亏第一次补仓 (+3手)"},
                {"executed_at": "2026-11-24T16:18:15Z", "action": "BUY", "qty": "4", "price": "6986.00", "fee": "3.40", "leg_note": "违规撤止损第二次死扛补仓 (+4手 -> 共9手)"},
                {"executed_at": "2026-11-24T16:20:50Z", "action": "SELL", "qty": "9", "price": "6975.00", "fee": "7.65", "leg_note": "击穿心理极限全砍止损 (-9手)"},
            ],
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "MESZ6", "trade_style": "SCALP",
            "initial_stop_price": "6986.00", "target_price": "6960.00", "mae_price": "6988.00", "mfe_price": "6972.50",
            "market_cycle": "Trading Range", "always_in": "Neutral", "setup_tags": ["Impulsive Scalp"],
            "mistake_tags": ["Impulsive Reversal"], "plan_adherence": "OFF_PLAN", "grade": "F",
            "notes_md": "上笔砍仓在地板上仅过 8 秒，情绪上头直接 6 手反手追空，结果正好撞上双底 V 反再挨一耳光！",
            "execution_legs": [
                {"executed_at": "2026-11-24T16:20:58Z", "action": "SELL", "qty": "6", "price": "6974.50", "fee": "5.10", "leg_note": "砍多单 8 秒后冲动反手追空 (6手)"},
                {"executed_at": "2026-11-24T16:26:30Z", "action": "BUY", "qty": "6", "price": "6986.50", "fee": "5.10", "leg_note": "V 型急拉被迫止损 (-6手)"},
            ],
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "NQZ6", "trade_style": "SCALP",
            "initial_stop_price": "20880.00", "target_price": "20935.00", "mae_price": "20878.00", "mfe_price": "20905.00",
            "market_cycle": "Trading Range", "always_in": "Neutral", "setup_tags": ["Late Breakout"],
            "mistake_tags": ["Chased Late Breakout"], "plan_adherence": "OFF_PLAN", "grade": "F",
            "notes_md": "急于回本切到大纳指 NQ 在震荡区间上沿追涨 1 -> 2 手，假突破回落再亏。",
            "execution_legs": [
                {"executed_at": "2026-11-24T16:42:00Z", "action": "BUY", "qty": "1", "price": "20898.00", "fee": "2.50", "leg_note": "区间顶部追多 (1手 NQ)"},
                {"executed_at": "2026-11-24T16:44:15Z", "action": "BUY", "qty": "1", "price": "20903.00", "fee": "2.50", "leg_note": "高位追涨加仓 (+1手 NQ)"},
                {"executed_at": "2026-11-24T16:51:00Z", "action": "SELL", "qty": "2", "price": "20879.25", "fee": "5.00", "leg_note": "假突破跌回区间全损 (-2手)"},
            ],
        },
        {
            "mode": "QUICK", "workbook_id": wb_main, "symbol": "MGCZ6", "trade_style": "SCALP",
            "opened_at": "2026-11-24T17:15:00Z", "closed_at": "2026-11-24T17:24:00Z", "direction": "SHORT",
            "total_qty": "3", "avg_entry_price": "2684.00", "avg_exit_price": "2679.00",
            "mae_price": "2686.20", "mfe_price": "2678.50", "market_cycle": "Trading Range", "always_in": "Neutral",
            "setup_tags": ["Impulsive Scalp"], "mistake_tags": [], "plan_adherence": "OFF_PLAN", "grade": "C",
            "notes_md": "未填初始止损盲打微黄金短空侥幸小赚（典型缺 R 违纪单）。",
        },
        {
            "mode": "QUICK", "workbook_id": wb_main, "symbol": "MNQZ6", "trade_style": "SCALP",
            "opened_at": "2026-11-24T17:38:00Z", "closed_at": "2026-11-24T17:45:00Z", "direction": "LONG",
            "total_qty": "5", "avg_entry_price": "20885.00", "avg_exit_price": "20860.00", "initial_stop_price": "20862.00",
            "mae_price": "20858.50", "mfe_price": "20889.00", "market_cycle": "Trading Range", "always_in": "Neutral",
            "setup_tags": ["Impulsive Scalp"], "mistake_tags": ["Wrong Context"], "plan_adherence": "OFF_PLAN", "grade": "F",
            "notes_md": "午盘死水行情第 9 笔再损，日内峰值利润回吐超 80%，强制锁机停手！",
        },
    ]:
        cli.request("POST", "/intraday/trades", spec)

    cli.request("PUT", f"/journal/workbooks/{wb_main}/days/2026-11-24", {
        "overview": {
            "daily_grade": "F",
            "grade_comment": "典型反面教材日（共 9 笔）：早盘第 3 笔 ES 顺空 1->3 手大赚，但随后在震荡市连打 6 笔违纪 Scalp（含 2->9 手浮亏死扛补仓与 8 秒冲动反手），回吐超 80% 利润，多项红线亮红灯爆表！",
            "executive_summary": "主波段看盘准、拿得住，但大赚后多巴胺上头导致风控全面失守：第 5 笔 MES 浮亏连续两次逆势补仓，紧接着 8 秒秒反手再挨双巴掌。",
            "edge_note": "第 3 笔 ESZ6 S/R Reversal 顺势波段空单（1 -> 3 手分批止盈）",
            "danger_note": "第 5 笔 2->9 手亏损摊平单笔巨亏 + 第 6 笔秒反手 + 全天 9 笔严重过度交易",
            "market_phases": [
                {"title": "早盘双顶假突破转强空主跌段", "start_time": "09:30", "end_time": "10:48", "first_bar": 1, "last_bar": 16, "bias": "BEAR", "measured_move_target": "7002.00", "narrative": "大阴线跌破 20-EMA 后一路顺畅下跌至 2x MM 目标位。"},
                {"title": "午盘双底转宽幅绞肉机震荡 (Whipsaw)", "start_time": "10:48", "end_time": "13:00", "first_bar": 17, "last_bar": 42, "bias": "NEUTRAL", "narrative": "抵达目标位后多空双向假突破扫损，是重仓短线客的坟场。"},
            ],
        },
        "reference": {"my_chart_attachment_id": att_tilt24, "ref_chart_attachment_id": None, "ref_source_title": "", "ref_source_url": "", "ref_english_text": "", "ref_chinese_translation": ""},
        "execution": {
            "notes": [
                {"category": "仓位管理与亏损补仓 (Scaling In)", "comment": "致命伤：第 5 笔在浮亏中连续补仓至 9 手（点开上方第 5 笔可见红色逆势摊平警报条与 4 条成交腿明细）。"},
                {"category": "止损后的情绪反手", "comment": "11:20:50 刚砍完 9 手多单，11:20:58 仅隔 8 秒就 6 手追空被 V 反打脸。"},
            ]
        },
        "conclusion": {
            "what_worked": ["早盘第 3 笔 ES 1->3 手顺空波段执行堪称教科书"],
            "what_didnt": ["单笔盈利丰厚后未启动利润保护锁", "违反『绝不浮亏加仓』第一铁律", "全天交易高达 9 笔（红线上限 5 笔）"],
            "lessons": [
                {"title": "单笔大赚 ≥ +3R 后强制进入防守期", "action": "当日后续最多再开 1 笔 1/2 仓位 A 级顺势单，连亏 2 笔立即关机。"},
                {"title": "大额止损后强制冷静 15 分钟", "action": "严禁止损后 3 根 5 分钟 K 线未走完前反手报复性下单。"},
            ],
            "linked_pattern_i_ds": [pattern_ids[2], pattern_ids[3]],
        },
        "scratchpad": {"markdown": "### 11-24 9 笔交易血泪复盘\n- 点开 **『02 关键交易』** 里的 **第 3 笔（ES 1->3 手盈利波段）** 与 **第 5 笔（MES 2->9 手逆势亏损补仓）** 对比看成交腿明细，一眼看清顺势加仓与逆势摊平的天壤之别！"},
    })

    # --- 3) 2026-11-25 (Wed): 4 trades (Short 2->9 MES + breakeven MNQ + Long NQ reversal) + bilingual BTC review ---
    for spec in [
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "MGCZ6", "trade_style": "SWING",
            "initial_stop_price": "2676.00", "target_price": "2692.00", "mae_price": "2679.20", "mfe_price": "2693.10",
            "market_cycle": "Breakout", "always_in": "Always In Long", "setup_tags": ["Opening Range Breakout"],
            "mistake_tags": [], "plan_adherence": "ON_PLAN", "grade": "A",
            "notes_md": "盘前黄金率先突破亚欧窄区间，2 -> 4 手微黄金稳吃早盘第一波多头利润。",
            "execution_legs": [
                {"executed_at": "2026-11-25T14:12:00Z", "action": "BUY", "qty": "2", "price": "2681.50", "fee": "1.70", "leg_note": "突破首仓做多 (2手 MGC)"},
                {"executed_at": "2026-11-25T14:24:15Z", "action": "BUY", "qty": "2", "price": "2684.80", "fee": "1.70", "leg_note": "回踩不破顺势加仓 (+2手)"},
                {"executed_at": "2026-11-25T14:52:40Z", "action": "SELL", "qty": "4", "price": "2691.90", "fee": "3.40", "leg_note": "美股开盘前全平落袋 (-4手)"},
            ],
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "MESZ6", "trade_style": "SWING",
            "initial_stop_price": "7070.00", "target_price": "7012.00", "mae_price": "7056.50", "mfe_price": "7008.00",
            "market_cycle": "Tight Channel", "always_in": "Always In Short",
            "setup_tags": ["Failed Breakout", "20-EMA Gap Bar"], "mistake_tags": [],
            "plan_adherence": "ON_PLAN", "grade": "A", "screenshot_attachment_id": att_mes25,
            "notes_md": "早盘核心战：跳空低开反弹受阻于 20-EMA，Bar 9 确认 Failed Bull Breakout 做空首仓 2 手，随后顺势两次加仓至 9 手（逼近 10 手上限触发橙色预警），分两批止盈！",
            "execution_legs": [
                {"executed_at": "2026-11-25T15:11:05Z", "action": "SELL", "qty": "2", "price": "7048.00", "fee": "1.70", "leg_note": "首仓信号棒跌破做空 (2手)"},
                {"executed_at": "2026-11-25T15:13:40Z", "action": "SELL", "qty": "3", "price": "7045.00", "fee": "2.55", "leg_note": "跌破开盘低点一加 (+3手)"},
                {"executed_at": "2026-11-25T15:16:10Z", "action": "SELL", "qty": "4", "price": "7041.50", "fee": "3.40", "leg_note": "阴线实体加速二加 (+4手 -> 峰值9手)"},
                {"executed_at": "2026-11-25T15:20:00Z", "action": "BUY", "qty": "5", "price": "7018.00", "fee": "4.25", "leg_note": "1.5x MM 先平大半仓 (-5手)"},
                {"executed_at": "2026-11-25T15:23:15Z", "action": "BUY", "qty": "4", "price": "7010.50", "fee": "3.40", "leg_note": "7010 关口尾仓全平 (-4手)"},
            ],
        },
        {
            "mode": "QUICK", "workbook_id": wb_main, "symbol": "MNQZ6", "trade_style": "SCALP",
            "opened_at": "2026-11-25T16:05:00Z", "closed_at": "2026-11-25T16:17:00Z", "direction": "SHORT",
            "total_qty": "3", "avg_entry_price": "20840.00", "avg_exit_price": "20839.50", "initial_stop_price": "20865.00", "target_price": "20790.00",
            "mae_price": "20851.00", "mfe_price": "20822.00", "market_cycle": "Trading Range", "always_in": "Neutral",
            "setup_tags": ["Second Entry (H2/L2)"], "mistake_tags": [], "plan_adherence": "ON_PLAN", "grade": "B",
            "notes_md": "整数位附近空头动能减弱出现三推楔形底迹象，主动推保本平仓出局（基本平保）。",
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "NQZ6", "trade_style": "SWING",
            "initial_stop_price": "20815.00", "target_price": "20890.00", "mae_price": "20826.00", "mfe_price": "20896.00",
            "market_cycle": "Tight Channel", "always_in": "Always In Long",
            "setup_tags": ["Wedge Bottom", "Micro Channel"], "mistake_tags": [],
            "plan_adherence": "ON_PLAN", "grade": "A",
            "notes_md": "午后确认三推楔形底 + 8 根微通道反转多头，顺势切换做多 NQ（1 -> 2 手），完美吃下反转腿！",
            "execution_legs": [
                {"executed_at": "2026-11-25T17:15:20Z", "action": "BUY", "qty": "1", "price": "20835.00", "fee": "2.50", "leg_note": "楔形底微通道回踩首仓做多 (1手 NQ)"},
                {"executed_at": "2026-11-25T17:32:00Z", "action": "BUY", "qty": "1", "price": "20852.00", "fee": "2.50", "leg_note": "突破早盘高点加仓 (+1手 NQ)"},
                {"executed_at": "2026-11-25T18:14:45Z", "action": "SELL", "qty": "2", "price": "20887.25", "fee": "5.00", "leg_note": "目标阻力位全平止盈 (-2手)"},
            ],
        },
    ]:
        cli.request("POST", "/intraday/trades", spec)

    cli.request("PUT", f"/journal/workbooks/{wb_main}/days/2026-11-25", {
        "overview": {
            "daily_grade": "A",
            "grade_comment": "完美纠偏日（4 笔多空全胜/平保）：上午顺空 MES 2->9 手吃满主跌段，中午见楔形底果断平保空单并反手做多 NQ 1->2 手吃下反转段，零违纪！",
            "executive_summary": "彻底吸取昨日 9 笔乱打教训，全天只做 4 笔高确定性结构，先空后多无缝贴合大盘剧本，峰值利润近乎零回吐。",
            "edge_note": "早盘 Failed Bull Breakout 做空 MES (2->9手) + 午后 Wedge Bottom 反手做多 NQ (1->2手)",
            "danger_note": "第 2 笔 MES 加仓至 9 手触发『最大持仓 9/10 手 (90%)』橙色预警，下次控制在 6~8 手内",
            "market_phases": [
                {"title": "跳空低开与 20-EMA 假突破 (Bar 1-8)", "start_time": "09:30", "end_time": "10:10", "first_bar": 1, "last_bar": 8, "bias": "BEAR", "narrative": "开盘冲击 20-EMA 留长上影线，多头跟进失败。"},
                {"title": "急跌主浪收割 (Bar 9-16)", "start_time": "10:10", "end_time": "10:50", "first_bar": 9, "last_bar": 16, "bias": "BEAR", "measured_move_target": "7010.00", "narrative": "连续阴线直达 2x Opening Range 等距目标。"},
                {"title": "三推楔形底转 8 根微通道多头 (Bar 17-65)", "start_time": "10:50", "end_time": "14:55", "first_bar": 17, "last_bar": 65, "bias": "BULL", "narrative": "整数关口止跌反转，顺势切多 NQ 再下一城。"},
            ],
        },
        "reference": {
            "my_chart_attachment_id": att_mes25,
            "ref_chart_attachment_id": att_btc30,
            "ref_source_title": "E-mini 5 Min: Failed Bull Breakout Below EMA to Wedge Bottom Reversal",
            "ref_source_url": "https://www.brookstradingcourse.com/",
            "ref_english_text": "The E-mini gapped down and formed an Opening Range below the 20-bar EMA. Bulls attempted a breakout on Bar 7, but it failed immediately, creating a high-probability Failed Bull Breakout short setup targeting a 2x Measured Move near 7,010.\n\nAfter three pushes down into a Wedge Bottom around midday, bears took profits and bulls regained Always In Long status via an 8-bar micro-channel rally.",
            "ref_chinese_translation": "E-mini 早盘跳空低开并在 20 周期均线下方形成开盘震荡区间（Opening Range）。多头在 Bar 7 尝试向上突破但迅速失败，构成了高胜率的「多头突破失败（Failed Bull Breakout）」顺势做空机会，目标直指 7,010 附近的 2 倍开盘区间等距目标位（2x Measured Move）。\n\n午盘前后空头三推探底构筑楔形底（Wedge Bottom）并获利了结，随后多头借一波强势 8 根 K 线微通道（8-bar micro-channel）重夺 Always In Long 主导权。",
        },
        "execution": {
            "notes": [
                {"category": "多空转换时机", "comment": "第 3 笔 MNQ 察觉下跌动能衰竭立刻保本离场，为第 4 笔反手做多 NQ 留出绝佳心态与视野。"},
                {"category": "仓位上限控制", "comment": "第 2 笔加至 9 手虽大赚但逼近 10 手红线，已在『04 行为纪律』触发琥珀色预警。"},
            ]
        },
        "conclusion": {
            "what_worked": ["严格按市场阶段切换多空（先做空 MES、平保过渡、再做多 NQ）", "点开外部参考复盘双语弹窗可见进出场点与官方教材如出一辙"],
            "what_didnt": ["第 2 笔二加手数略重（9/10 手）"],
            "lessons": [{"title": "宽止损日按公式锁死加仓总手数", "action": "单品种最大持仓严控在 8 手以内，留足安全垫。"}],
            "linked_pattern_i_ds": [pattern_ids[1], pattern_ids[2], pattern_ids[3]],
        },
        "scratchpad": {"markdown": f"### 11-25 双语对照复盘笔记\n![11-25 复盘标注图](/api/v1/attachments/{att_mes25})\n- 点上方右侧 **【双语对照阅读】** 即可打开 60% 图 + 40% 中英双语阅读窗！"},
    })

    # --- 4) 2026-11-26 (Thu): 5 trades (Long MES 2->6, Short GC 1->2, Loss MNQ, Long NQ 1->3 re-entry, Short ES scalp) ---
    for spec in [
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "MESZ6", "trade_style": "SWING",
            "initial_stop_price": "7062.00", "target_price": "7098.00", "mae_price": "7066.50", "mfe_price": "7101.00",
            "market_cycle": "Tight Channel", "always_in": "Always In Long", "setup_tags": ["Second Entry (H2/L2)", "Prior H/L"],
            "mistake_tags": [], "plan_adherence": "ON_PLAN", "grade": "A", "screenshot_attachment_id": att_nq26,
            "notes_md": "早盘回踩前高支撑形成标准 H2 二次做多信号，2 -> 6 手分两批止盈。",
            "execution_legs": [
                {"executed_at": "2026-11-26T14:40:00Z", "action": "BUY", "qty": "2", "price": "7070.00", "fee": "1.70", "leg_note": "H2 信号棒极值首仓做多 (2手)"},
                {"executed_at": "2026-11-26T14:52:10Z", "action": "BUY", "qty": "4", "price": "7076.50", "fee": "3.40", "leg_note": "突破开盘高点加仓 (+4手 -> 6手)"},
                {"executed_at": "2026-11-26T15:18:00Z", "action": "SELL", "qty": "3", "price": "7092.00", "fee": "2.55", "leg_note": "1x MM 先平半仓 (-3手)"},
                {"executed_at": "2026-11-26T15:35:30Z", "action": "SELL", "qty": "3", "price": "7099.00", "fee": "2.55", "leg_note": "2x MM 尾仓全平 (-3手)"},
            ],
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "GCZ6", "trade_style": "SWING",
            "initial_stop_price": "2699.00", "target_price": "2684.00", "mae_price": "2696.40", "mfe_price": "2683.20",
            "market_cycle": "Broad Channel", "always_in": "Always In Short", "setup_tags": ["Double Top", "Failed Breakout"],
            "mistake_tags": [], "plan_adherence": "ON_PLAN", "grade": "A",
            "notes_md": "黄金 2697 双顶受阻回落做空，1 -> 2 手标准合约稳拿。",
            "execution_legs": [
                {"executed_at": "2026-11-26T15:25:00Z", "action": "SELL", "qty": "1", "price": "2695.00", "fee": "2.50", "leg_note": "双顶颈线首仓做空 (1手 GC)"},
                {"executed_at": "2026-11-26T15:38:00Z", "action": "SELL", "qty": "1", "price": "2692.40", "fee": "2.50", "leg_note": "反抽均线受阻加空 (+1手 GC)"},
                {"executed_at": "2026-11-26T16:15:00Z", "action": "BUY", "qty": "2", "price": "2686.10", "fee": "5.00", "leg_note": "等距目标位全平 (-2手)"},
            ],
        },
        {
            "mode": "QUICK", "workbook_id": wb_main, "symbol": "MNQZ6", "trade_style": "SWING",
            "opened_at": "2026-11-26T16:30:00Z", "closed_at": "2026-11-26T16:44:00Z", "direction": "LONG",
            "total_qty": "4", "avg_entry_price": "20955.00", "avg_exit_price": "20931.00", "initial_stop_price": "20930.00", "target_price": "21010.00",
            "mae_price": "20929.50", "mfe_price": "20964.00", "market_cycle": "Trading Range", "always_in": "Neutral",
            "setup_tags": ["Breakout Pullback"], "mistake_tags": [], "plan_adherence": "ON_PLAN", "grade": "B",
            "notes_md": "微纳指第一次回踩试多遭遇深幅洗盘，严格按初始止损离场 (约 -0.99R)。",
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "NQZ6", "trade_style": "SWING",
            "initial_stop_price": "20940.00", "target_price": "21020.00", "mae_price": "20950.00", "mfe_price": "21026.00",
            "market_cycle": "Tight Channel", "always_in": "Always In Long",
            "setup_tags": ["Second Entry (H2/L2)", "20-EMA Gap Bar"], "mistake_tags": [],
            "plan_adherence": "ON_PLAN", "grade": "A",
            "notes_md": "洗盘结束后出现真正的 20-EMA Gap Bar 二次做多信号，果断重新入场 NQ（1 -> 3 手），一举连本带利赢回！",
            "execution_legs": [
                {"executed_at": "2026-11-26T17:02:00Z", "action": "BUY", "qty": "1", "price": "20958.00", "fee": "2.50", "leg_note": "Gap Bar 突破首仓做多 (1手 NQ)"},
                {"executed_at": "2026-11-26T17:16:30Z", "action": "BUY", "qty": "2", "price": "20972.00", "fee": "5.00", "leg_note": "突破前高确认加仓 (+2手 -> 3手)"},
                {"executed_at": "2026-11-26T17:48:00Z", "action": "SELL", "qty": "2", "price": "21012.00", "fee": "5.00", "leg_note": "主目标位落袋 2 手"},
                {"executed_at": "2026-11-26T18:05:20Z", "action": "SELL", "qty": "1", "price": "21024.50", "fee": "2.50", "leg_note": "移动止盈清尾仓 (-1手)"},
            ],
        },
        {
            "mode": "QUICK", "workbook_id": wb_main, "symbol": "ESZ6", "trade_style": "SCALP",
            "opened_at": "2026-11-26T19:10:00Z", "closed_at": "2026-11-26T19:28:00Z", "direction": "SHORT",
            "total_qty": "1", "avg_entry_price": "7104.00", "avg_exit_price": "7096.50", "initial_stop_price": "7110.00", "target_price": "7094.00",
            "mae_price": "7106.25", "mfe_price": "7095.75", "market_cycle": "Trading Range", "always_in": "Neutral",
            "setup_tags": ["Double Top"], "mistake_tags": [], "plan_adherence": "ON_PLAN", "grade": "B",
            "notes_md": "尾盘高位通道上轨轻仓 1 手 ES 做空回落落袋。",
        },
    ]:
        cli.request("POST", "/intraday/trades", spec)

    cli.request("PUT", f"/journal/workbooks/{wb_main}/days/2026-11-26", {
        "overview": {
            "daily_grade": "A",
            "grade_comment": "全天 5 笔（3 多 2 空，涵盖 MES 2->6手、GC 1->2手、NQ 1->3手）：第 3 笔试多被扫损后心态丝毫不乱，第 4 笔抓准 Gap Bar 重新入场大赚！",
            "executive_summary": "展现了成熟的职业执行力——正常止损不抗拒、二次信号出现不怂，多品种多空节奏张弛有度。",
            "edge_note": "止损后原地满血捕捉 NQ 20-EMA Gap Bar 二次启动（1 -> 3 手大波段）",
            "danger_note": "全天 5 笔刚好踩在每日笔数上限边缘（5/5 笔），见好就收未越线",
            "market_phases": [
                {"title": "早盘股指稳步推升 & 黄金双顶回落", "start_time": "09:30", "end_time": "11:15", "first_bar": 1, "last_bar": 21, "bias": "BULL", "narrative": "早盘双向捕捉 MES 多单与 GC 空单双丰收。"},
                {"title": "午盘深回踩洗盘后二次主升", "start_time": "11:15", "end_time": "13:30", "first_bar": 22, "last_bar": 48, "bias": "BULL", "narrative": "跌破 20-EMA 形成单根 Gap Bar 诱空后强势拉起创新高。"},
            ],
        },
        "reference": {"my_chart_attachment_id": att_nq26, "ref_chart_attachment_id": None, "ref_source_title": "", "ref_source_url": "", "ref_english_text": "", "ref_chinese_translation": ""},
        "execution": {"notes": [{"category": "止损后的二次入场执行力", "comment": "第 3 笔 MNQ 止损后不赌气、不恐高，等真正 H2 信号棒收出果断切 NQ 1->3 手赢回全场。"}]},
        "conclusion": {
            "what_worked": ["把第一次止损当成探路成本，第二次真突破敢于顺势加仓", "严格卡住每日 5 笔上限收工"],
            "what_didnt": ["第 3 笔入场略早了 1 根 K 线"],
            "lessons": [{"title": "20-EMA 下方首次突破等收盘确认", "action": "避免在阴线未收完时提前左侧挂单接针。"}],
            "linked_pattern_i_ds": [pattern_ids[0], pattern_ids[1]],
        },
        "scratchpad": {"markdown": "### 11-26 复盘随记\n- 全天 **5 笔交易**，多空皆有盈利，分批加减仓节奏极为丝滑。"},
    })

    # --- 5) 2026-11-30 (Mon — today ET, default selected date): 5 rich trades with full legs ---
    for spec in [
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "GCZ6", "trade_style": "SWING",
            "initial_stop_price": "2681.50", "target_price": "2702.00", "mae_price": "2684.20", "mfe_price": "2703.60",
            "market_cycle": "Breakout", "always_in": "Always In Long",
            "setup_tags": ["Opening Range Breakout", "Measured Move"], "mistake_tags": [],
            "plan_adherence": "ON_PLAN", "grade": "A", "screenshot_attachment_id": att_gc,
            "notes_md": "早盘第一枪：伦敦美盘重叠时段黄金强势突破早盘窄整理平台，首仓 1 手 GC 锁死 $450 风险，突破加 1 手，分两批止盈！",
            "execution_legs": [
                {"executed_at": "2026-11-30T13:35:10Z", "action": "BUY", "qty": "1", "price": "2686.00", "fee": "2.50", "leg_note": "突破早盘箱体首仓做多 (1手 GC)"},
                {"executed_at": "2026-11-30T13:48:25Z", "action": "BUY", "qty": "1", "price": "2689.50", "fee": "2.50", "leg_note": "回踩箱体顶确认加仓 (+1手 -> 2手)"},
                {"executed_at": "2026-11-30T14:16:00Z", "action": "SELL", "qty": "1", "price": "2698.00", "fee": "2.50", "leg_note": "1.5x MM 减半锁利 (-1手)"},
                {"executed_at": "2026-11-30T14:32:40Z", "action": "SELL", "qty": "1", "price": "2701.00", "fee": "2.50", "leg_note": "整数关口清尾仓 (-1手)"},
            ],
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "NQZ6", "trade_style": "SWING",
            "initial_stop_price": "21038.00", "target_price": "20980.00", "mae_price": "21037.50", "mfe_price": "21014.00",
            "market_cycle": "Trading Range", "always_in": "Neutral",
            "setup_tags": ["Failed Breakout"], "mistake_tags": [],
            "plan_adherence": "ON_PLAN", "grade": "B",
            "notes_md": "美股开盘纳指冲高前高上影线试空 1 手，随后多头强承接反包，严格按计划在窄止损离场 (约 -0.96R)。",
            "execution_legs": [
                {"executed_at": "2026-11-30T14:38:05Z", "action": "SELL", "qty": "1", "price": "21025.00", "fee": "2.50", "leg_note": "前高假突破试空 (1手 NQ)"},
                {"executed_at": "2026-11-30T14:46:50Z", "action": "BUY", "qty": "1", "price": "21037.50", "fee": "2.50", "leg_note": "阳线反包触及保护止损 (-1手)"},
            ],
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "MESZ6", "trade_style": "SWING",
            "initial_stop_price": "7102.00", "target_price": "7168.00", "mae_price": "7108.50", "mfe_price": "7173.00",
            "market_cycle": "Tight Channel", "always_in": "Always In Long",
            "setup_tags": ["Opening Reversal", "Second Entry (H2/L2)"], "mistake_tags": [],
            "plan_adherence": "ON_PLAN", "grade": "A", "screenshot_attachment_id": att_mes30,
            "notes_md": "今日皇冠之战：标普回踩周五收盘价构筑双底 Opening Reversal，首仓 2 手锁定 $100 初始 1R，随后顺势两次加仓至 8 手，在 1.5x MM 与 2x MM 分两批止盈！",
            "execution_legs": [
                {"executed_at": "2026-11-30T14:52:10Z", "action": "BUY", "qty": "2", "price": "7112.00", "fee": "1.70", "leg_note": "首仓双底信号棒突破做多 (2手, 1R=$100)"},
                {"executed_at": "2026-11-30T15:12:25Z", "action": "BUY", "qty": "3", "price": "7124.00", "fee": "2.55", "leg_note": "突破前8根开盘高点一加 (+3手 -> 5手)"},
                {"executed_at": "2026-11-30T15:34:40Z", "action": "BUY", "qty": "3", "price": "7136.00", "fee": "2.55", "leg_note": "回踩 20-EMA H2 信号二加 (+3手 -> 峰值8手)"},
                {"executed_at": "2026-11-30T16:05:15Z", "action": "SELL", "qty": "4", "price": "7156.00", "fee": "3.40", "leg_note": "1.5x MM 分批平半仓锁利 (-4手)"},
                {"executed_at": "2026-11-30T16:28:50Z", "action": "SELL", "qty": "4", "price": "7172.00", "fee": "3.40", "leg_note": "2x MM 目标位清尾仓 (-4手)"},
            ],
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "MNQZ6", "trade_style": "SWING",
            "initial_stop_price": "21148.00", "target_price": "21088.00", "mae_price": "21139.00", "mfe_price": "21084.50",
            "market_cycle": "Broad Channel", "always_in": "Always In Short",
            "setup_tags": ["Wedge Top", "Double Top"], "mistake_tags": [],
            "plan_adherence": "ON_PLAN", "grade": "A",
            "notes_md": "午盘纳指三推楔形超买背离，顺势轻仓做空微纳指 MNQ（3 -> 6 手）吃回调波段。",
            "execution_legs": [
                {"executed_at": "2026-11-30T16:55:00Z", "action": "SELL", "qty": "3", "price": "21132.00", "fee": "2.55", "leg_note": "三推楔形顶首仓做空 (3手 MNQ)"},
                {"executed_at": "2026-11-30T17:08:20Z", "action": "SELL", "qty": "3", "price": "21124.00", "fee": "2.55", "leg_note": "跌破微趋势线加空 (+3手 -> 6手)"},
                {"executed_at": "2026-11-30T17:36:10Z", "action": "BUY", "qty": "6", "price": "21087.00", "fee": "5.10", "leg_note": "回踩早盘突破口支撑全平 (-6手)"},
            ],
        },
        {
            "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "ESZ6", "trade_style": "SCALP",
            "initial_stop_price": "7156.00", "target_price": "7176.00", "mae_price": "7160.25", "mfe_price": "7166.50",
            "market_cycle": "Trading Range", "always_in": "Neutral",
            "setup_tags": ["Breakout Pullback"], "mistake_tags": [],
            "plan_adherence": "PARTIAL", "grade": "B",
            "notes_md": "下午横盘突破回踩试多 ES 1 手，上方买盘动能趋缓主动微利保本出局。",
            "execution_legs": [
                {"executed_at": "2026-11-30T18:20:00Z", "action": "BUY", "qty": "1", "price": "7162.50", "fee": "2.50", "leg_note": "回踩前高试多 (1手 ES)"},
                {"executed_at": "2026-11-30T18:42:00Z", "action": "SELL", "qty": "1", "price": "7164.25", "fee": "2.50", "leg_note": "动能停滞主动保本微利离场 (-1手)"},
            ],
        },
    ]:
        cli.request("POST", "/intraday/trades", spec)

    cli.request("PUT", f"/journal/workbooks/{wb_main}/days/2026-11-30", {
        "overview": {
            "daily_grade": "A",
            "grade_comment": "11 月收官代表作（全天 5 笔：3 多 2 空，涵盖 GC 1->2手、NQ 1手止损、MES 2->8手主升浪、MNQ 3->6手回调空、ES 1手保本），全线守住 6 大纪律红线！",
            "executive_summary": "早盘先抓黄金突破多单开门红；美股开盘 NQ 试空被反包立刻认赔并无缝切换多头思维，重锤捕捉 MES 双底 2->8 手主升浪，午盘再顺手做空 MNQ 三推楔形回调。",
            "edge_note": "第 3 笔 MES Opening Reversal + H2 三段式建仓（2 -> 5 -> 8 手，首仓锁死 $100 风险博取超大盈亏比）",
            "danger_note": "全天 5 笔紧贴每日 5 笔上限、峰值持仓 8 手达 80% 预警线，节奏饱满且未越红线",
            "market_phases": [
                {"title": "盘前黄金箱体突破 & 美股开盘双底确认 (08:30-09:55)", "start_time": "08:30", "end_time": "09:55", "first_bar": 1, "last_bar": 8, "bias": "BULL", "measured_move_target": "7170.00", "narrative": "黄金率先走强；股指开盘假跌测试周五收盘价后迅速收复，确立多头主基调。"},
                {"title": "标普窄通道主升浪推进 (09:55-11:30)", "start_time": "09:55", "end_time": "11:30", "first_bar": 9, "last_bar": 28, "bias": "BULL", "measured_move_target": "7172.00", "narrative": "连续阳线站稳 20-EMA，给足两次高质量顺势加仓窗口并精准抵达 2x MM。"},
                {"title": "午盘纳指楔形回调与高位横盘消化 (11:50-14:00)", "start_time": "11:50", "end_time": "14:00", "first_bar": 32, "last_bar": 58, "bias": "NEUTRAL", "narrative": "目标达成后捕获一波 MNQ 高位三推回调空单，随后转入横盘保本收工。"},
            ],
        },
        "reference": {
            "my_chart_attachment_id": att_mes30,
            "ref_chart_attachment_id": att_btc30,
            "ref_source_title": "E-mini S&P 500: Opening Reversal, 3-Step Scale-In & Wedge Top Pullback",
            "ref_source_url": "https://www.brookstradingcourse.com/",
            "ref_english_text": "After testing Friday's close in the first 30 minutes, the E-mini formed a Higher Low Double Bottom Opening Reversal. Bar 9 triggered an Always In Long breakout above the 8-bar Opening Range.\n\nTraders who entered 2 contracts on the initial reversal, scaled in on the breakout and the first H2 pullback to the 20-EMA captured a textbook 2x Measured Move up to 7,172 before a midday three-push Wedge Top pullback.",
            "ref_chinese_translation": "早盘前 30 分钟回踩测试周五收盘价后，E-mini 构筑了更高的双底开盘反转（Higher Low Double Bottom Opening Reversal）。Bar 9 向上突破前 8 根开盘区间（Opening Range）确立 Always In Long 多头趋势。\n\n在初始反转信号建首仓、并在区间突破及首次回踩 20-EMA 的 H2 信号分批顺势加仓（scale in）的交易者，在午盘出现三推楔形顶（Wedge Top）回调前完整拿到了直达 7,172 的 2 倍开盘区间等距涨幅（2x Measured Move）。",
        },
        "execution": {
            "notes": [
                {"category": "多空双向灵活应对", "comment": "第 2 笔 NQ 试空被反包后零犹豫止损，几分钟后立刻在 MES 双底反手做多赢回数倍利润。"},
                {"category": "三段式加仓与分批止盈", "comment": "点开上方『02 关键交易』第 3 笔可见完整 5 条成交腿明细（2 -> 5 -> 8 手建仓，4 + 4 手分批平仓）。"},
            ]
        },
        "conclusion": {
            "what_worked": ["早盘做多 GC + 主升浪做多 MES + 午盘做空 MNQ 多空通吃", "所有加仓均建立在首仓已脱离成本浮盈之上"],
            "what_didnt": ["下午第 5 笔 ES 横盘期试单性价比一般，可省去"],
            "lessons": [{"title": "固化『首仓锁 1R + 突破/H2 两段加仓 + 1.5x/2x MM 分批止盈』标准模型", "action": "12 月继续严格按此多腿模板执行。"}],
            "linked_pattern_i_ds": [pattern_ids[0], pattern_ids[1], pattern_ids[3]],
        },
        "scratchpad": {"markdown": f"### 11-30 月度收官复盘随手记\n![今日多空实战复盘图](/api/v1/attachments/{att_mes30})\n- 点开上方 **『02 关键交易』** 任意一笔即可展开 **12 项核心指标 + 加仓盈亏拆解预警条 + 逐腿成交时间表**！"},
    })

    # Seed 6 sandbox trades in SIM workbook (CL Crude Oil multi-leg tests)
    for idx in range(6):
        t0 = dt.datetime(2026, 11, 18 + idx, 15, 0, 0, tzinfo=dt.UTC)
        if t0.weekday() >= 5:
            t0 += dt.timedelta(days=2)
        dirc = "LONG" if idx % 2 == 0 else "SHORT"
        sgn = 1.0 if dirc == "LONG" else -1.0
        win = idx != 2
        cli.request("POST", "/intraday/trades", {
            "mode": "EXECUTIONS", "workbook_id": wb_sim, "symbol": "CL", "trade_style": "SWING",
            "initial_stop_price": f"{69.20 - sgn * 0.45:.2f}", "target_price": f"{69.20 + sgn * 1.10:.2f}",
            "market_cycle": "Breakout", "always_in": "Always In Long" if dirc == "LONG" else "Always In Short",
            "setup_tags": ["CL EIA Inventory Breakout"], "mistake_tags": [],
            "plan_adherence": "ON_PLAN", "grade": "B",
            "notes_md": "模拟盘沙盒测试原油 CL（乘数 1000）库存数据突破分批进出策略，隔离在 SIM 账本不污染实盘总览。",
            "execution_legs": build_scaled_legs(t0, 38, dirc, 69.20, round(69.20 + sgn * (0.85 if win else -0.42), 2), 2.40, [1, 1], [1, 1], winning_scale=win),
        })

    # Realistic US stock portfolio (acc_us_main) across 2026-06 -> 2026-11
    acc_main = "acc_us_main"
    stock_acts = [
        ("DEPOSIT", None, "2026-06-02T13:30:00Z", None, None, "0", "100000.00", None, "初始美股长波段本金转入"),
        ("BUY", "SPY", "2026-06-05T14:00:00Z", "40", "530.00", "2.00", "-21202.00", None, "建立标普 500 核心底仓"),
        ("BUY", "QQQ", "2026-06-10T14:15:00Z", "35", "465.00", "2.00", "-16277.00", None, "建立纳指 100 科技底仓"),
        ("BUY", "NVDA", "2026-06-18T14:30:10Z", "12", "1180.00", "2.50", "-14162.50", None, "NVDA 拆股前首笔建仓 (Lot 1)"),
        ("SPLIT", "NVDA", "2026-07-01T13:30:00Z", None, None, "0", "0", "10", "NVDA 1 拆 10 拆股事件（持仓自动变为 120 股，均价降至 $118.02）"),
        ("BUY", "NVDA", "2026-08-08T15:00:25Z", "80", "106.50", "1.80", "-8521.80", None, "8 月回调逢低加仓 NVDA (Lot 2)"),
        ("BUY", "AAPL", "2026-07-15T14:20:00Z", "70", "218.00", "1.50", "-15261.50", None, "Apple AI 换机周期配置"),
        ("BUY", "MSFT", "2026-08-19T14:40:00Z", "35", "415.00", "1.50", "-14526.50", None, "微软云计算核心仓"),
        ("BUY", "AMD", "2026-09-04T14:10:00Z", "90", "142.00", "2.00", "-12782.00", None, "AMD 波段试单买入"),
        ("DEPOSIT", None, "2026-09-15T13:30:00Z", None, None, "0", "20000.00", None, "Q3 追加投资资金"),
        ("DIVIDEND", "SPY", "2026-09-30T16:00:00Z", None, None, "0", "72.40", None, "SPY Q3 季度现金分红"),
        ("DIVIDEND", "AAPL", "2026-10-08T16:00:00Z", None, None, "0", "38.50", None, "AAPL 季度分红"),
        ("TAX", "AAPL", "2026-10-08T16:00:05Z", None, None, "0", "-3.85", None, "美股股息 10% 预扣税"),
        ("SELL", "AMD", "2026-10-21T15:30:00Z", "90", "164.50", "2.00", "14803.00", None, "AMD 波段止盈清仓（实现净利 +$2,021.00，进入已清仓历史）"),
        ("SELL", "NVDA", "2026-11-06T15:10:00Z", "40", "146.00", "1.60", "5838.40", None, "NVDA 高位减仓 40 股锁定部分利润（FIFO 优先扣减 Lot 1）"),
        ("BUY", "META", "2026-11-12T14:50:00Z", "25", "582.00", "1.50", "-14551.50", None, "新开 META 广告与 AI 应用仓位"),
        ("DIVIDEND", "MSFT", "2026-11-19T16:00:00Z", None, None, "0", "57.75", None, "MSFT 季度股息到账"),
        ("INTEREST", None, "2026-11-28T17:00:00Z", None, None, "0", "142.80", None, "闲置美元现金管理月度利息"),
    ]
    for act_type, sym, occ, qty_s, px_s, fee_s, net_s, ratio_s, note in stock_acts:
        cli.request("POST", "/stocks/activities", {
            "account_id": acc_main, "symbol": sym, "activity_type": act_type,
            "occurred_at": occ, "qty": qty_s, "price": px_s, "fee": fee_s,
            "net_amount": net_s, "split_ratio": ratio_s, "notes_md": note,
        })

    for sym, close_px in [
        ("SPY", "603.50"), ("QQQ", "518.40"), ("NVDA", "148.80"),
        ("AAPL", "237.60"), ("MSFT", "438.20"), ("META", "614.50"), ("AMD", "158.00"),
    ]:
        cli.request("PUT", f"/stocks/quotes/{sym}", {
            "quote_date": "2026-11-30", "close_price": close_px, "currency": "USD",
        })

    for sym, sp, tp, note in [
        ("NVDA", "132.00", "175.00", "AI 算力龙头核心持仓，跌破 50 日均线减半，目标看财报后新高"),
        ("AAPL", "218.00", "260.00", "稳健底仓，回踩前高平台不破持有"),
        ("MSFT", "405.00", "480.00", "企业级 Copilot 商业化兑现跟踪"),
        ("META", "548.00", "680.00", "估值性价比最优大科技标的"),
        ("SPY", "575.00", "640.00", "美股大盘压舱石"),
        ("QQQ", "488.00", "565.00", "纳指趋势跟踪仓"),
    ]:
        cli.request("PUT", f"/stocks/accounts/{acc_main}/position-plans/{sym}", {
            "stop_price": sp, "target_price": tp, "notes_md": note,
        })

    ov = cli.request("GET", "/analytics/overview?unit=R")
    ov_usd = cli.request("GET", "/analytics/overview?unit=%24")
    d30 = cli.request("GET", f"/journal/workbooks/{wb_main}/days/2026-11-30")
    d24 = cli.request("GET", f"/journal/workbooks/{wb_main}/days/2026-11-24")
    print(json.dumps({
        "live_intraday_trades": ov["kp_is"]["trade_count"],
        "net_r": ov["kp_is"]["net_pnl"],
        "net_usd": ov_usd["kp_is"]["net_pnl"],
        "win_rate_pct": ov["kp_is"]["win_rate"],
        "profit_factor": ov["kp_is"]["profit_factor"],
        "nov30_trades": len(d30["trades"]),
        "nov30_legs": sum(len(t["executions"]) for t in d30["trades"]),
        "nov24_trades": len(d24["trades"]),
        "nov24_legs": sum(len(t["executions"]) for t in d24["trades"]),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
