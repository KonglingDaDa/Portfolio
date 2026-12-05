#!/usr/bin/env python3
"""Verify that release binaries are stripped and obfuscated (zero internal symbol or literal leaks)."""
from __future__ import annotations

import pathlib
import subprocess
import sys

FORBIDDEN_MARKERS: tuple[bytes, ...] = (
    b"portfolio/internal/",
    b"portfolio/cmd/",
    b"CREATE TABLE IF NOT EXISTS trade_close_outcomes",
    "阶段一：前置环境闸门".encode(),
)


def check_binary(path: pathlib.Path) -> None:
    if not path.is_file():
        raise SystemExit(f"Missing binary: {path}")
    data = path.read_bytes()
    for marker in FORBIDDEN_MARKERS:
        if marker in data:
            label = marker.decode("utf-8", errors="replace")
            raise SystemExit(f"Obfuscation check FAILED for {path}: leaked plaintext marker {label!r}")
    proc = subprocess.run(["go", "version", "-m", str(path)], capture_output=True, text=True, check=False)
    combined = (proc.stdout + proc.stderr).strip()
    if "	mod	" in combined or "	dep	" in combined:
        raise SystemExit(f"Obfuscation check FAILED for {path}: go buildinfo still present:\n{combined}")
    print(f"Obfuscation PASS: {path} ({len(data):,} bytes)")


def main(argv: list[str]) -> int:
    targets = [pathlib.Path(arg) for arg in argv[1:]]
    if not targets:
        raise SystemExit("Usage: verify-obfuscation.py <binary> [<binary> ...]")
    for target in targets:
        check_binary(target)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
