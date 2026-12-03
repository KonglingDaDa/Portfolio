#!/usr/bin/env python3
"""Cross-platform native binary smoke test (Linux / Windows / macOS)."""
from __future__ import annotations

import contextlib
import http.client
import json
import os
import queue
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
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


def stream_lines(pipe, out_queue: queue.Queue[str | None]) -> None:
    try:
        with contextlib.suppress(ValueError):
            for line in iter(pipe.readline, ""):
                out_queue.put(line)
    finally:
        out_queue.put(None)


def process_group_alive(pgid: int) -> bool:
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def stop_process_tree(proc: subprocess.Popen[str]) -> None:
    if os.name == "posix":
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGTERM)
        with contextlib.suppress(subprocess.TimeoutExpired):
            proc.wait(timeout=3)
        deadline = time.monotonic() + 0.3
        while process_group_alive(proc.pid) and time.monotonic() < deadline:
            time.sleep(0.02)
        if process_group_alive(proc.pid):
            with contextlib.suppress(ProcessLookupError):
                os.killpg(proc.pid, signal.SIGKILL)
            kill_deadline = time.monotonic() + 3.0
            while process_group_alive(proc.pid) and time.monotonic() < kill_deadline:
                time.sleep(0.02)
        proc.wait(timeout=5)
        return

    subprocess.run(
        ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    if proc.poll() is None:
        proc.kill()
    proc.wait(timeout=5)


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: smoke-native.py <binary> [expected_version]", file=sys.stderr)
        return 2
    binary = os.path.abspath(sys.argv[1])
    if not os.path.isfile(binary):
        raise FileNotFoundError(f"binary not found: {binary}")
    expected_version = sys.argv[2] if len(sys.argv) > 2 else None
    startup_timeout = float(os.environ.get("PORTFOLIO_SMOKE_TIMEOUT_SEC", "20"))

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
        start_new_session=(os.name == "posix"),
    )
    reader: threading.Thread | None = None
    try:
        if proc.stderr is None:
            raise RuntimeError("stderr pipe unavailable")
        line_queue: queue.Queue[str | None] = queue.Queue()
        reader = threading.Thread(target=stream_lines, args=(proc.stderr, line_queue), daemon=True)
        reader.start()

        port: int | None = None
        seen_stderr: list[str] = []
        deadline = time.monotonic() + startup_timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                tail = "".join(seen_stderr[-20:]).strip()
                raise TimeoutError(f"timed out after {startup_timeout}s waiting for Portfolio ready URL; stderr: {tail!r}")
            try:
                line = line_queue.get(timeout=min(0.25, remaining))
            except queue.Empty:
                if proc.poll() is not None:
                    tail = "".join(seen_stderr[-20:]).strip()
                    raise RuntimeError(f"portfolio exited early with code {proc.returncode}; stderr: {tail!r}") from None
                continue
            if line is None:
                rc = proc.wait(timeout=2)
                tail = "".join(seen_stderr[-20:]).strip()
                raise RuntimeError(f"portfolio closed stderr early (exit {rc}); stderr: {tail!r}")
            seen_stderr.append(line)
            match = re.search(r"url=http://127\.0\.0\.1:(\d+)", line)
            if match:
                port = int(match.group(1))
                break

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
        stop_process_tree(proc)
        if reader is not None:
            reader.join(timeout=1)
        if proc.stderr is not None and (reader is None or not reader.is_alive()):
            proc.stderr.close()
        for _ in range(10):
            try:
                shutil.rmtree(state_dir)
                break
            except OSError:
                time.sleep(0.2)


if __name__ == "__main__":
    raise SystemExit(main())
