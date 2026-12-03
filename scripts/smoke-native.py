#!/usr/bin/env python3
"""Cross-platform native binary smoke test (Linux / Windows / macOS)."""
from __future__ import annotations

import http.client
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time


def parse_json(raw: str, context: str) -> dict:
    try:
        value = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"invalid JSON from {context}: {raw!r}") from exc
    if not isinstance(value, dict):
        raise RuntimeError(f"expected JSON object from {context}, got {type(value).__name__}")
    return value


def http_loopback_json(port: int, path: str, method: str = "GET", payload: dict | None = None) -> dict:
    body = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"Host": f"127.0.0.1:{port}"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        conn.request(method, path, body=body, headers=headers)
        resp = conn.getresponse()
        raw = resp.read().decode("utf-8")
        if resp.status not in (200, 201):
            raise RuntimeError(f"unexpected HTTP {resp.status} for {method} {path}: {raw}")
        return parse_json(raw, f"{method} {path}")
    finally:
        conn.close()


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: smoke-native.py <binary> [expected_version]", file=sys.stderr)
        return 2
    binary = os.path.abspath(sys.argv[1])
    if not os.path.isfile(binary):
        raise FileNotFoundError(f"binary not found: {binary}")
    expected_version = sys.argv[2] if len(sys.argv) > 2 else None

    ver = subprocess.check_output([binary, "--version"], text=True, timeout=15).strip()
    if expected_version and ver != expected_version:
        raise AssertionError(f"--version mismatch: got {ver!r}, want {expected_version!r}")

    chk_raw = subprocess.check_output([binary, "--self-check"], text=True, timeout=20).strip()
    chk = parse_json(chk_raw, "--self-check")
    if chk.get("ok") is not True:
        raise AssertionError(f"--self-check failed: {chk_raw}")
    if expected_version and chk.get("version") != expected_version:
        raise AssertionError(f"--self-check version mismatch: {chk}")

    state_dir = tempfile.mkdtemp(prefix="portfolio-native-smoke-")
    proc = subprocess.Popen(
        [binary, "--addr", "127.0.0.1:0", "--state-dir", state_dir],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        port: int | None = None
        deadline = time.monotonic() + 20.0
        if proc.stderr is None:
            raise RuntimeError("stderr pipe unavailable")
        while time.monotonic() < deadline:
            line = proc.stderr.readline()
            if not line and proc.poll() is not None:
                raise RuntimeError(f"portfolio exited early with code {proc.returncode}")
            match = re.search(r"url=http://127\.0\.0\.1:(\d+)", line)
            if match:
                port = int(match.group(1))
                break
        if port is None:
            raise TimeoutError("timed out waiting for Portfolio ready URL")

        health = http_loopback_json(port, "/api/v1/health")
        if health.get("status") != "ok":
            raise AssertionError(f"unhealthy response: {health}")
        if expected_version and health.get("version") != expected_version:
            raise AssertionError(f"health version mismatch: {health}")

        created = http_loopback_json(
            port,
            "/api/v1/intraday/trades",
            method="POST",
            payload={
                "mode": "QUICK",
                "workbook_id": "wb_default_live",
                "symbol": "MES",
                "direction": "LONG",
                "opened_at": "2026-06-01T14:30:00Z",
                "trading_day": "2026-06-01",
                "total_qty": "1",
                "avg_entry_price": "5000",
                "avg_exit_price": "5010",
                "initial_stop_price": "4995",
            },
        )
        if created["trades"][0]["net_pnl"] != "48.3":
            raise AssertionError(f"unexpected net_pnl: {created}")

        overview = http_loopback_json(port, "/api/v1/analytics/overview?unit=$")
        if overview["kp_is"]["trade_count"] != 1 or overview["kp_is"]["net_pnl"] != "48.3":
            raise AssertionError(f"unexpected overview: {overview}")
        print(f"Native smoke PASS: {binary} ({ver}) on {sys.platform}")
        return 0
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
        if proc.stderr is not None:
            proc.stderr.close()
        for _ in range(10):
            try:
                shutil.rmtree(state_dir)
                break
            except OSError:
                time.sleep(0.2)


if __name__ == "__main__":
    raise SystemExit(main())
