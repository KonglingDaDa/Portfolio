#!/usr/bin/env python3
"""Opt-in real-provider diagnosis check using a private SQLite backup.

Usage: python3 scripts/verify-ai-diagnosis.py --binary /tmp/portfolio \
  --state-dir ./state --day YYYY-MM-DD
Only status/field-count metadata is printed. No generated prose or money is logged.
"""
import argparse
import concurrent.futures
import http.client
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import time
from pathlib import Path


def request(port, path, payload=None, timeout=320):
    data = None if payload is None else json.dumps(payload).encode()
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        connection.request("GET" if data is None else "POST", path, body=data,
                           headers={"Content-Type": "application/json"})
        response = connection.getresponse()
        if response.status >= 400:
            return response.status, {}
        return response.status, json.load(response)
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True, type=Path)
    parser.add_argument("--state-dir", required=True, type=Path)
    parser.add_argument("--day", required=True)
    parser.add_argument("--workbook", default="wb_default_live")
    args = parser.parse_args()
    sections = ("OVERVIEW_CONCLUSION", "EXECUTION_DISCIPLINE", "KEY_TRADES")
    with tempfile.TemporaryDirectory(prefix="portfolio-ai-verification-") as directory:
        root = Path(directory)
        source = sqlite3.connect(args.state_dir.resolve().joinpath("ledger.db").as_uri() + "?mode=ro", uri=True)
        target = sqlite3.connect(root / "ledger.db")
        try:
            source.backup(target)
        finally:
            source.close()
            target.close()
        os.chmod(root / "ledger.db", 0o600)
        key = args.state_dir / ".ai-key"
        if key.exists():
            shutil.copyfile(key, root / ".ai-key")
            os.chmod(root / ".ai-key", 0o600)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        base = port
        # The private file holds only application metadata; never HTTP bodies.
        with tempfile.TemporaryFile(mode="w+", encoding="utf-8") as log:
            os.fchmod(log.fileno(), 0o600)
            process = subprocess.Popen([str(args.binary.resolve()), "--addr", f"127.0.0.1:{port}", "--state-dir", directory], stdout=log, stderr=log)
            try:
                for _ in range(100):
                    if process.poll() is not None:
                        raise RuntimeError("Sandbox service exited before becoming ready")
                    try:
                        if request(base, "/api/v1/health", timeout=1)[0] == 200:
                            break
                    except (OSError, http.client.HTTPException):
                        pass
                    time.sleep(0.1)
                else:
                    raise RuntimeError("Sandbox health timeout")
                job = f"job_verify_{time.time_ns()}"

                def chapter(section):
                    started = time.monotonic()
                    status, body = request(base, "/api/v1/ai/diagnose-day", {
                        "workbook_id": args.workbook, "trading_day": args.day,
                        "section": section, "job_id": job,
                    })
                    result = {"section": section, "http_status": status, "saved": bool(body.get("run_id")),
                              "elapsed_seconds": round(time.monotonic() - started, 2)}
                    if status == 200:
                        if section == "OVERVIEW_CONCLUSION":
                            result["valid"] = all(body.get(k) for k in ("executive_summary", "edge_note", "danger_note")) and isinstance(body.get("lessons"), list)
                        else:
                            field = "execution_notes" if section == "EXECUTION_DISCIPLINE" else "trade_drafts"
                            result["valid"] = isinstance(body.get(field), list) and len(body[field]) > 0
                            result["item_count"] = len(body.get(field, []))
                    return result

                with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
                    results = list(pool.map(chapter, sections))
                _, jobs = request(base, "/api/v1/ai/diagnose-day/jobs")
                states = [item["state"] for entry in jobs if entry["job_id"] == job for item in entry["sections"]]
                log.flush()
                log.seek(0)
                # Counts expose corrections without disclosing rejected text or values.
                metadata = log.read()
                for result in results:
                    marker = "AI narrative correction started section=" + result["section"]
                    result["correction_attempted"] = marker in metadata
                print(json.dumps({"day": args.day, "chapters": results, "job_states": states,
                                  "number_rejections": metadata.count("AI narrative number rejected"),
                                  "corrections": metadata.count("AI narrative correction started"),
                                  "validation_metadata": [line.split("WARN ", 1)[-1] for line in metadata.splitlines()
                                                          if "AI narrative number rejected" in line or "AI diagnosis JSON type rejected" in line]}, ensure_ascii=False))
                return 0 if len(states) == 3 and all(s == "DONE" for s in states) and all(r["saved"] and r.get("valid") for r in results) else 1
            finally:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


if __name__ == "__main__":
    raise SystemExit(main())
