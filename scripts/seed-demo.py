#!/usr/bin/env python3
"""Seed realistic Futures (GC/NQ/ES/MES/MNQ/MGC) & US Stock demo data into Portfolio."""

from __future__ import annotations

import argparse
import datetime as dt
import http.client
import json
import math
import random
import struct
from typing import Any
import urllib.parse
import zlib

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
    " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "B": ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
    "C": ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
    "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    "G": ["01111", "10000", "10000", "10011", "10001", "10001", "01111"],
    "M": ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
    "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    "Q": ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
    "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
    "X": ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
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

    # EMA20 curve
    ema = prices[0][3]
    k = 2.0 / 11.0
    prev_pt: tuple[int, int] | None = None
    for idx, c in enumerate(prices):
        ema = c[3] * k + ema * (1.0 - k)
        pt = (int(pad_l + (idx + 0.5) * step), y_of(ema))
        if prev_pt is not None:
            draw_line(prev_pt[0], prev_pt[1], pt[0], pt[1], (217, 119, 245), thick=2)
        prev_pt = pt

    # Candlesticks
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

    # Encode valid PNG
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


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8791")
    args = parser.parse_args()

    cli = Client(args.base_url)
    existing = cli.request("GET", "/intraday/trades?limit=1")
    if int(existing["total"]) > 0:
        print(f"Ledger already has {existing['total']} intraday trades; skipping duplicate seed.")
        return

    # Ensure CL custom futures exists (idempotent check)
    insts = cli.request("GET", "/settings/instruments")
    if not any(i["symbol"] == "CL" for i in insts):
        cli.request("POST", "/settings/instruments", {
            "symbol": "CL", "name": "WTI Crude Oil Futures", "asset_class": "FUTURES",
            "root_symbol": "CL", "multiplier": "1000", "tick_size": "0.01",
            "default_fee_per_unit": "2.40", "currency": "USD", "is_active": True,
        })

    # Generate & upload 4 annotated K-line PNG charts
    s_mes30 = gen_series(7112.0, 42, 0.85, 3.2, 101)
    att_mes30 = cli.upload_png_bytes(
        "mes_20261130_my_review.png",
        render_chart_png_bytes(
            "MESZ6 5M  2026-11-30  MY REVIEW  +14.17R",
            s_mes30,
            [(8, s_mes30[8][2], "BUY", "B9 +2"), (13, s_mes30[13][3], "BUY", "B14 +4"), (31, s_mes30[31][1], "SELL", "B32 EXIT 6")],
        ),
    )
    att_btc30 = cli.upload_png_bytes(
        "btc_20261130_official.png",
        render_chart_png_bytes(
            "ES 5M  OPENING RANGE BREAKOUT TO 2X MM",
            s_mes30,
            [(7, s_mes30[7][1], "BUY", "OR BO"), (20, s_mes30[20][2], "BUY", "EMA20"), (33, s_mes30[33][1], "SELL", "2X MM")],
        ),
    )
    s_mes25 = gen_series(7055.0, 40, -0.95, 3.6, 202)
    att_mes25 = cli.upload_png_bytes(
        "mes_20261125_short_swing.png",
        render_chart_png_bytes(
            "MESZ6 5M  2026-11-25  SHORT SWING +1204",
            s_mes25,
            [(9, s_mes25[9][1], "SELL", "B10 -2"), (11, s_mes25[11][3], "SELL", "B12 -6"), (22, s_mes25[22][2], "BUY", "B23 +8")],
        ),
    )
    s_gc = gen_series(2685.0, 38, 0.65, 2.4, 303)
    att_gc = cli.upload_png_bytes(
        "gc_opening_breakout.png",
        render_chart_png_bytes(
            "GCZ6 5M  GOLD OPENING BREAKOUT +1635",
            s_gc,
            [(6, s_gc[6][2], "BUY", "B7 +1 GC"), (26, s_gc[26][1], "SELL", "B27 EXIT")],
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
            "summary": "前 8~18 根 5 分钟 K 线形成开盘震荡区间后，一旦出现带跟随棒的强实体突破，可将开盘区间高度翻倍作为当日主 Swing 止盈目标，避免过早下车。",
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
            "summary": "高波动日信号棒振幅扩大时严禁习惯性满手开仓；最大允许手数 = floor(单笔红线 $300 / (止损点数 × 合约乘数))，确保 1R 恒定可控。",
            "book_name": "个人实盘风控推论（基于 Brooks 交易者方程）",
            "chapter_ref": "Risk Management & Trader's Equation",
            "print_page": "51",
            "pdf_page": "79",
            "is_book_explicit": False,
            "attachment_id": att_gc,
        },
    ]
    pattern_ids = [str(cli.request("POST", "/settings/pattern-cards", c)["id"]) for c in card_specs]

    # Create additional Workbooks
    wb_main = "wb_default_live"
    wb_gc = str(cli.request("POST", "/journal/workbooks", {
        "name": "GC 黄金突破专练", "kind": "LIVE", "include_in_stats": True, "sort_order": 2, "is_archived": False,
    })["id"])
    wb_sim = str(cli.request("POST", "/journal/workbooks", {
        "name": "模拟盘策略沙盒", "kind": "SIM", "include_in_stats": False, "sort_order": 3, "is_archived": False,
    })["id"])

    # Seed historical Futures trades (Oct 5 -> Nov 23) across MES, ES, NQ, MNQ, GC, MGC
    rng = random.Random(20261130)
    days = business_days(dt.date(2026, 10, 5), dt.date(2026, 11, 23))
    tilt_days = {dt.date(2026, 10, 22), dt.date(2026, 11, 10), dt.date(2026, 11, 18)}
    specs_pool = [
        ("MESZ6", 5.0, 6980.0, 8.0, wb_main),
        ("NQZ6", 20.0, 20850.0, 12.0, wb_main),
        ("MNQZ6", 2.0, 20850.0, 30.0, wb_main),
        ("ESZ6", 50.0, 6980.0, 4.5, wb_main),
        ("GCZ6", 100.0, 2670.0, 2.5, wb_gc),
        ("MGCZ6", 10.0, 2670.0, 8.0, wb_gc),
    ]
    setups_good = ["Second Entry (H2/L2)", "Opening Reversal", "Failed Breakout", "Wedge Bottom/Top", "20-EMA Gap Bar", "Breakout Pullback"]
    cycles_good = ["Tight Channel", "Broad Channel", "Breakout"]

    for d in days:
        is_tilt = d in tilt_days
        n_trades = rng.randint(5, 6) if is_tilt else rng.randint(2, 3)
        for idx in range(n_trades):
            sym, mult, base_px, stop_pts, target_wb = specs_pool[(d.toordinal() + idx) % len(specs_pool)]
            direction = "LONG" if (idx + d.day) % 2 == 0 else "SHORT"
            sgn = 1.0 if direction == "LONG" else -1.0
            hr = [14, 15, 16, 18, 19, 13, 20][idx % 7]
            mn = rng.randint(2, 48)
            opened = dt.datetime(d.year, d.month, d.day, hr, mn, 15, tzinfo=dt.UTC)
            hold_mins = rng.randint(3, 9) if (is_tilt and idx >= 2) else rng.randint(14, 52)
            closed = opened + dt.timedelta(minutes=hold_mins)
            entry_px = round(base_px + (d.day - 15) * 3.5 + idx * 2.0, 2)
            qty = 1 if mult >= 20 else rng.choice([2, 3, 4])

            if is_tilt and idx >= 1:
                r_mult = rng.choice([-1.20, -0.95, -1.35, 0.40, -1.05])
                style = "SCALP"
                grade = "F" if r_mult < 0 else "C"
                adherence = "OFF_PLAN" if r_mult < 0 else "PARTIAL"
                mistakes = [rng.choice(["Added to Loser", "Wrong Context", "Impulsive Reversal", "Chased Late Breakout"])]
                cycle = "Trading Range"
                always_in = "Neutral"
                setup = ["Impulsive Scalp"]
            else:
                win = rng.random() < 0.67
                r_mult = round(rng.uniform(1.45, 3.25), 2) if win else round(rng.uniform(-0.98, -0.55), 2)
                style = "SWING"
                grade = "A" if r_mult >= 1.5 or r_mult >= -0.85 else "B"
                adherence = "ON_PLAN"
                mistakes = []
                cycle = rng.choice(cycles_good)
                always_in = "Always In Long" if direction == "LONG" else "Always In Short"
                setup = [rng.choice(setups_good)]

            stop_dist = round(stop_pts * rng.uniform(0.85, 1.15), 2)
            stop_px = round(entry_px - sgn * stop_dist, 2)
            target_px = round(entry_px + sgn * stop_dist * 2.5, 2)
            exit_px = round(entry_px + sgn * round(stop_dist * r_mult, 2), 2)
            mae_pts = round(stop_dist * (rng.uniform(0.18, 0.55) if r_mult > 0 else abs(r_mult) * 1.05), 2)
            mfe_pts = round(stop_dist * (r_mult * rng.uniform(1.08, 1.30) if r_mult > 0 else rng.uniform(0.25, 0.85)), 2)
            omit_stop = is_tilt and idx == n_trades - 1

            payload: dict[str, Any] = {
                "mode": "QUICK",
                "workbook_id": target_wb,
                "symbol": sym,
                "opened_at": opened.isoformat().replace("+00:00", "Z"),
                "closed_at": closed.isoformat().replace("+00:00", "Z"),
                "direction": direction,
                "trade_style": style,
                "total_qty": str(qty),
                "avg_entry_price": f"{entry_px:.2f}",
                "avg_exit_price": f"{exit_px:.2f}",
                "mae_price": f"{round(entry_px - sgn * mae_pts, 2):.2f}",
                "mfe_price": f"{round(entry_px + sgn * mfe_pts, 2):.2f}",
                "market_cycle": cycle,
                "always_in": always_in,
                "setup_tags": setup,
                "mistake_tags": mistakes,
                "plan_adherence": adherence,
                "grade": grade,
                "notes_md": f"{setup[0]} · {'严格按信号棒极值挂单执行，顺应大周期背景。' if not mistakes else '震荡区间内过早主观预判，触发纪律警示。'}",
            }
            if not omit_stop:
                payload["initial_stop_price"] = f"{stop_px:.2f}"
                payload["target_price"] = f"{target_px:.2f}"
            cli.request("POST", "/intraday/trades", payload)

    # Curated Day 2026-11-24: F-grade Tilt Day (Swing Win + Scalp Giveback)
    cli.request("POST", "/intraday/trades", {
        "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "MESZ6", "trade_style": "SWING",
        "initial_stop_price": "7055.00", "target_price": "6995.00", "mae_price": "7042.00", "mfe_price": "6992.00",
        "market_cycle": "Broad Channel", "always_in": "Always In Short", "setup_tags": ["S/R Reversal", "20-EMA Gap Bar"],
        "mistake_tags": [], "plan_adherence": "ON_PLAN", "grade": "A",
        "notes_md": "早盘精准识别前高双顶阻力假突破，首仓 2 手试仓确认后顺势加至 6 手，拿满 2x Measured Move 主跌波段。",
        "execution_legs": [
            {"executed_at": "2026-11-24T15:07:10Z", "action": "SELL", "qty": "2", "price": "7038.00", "fee": "1.70", "leg_note": "首仓破位入场"},
            {"executed_at": "2026-11-24T15:12:35Z", "action": "SELL", "qty": "4", "price": "7031.50", "fee": "3.40", "leg_note": "顺势阴线实体收盘加仓"},
            {"executed_at": "2026-11-24T15:44:20Z", "action": "BUY", "qty": "6", "price": "6996.25", "fee": "5.10", "leg_note": "抵达 2x MM 目标位全平"},
        ],
    })
    for t_hr, t_mn, dirc, e_px, x_px, st_px, q_sz, m_tag, note in [
        (14, 52, "SHORT", "7040.00", "7035.00", "7048.00", "2", [], "开盘试探短空小赚离场"),
        (15, 55, "LONG", "7002.00", "6988.00", "6990.00", "4", ["Wrong Context"], "大赚后主观抄底窄跌通道被止损"),
        (16, 12, "LONG", "6995.00", "6976.00", "6983.00", "6", ["Added to Loser", "Wrong Context"], "浮亏中违规逆势补仓试图摊平成本，单笔击穿 $300 红线！"),
        (16, 28, "SHORT", "6974.00", "6986.00", "6985.00", "4", ["Impulsive Reversal"], "止损后 5 秒内情绪化反手追空遭遇 V 反"),
        (16, 45, "LONG", "6989.00", "6981.00", "6980.00", "3", ["Chased Late Breakout"], "震荡区间顶部追涨三连损，触发停手铁律强制关软"),
    ]:
        t_open = dt.datetime(2026, 11, 24, t_hr, t_mn, 0, tzinfo=dt.UTC)
        t_close = t_open + dt.timedelta(minutes=6)
        cli.request("POST", "/intraday/trades", {
            "mode": "QUICK", "workbook_id": wb_main, "symbol": "MESZ6", "trade_style": "SCALP",
            "opened_at": t_open.isoformat().replace("+00:00", "Z"), "closed_at": t_close.isoformat().replace("+00:00", "Z"),
            "direction": dirc, "total_qty": q_sz, "avg_entry_price": e_px, "avg_exit_price": x_px, "initial_stop_price": st_px,
            "market_cycle": "Trading Range", "always_in": "Neutral", "setup_tags": ["Impulsive Scalp"],
            "mistake_tags": m_tag, "plan_adherence": "OFF_PLAN" if m_tag else "PARTIAL", "grade": "F" if m_tag else "C",
            "notes_md": note,
        })

    cli.request("PUT", f"/journal/workbooks/{wb_main}/days/2026-11-24", {
        "overview": {
            "daily_grade": "F",
            "grade_comment": "虽早盘第 2 笔 Swing 大赚，但午盘进入震荡后连续 4 笔违纪打 Scalp 含浮亏逆势加仓，回吐大半峰值利润并触发连亏 3 笔停手线，判 F 级红牌警示！",
            "executive_summary": "早盘顺势波段执行极佳，但大胜后未能克服手痒，在底部宽震荡区间频繁打短线并犯下『亏损加仓』大忌。",
            "edge_note": "S/R Reversal 顺势空单（2 -> 6 手，精准拿满 2x 开盘区间等距目标位）",
            "danger_note": "单笔亏损击穿 $300 上限 + 峰值利润回撤超 50% + 连亏 3 笔 + 单日 6 笔超 5 笔上限",
            "market_phases": [
                {"title": "早盘双顶假突破转强空通道", "start_time": "09:30", "end_time": "10:45", "first_bar": 1, "last_bar": 15, "bias": "Always In Short", "measured_move_target": "6996.00", "narrative": "开盘冲高测试昨日高点失败，大阴线跌破 20-EMA 开启顺畅空头波段。"},
                {"title": "午盘双底转宽幅拉锯震荡 (Trading Range)", "start_time": "10:45", "end_time": "13:30", "first_bar": 16, "last_bar": 48, "bias": "Neutral / Whipsaw", "narrative": "抵达等距目标后空头获利了结，K 线重叠度极高、上下扫损。"},
            ],
        },
        "reference": {
            "my_chart_attachment_id": att_mes25, "ref_chart_attachment_id": None,
            "ref_source_title": "", "ref_source_url": "", "ref_english_text": "", "ref_chinese_translation": "",
        },
        "execution": {
            "notes": [
                {"category": "仓位管理与加仓 (Scaling In)", "comment": "核心漏水点：午盘在震荡区间出现 1 笔严重浮亏补仓（Added to Loser）。"},
                {"category": "止损后的反手节奏", "comment": "16:28 被扫损后未等信号棒收盘即秒反手，遭遇典型二次扫盘。"},
            ]
        },
        "conclusion": {
            "what_worked": ["早盘顺应 Always In Short 拿住完整 37 分钟 Swing 波段", "连损 3 笔触及停手线后立刻关软停手"],
            "what_didnt": ["大赚超 $1,000 后未切换防守模式，在 Trading Range 盲目打 Scalp", "连亏 2 笔后未严格减半仓位"],
            "lessons": [
                {"title": "单笔大赚 ≥ +2.5R 后转入利润锁定期", "action": "早盘一笔拿到当日目标后，严禁打无 Setup 的 Scalp。"},
            ],
            "linked_pattern_i_ds": [pattern_ids[2], pattern_ids[3]],
        },
        "scratchpad": {"markdown": "### 11-24 违纪日复盘\n- 点开上方『统计总览』看**剔除 F 级 & Scalp 对比虚线**，能一眼看清违纪交易对净值曲线的拖累！"},
    })

    # Curated Day 2026-11-25: A-grade + Bilingual Reference Review
    cli.request("POST", "/intraday/trades", {
        "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "MESZ6", "trade_style": "SWING",
        "initial_stop_price": "7070.00", "target_price": "7010.00", "mae_price": "7056.50", "mfe_price": "7007.00",
        "market_cycle": "Tight Channel", "always_in": "Always In Short",
        "setup_tags": ["Failed Breakout", "20-EMA Gap Bar"], "mistake_tags": [],
        "plan_adherence": "ON_PLAN", "grade": "A", "screenshot_attachment_id": att_mes25,
        "notes_md": "早盘跳空低开反弹受阻于 20-EMA，Bar 9 大阴线确认 Failed Bull Breakout 入场，Bar 11 加速下杀止盈，全天 1 笔收工零回吐！",
        "execution_legs": [
            {"executed_at": "2026-11-25T15:11:05Z", "action": "SELL", "qty": "2", "price": "7048.00", "fee": "1.70", "leg_note": "首仓信号棒破位"},
            {"executed_at": "2026-11-25T15:14:20Z", "action": "SELL", "qty": "6", "price": "7045.00", "fee": "5.10", "leg_note": "突破确认加仓"},
            {"executed_at": "2026-11-25T15:21:12Z", "action": "BUY", "qty": "8", "price": "7015.50", "fee": "6.80", "leg_note": "2x MM 目标位全平"},
        ],
    })
    cli.request("PUT", f"/journal/workbooks/{wb_main}/days/2026-11-25", {
        "overview": {
            "daily_grade": "A",
            "grade_comment": "仅 1 笔按计划顺势空单斩获 +$1,204.40 零回吐获 A 级；在底部 Wedge Bottom 震荡前果断收手。",
            "executive_summary": "严格兑现前一日复盘教训：早盘精准捕捉 20-EMA 下方 Failed Bull Breakout 主跌段，一战定乾坤后立刻离场。",
            "edge_note": "Failed Bull Breakout 顺势空单（与官方盘后图红箭头点位完全吻合）",
            "danger_note": "宽止损日加仓至 8 手接近 10 手上限（80% 琥珀预警），下次总敞口控制在 6 手内",
            "market_phases": [
                {"title": "跳空低开与开盘区间假突破", "start_time": "09:30", "end_time": "10:10", "first_bar": 1, "last_bar": 8, "bias": "Bearish Below EMA", "narrative": "开盘测试 20-EMA 出现长上影线，多头突破跟进乏力。"},
                {"title": "顺势空头主跌收割（唯一实盘单）", "start_time": "10:10", "end_time": "10:30", "first_bar": 9, "last_bar": 12, "bias": "Always In Short", "measured_move_target": "7015.00", "narrative": "连续大阴线击穿开盘区间底，直达 2x Opening Range 等距目标。"},
                {"title": "底部楔形止跌与午后反转通道", "start_time": "10:30", "end_time": "16:00", "first_bar": 13, "last_bar": 81, "bias": "Wedge Bottom -> Bull Channel", "narrative": "7000 整数关口构筑三推楔形底后走出 8 根微通道上涨，空仓观望。"},
            ],
        },
        "reference": {
            "my_chart_attachment_id": att_mes25,
            "ref_chart_attachment_id": att_btc30,
            "ref_source_title": "E-mini 5 Min: Trading Range Open to Spike & Channel Bull Trend",
            "ref_source_url": "https://www.brookstradingcourse.com/",
            "ref_english_text": "The E-mini gapped down and formed an Opening Range below the 20-bar EMA. Bulls attempted a breakout on Bar 7, but it failed immediately, creating a high-probability Failed Bull Breakout short setup targeting a 2x Measured Move of the opening range near the 7,000 big round number.",
            "ref_chinese_translation": "E-mini 早盘跳空低开并在 20 周期均线下方形成开盘震荡区间（Opening Range）。多头在 Bar 7 尝试向上突破但迅速失败，构成了高胜率的「多头突破失败（Failed Bull Breakout）」顺势做空机会，目标直指 7,000 大整数关口附近的开盘区间 2 倍等距目标位（2x Measured Move）。",
        },
        "execution": {
            "notes": [
                {"category": "结构识别与入场时机", "comment": "入场 Bar 与目标测算同官方复盘完全一致。"},
                {"category": "出场与利润保护", "comment": "抵达 2x MM 整数关口果断挂限价单止盈，峰值利润 0% 回吐。"},
            ]
        },
        "conclusion": {
            "what_worked": ["严格执行昨日『一笔大胜即收工』铁律", "利用开盘区间高度外推目标位"],
            "what_didnt": ["加仓后总手数达 8 手触发 80% 仓位预警"],
            "lessons": [
                {"title": "高波动宽止损日强制手数上限公式", "action": "手数上限 = floor($300 / (止损点数 × $5))"},
            ],
            "linked_pattern_i_ds": [pattern_ids[1], pattern_ids[2], pattern_ids[3]],
        },
        "scratchpad": {"markdown": f"### 11-25 盘后随手记\n![当日空头波段复盘](/api/v1/attachments/{att_mes25})\n- 当对大背景判断足够清晰时，10 分钟就能把全天利润做够！"},
    })

    # Curated Day 2026-11-26 & 2026-11-30 (Today ET!)
    cli.request("POST", "/intraday/trades", {
        "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "NQZ6", "trade_style": "SWING",
        "initial_stop_price": "20940.00", "target_price": "21035.00", "mae_price": "20952.00", "mfe_price": "21040.00",
        "market_cycle": "Tight Channel", "always_in": "Always In Long",
        "setup_tags": ["Second Entry (H2/L2)", "Breakout Pullback"], "mistake_tags": [],
        "plan_adherence": "ON_PLAN", "grade": "A",
        "notes_md": "纳指强突破开盘区间后首次回踩 20-EMA 形成标准 H2 二次入场，稳健拿满目标。",
        "execution_legs": [
            {"executed_at": "2026-11-26T15:18:00Z", "action": "BUY", "qty": "1", "price": "20962.00", "fee": "2.50"},
            {"executed_at": "2026-11-26T15:52:30Z", "action": "SELL", "qty": "1", "price": "21010.00", "fee": "2.50"},
        ],
    })

    cli.request("POST", "/intraday/trades", {
        "mode": "EXECUTIONS", "workbook_id": wb_main, "symbol": "MESZ6", "trade_style": "SWING",
        "initial_stop_price": "7102.00", "target_price": "7162.00", "mae_price": "7108.50", "mfe_price": "7165.00",
        "market_cycle": "Tight Channel", "always_in": "Always In Long",
        "setup_tags": ["Opening Reversal", "Second Entry (H2/L2)"], "mistake_tags": [],
        "plan_adherence": "ON_PLAN", "grade": "A", "screenshot_attachment_id": att_mes30,
        "notes_md": "月末收官战：开盘回踩昨日收盘价形成双底 Opening Reversal，首仓 2 手锁定 $100 初始风险（1R），突破开盘高点顺势加 4 手，于 2x MM 目标位全平斩获 +$1,419.80！",
        "execution_legs": [
            {"executed_at": "2026-11-30T14:50:10Z", "action": "BUY", "qty": "2", "price": "7112.00", "fee": "1.70", "leg_note": "首仓双底信号棒突破 (1R=$100)"},
            {"executed_at": "2026-11-30T15:15:25Z", "action": "BUY", "qty": "4", "price": "7124.00", "fee": "3.40", "leg_note": "突破开盘区间顶带跟随阳线加仓"},
            {"executed_at": "2026-11-30T16:10:40Z", "action": "SELL", "qty": "6", "price": "7168.00", "fee": "5.10", "leg_note": "2x Measured Move 目标位止盈"},
        ],
    })
    cli.request("POST", "/intraday/trades", {
        "mode": "QUICK", "workbook_id": wb_gc, "symbol": "GCZ6", "trade_style": "SWING",
        "opened_at": "2026-11-30T14:15:00Z", "closed_at": "2026-11-30T15:05:00Z",
        "direction": "LONG", "total_qty": "1", "avg_entry_price": "2686.40", "avg_exit_price": "2702.80",
        "initial_stop_price": "2680.40", "target_price": "2704.00", "mae_price": "2684.10", "mfe_price": "2704.20",
        "market_cycle": "Breakout", "always_in": "Always In Long",
        "setup_tags": ["Opening Range Breakout"], "mistake_tags": [],
        "plan_adherence": "ON_PLAN", "grade": "A", "screenshot_attachment_id": att_gc,
        "notes_md": "伦敦美盘重叠时段黄金突破早盘窄幅整理平台，1 手标准 GC 稳拿 16.4 点（+$1,635.00）。",
    })

    cli.request("PUT", f"/journal/workbooks/{wb_main}/days/2026-11-30", {
        "overview": {
            "daily_grade": "A",
            "grade_comment": "11 月完美收官日：首仓严格锁定 $100 初始 1R，顺势破位加仓拿满 2x 开盘区间目标位（+14.20R），全天零违纪获 A 级！",
            "executive_summary": "早盘耐心等待前 8 根 K 线完成昨日收盘价支撑确认，利用双底开盘反转 + 开盘区间突破两段式建仓，用极小初始止损博取全天主升浪。",
            "edge_note": "Opening Reversal 首仓试探 + 突破 OR 高点右侧加仓（首仓 1R 仅 $100，实现盈亏比 +14.20R）",
            "danger_note": "暂无明确违规；午后高位横盘期严格空仓未回吐一分钱利润",
            "market_phases": [
                {"title": "开盘回踩昨日收盘价构筑双底 (Bar 1-8)", "start_time": "09:30", "end_time": "10:10", "first_bar": 1, "last_bar": 8, "bias": "Bullish Support Test", "measured_move_target": "7168.00", "narrative": "开盘小幅下探获强买盘承接，形成清晰开盘震荡区间。"},
                {"title": "强势突破开盘高点与窄通道推进 (Bar 9-32)", "start_time": "10:10", "end_time": "12:10", "first_bar": 9, "last_bar": 32, "bias": "Always In Long", "measured_move_target": "7168.00", "narrative": "连续实体阳线站稳 20-EMA 上方，顺利抵达 2x MM 目标位。"},
                {"title": "午后高位窄幅消化收敛 (Bar 33-78)", "start_time": "12:10", "end_time": "16:00", "first_bar": 33, "last_bar": 78, "bias": "Trading Range", "narrative": "目标达成后动能放缓转入高位横盘，按计划锁利收工。"},
            ],
        },
        "reference": {
            "my_chart_attachment_id": att_mes30,
            "ref_chart_attachment_id": att_btc30,
            "ref_source_title": "E-mini S&P 500: Opening Reversal & 2x Measured Move Rally",
            "ref_source_url": "https://www.brookstradingcourse.com/",
            "ref_english_text": "After testing Friday's close in the first 30 minutes, the E-mini formed a Higher Low Double Bottom Opening Reversal. Bar 9 triggered an Always In Long breakout above the 8-bar Opening Range. Traders who entered on the initial reversal and scaled in on the follow-through bar captured a clean 2x Measured Move up to 7,168.",
            "ref_chinese_translation": "早盘前 30 分钟回踩测试周五收盘价后，E-mini 构筑了更高的双底开盘反转（Higher Low Double Bottom Opening Reversal）。Bar 9 向上突破前 8 根开盘区间（Opening Range）确立 Always In Long 多头趋势。在初始反转信号建首仓、并在突破跟随阳线顺势加仓（scale in）的交易者，在午盘横盘整理前完整吃到了直达 7,168 的 2 倍开盘区间等距涨幅（2x Measured Move）。",
        },
        "execution": {
            "notes": [
                {"category": "初始风险锁定 (Initial 1R)", "comment": "首仓 2 手 MES 止损 10 点严格锁定 1R = $100，浮盈脱离成本后再加 4 手，真实风险始终受控。"},
                {"category": "目标位耐心持有", "comment": "中途回踩 20-EMA 未惊慌下车，稳稳拿到 7168 等距目标位。"},
            ]
        },
        "conclusion": {
            "what_worked": ["把开盘区间直接向外翻倍拉出 Swing 目标位，彻底克服『赚一点就跑』的毛病", "严格遵守不打午盘 Scalp 纪律"],
            "what_didnt": ["加仓腿挂单略慢半拍多付了 0.5 点滑点"],
            "lessons": [
                {"title": "延续『小首仓锁 1R + 突破确认加仓 + 等距目标止盈』三段式模板", "action": "12 月继续保持每日不超 3 笔主波段节奏，冲击月度盈利因子 > 3.5。"},
            ],
            "linked_pattern_i_ds": [pattern_ids[0], pattern_ids[1]],
        },
        "scratchpad": {"markdown": f"### 11 月度收官复盘随手记\n![今日实盘复盘图](/api/v1/attachments/{att_mes30})\n- 可直接点击右上角 **【导出 Markdown 包】** 或 **【导出 Notion 导入包】** 测试整表与单日图文打包效果！"},
    })

    # Seed 4 sandbox trades in SIM workbook
    for idx in range(4):
        cli.request("POST", "/intraday/trades", {
            "mode": "QUICK", "workbook_id": wb_sim, "symbol": "CL", "trade_style": "SWING",
            "opened_at": f"2026-11-{20 + idx:02d}T15:00:00Z", "closed_at": f"2026-11-{20 + idx:02d}T15:40:00Z",
            "direction": "LONG", "total_qty": "1", "avg_entry_price": "69.20", "avg_exit_price": "69.85" if idx != 2 else "68.80",
            "initial_stop_price": "68.80", "target_price": "70.20",
            "market_cycle": "Breakout", "always_in": "Always In Long",
            "setup_tags": ["CL Inventory Breakout Test"], "mistake_tags": [],
            "plan_adherence": "ON_PLAN", "grade": "B",
            "notes_md": "模拟盘测试原油 CL（乘数 1000）库存行情突破策略，不计入实盘主总览。",
        })

    # Seed Realistic US Stock Portfolio (acc_us_main) across 2026-06 -> 2026-11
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
    lastr = cli.request("GET", "/analytics/last-r?limit=100")
    sov = cli.request("GET", "/stocks/overview")
    print(json.dumps({
        "intraday_trades": ov["kp_is"]["trade_count"],
        "valid_r_trades": ov["kp_is"]["valid_r_count"],
        "missing_r_trades": ov["kp_is"]["missing_r_count"],
        "net_r": ov["kp_is"]["net_pnl"],
        "net_usd": ov_usd["kp_is"]["net_pnl"],
        "win_rate_pct": ov["kp_is"]["win_rate"],
        "profit_factor": ov["kp_is"]["profit_factor"],
        "last_100_r_bars": len(lastr),
        "stock_net_worth": sov["net_worth"],
        "stock_cash": sov["cash"],
        "stock_total_pnl": sov["total_pnl"],
        "concentration_warnings": len(sov["warnings"]),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
