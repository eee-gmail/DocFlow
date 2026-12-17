"""Measure upload throughput and async merge for 5/8/10 MiB at concurrency 1/3/5."""
import argparse
import hashlib
import json
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from itertools import product
from pathlib import Path
from urllib.error import URLError
from uuid import uuid4

from verify_transfer_resume import Session, demo_passwords

MIB = 1024 * 1024


def run_case(session, size, part_mib, parallel):
    marker = uuid4().hex
    part_size = part_mib * MIB
    pattern = bytes(range(256)) * (part_size // 256)
    count = (size + part_size - 1) // part_size

    def chunk(index):
        length = min(part_size, size - index * part_size)
        if index == 0:
            return marker.encode()[:length] + pattern[len(marker):length]
        return pattern[:length]

    source = hashlib.sha256()
    for index in range(count):
        source.update(chunk(index))
    digest = source.hexdigest()
    start = time.monotonic()
    payload = {"projectId": "project-demo-a1", "name": f"matrix-{marker}.bin", "sha256": digest,
               "size": size, "chunkSize": part_size}
    task = session.expect("POST", "/uploads/init", 200, payload=payload,
                          headers={"Idempotency-Key": str(uuid4())})[0]
    assert task["totalChunks"] == count and task["status"] == "UPLOADING"
    path = f"/uploads/{task['uploadId']}"

    def send(index):
        data = chunk(index)
        headers = {"Content-Type": "application/octet-stream", "X-Chunk-SHA256": hashlib.sha256(data).hexdigest()}
        for attempt in range(4):
            try:
                with session.request("PUT", f"{path}/chunks/{index}", data=data, headers=headers) as response:
                    if response.status == 204:
                        return attempt, attempt * len(data)
                    if response.status not in {429, 500, 502, 503, 504}:
                        raise RuntimeError(f"Unexpected chunk status {response.status} at index {index}")
            except (URLError, ConnectionError, TimeoutError):
                if attempt == 3:
                    raise
            time.sleep(0.5 * 2 ** attempt)
        raise RuntimeError(f"Retry limit reached for chunk {index}")

    with ThreadPoolExecutor(max_workers=parallel) as pool:
        retries = list(pool.map(send, range(count)))
    uploaded = time.monotonic()
    session.expect("POST", path + "/complete", 202)
    deadline = uploaded + 180
    while time.monotonic() < deadline:
        task = session.expect("GET", path, 200)[0]
        if task["status"] != "MERGING":
            break
        time.sleep(0.25)
    assert task["status"] == "COMPLETED" and task["file"]["sha256"] == digest, task["status"]
    end = time.monotonic()
    return {"partMiB": part_mib, "parallel": parallel, "chunks": count, "uploadSeconds": round(uploaded - start, 3),
            "uploadMiBPerSecond": round(size / MIB / (uploaded - start), 3), "mergeSeconds": round(end - uploaded, 3),
            "retries": sum(n for n, _ in retries), "retriedBytes": sum(n for _, n in retries), "sha256": digest,
            "uploadId": task["uploadId"], "fileId": task["file"]["id"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", required=True)
    parser.add_argument("--size-mib", type=int, default=2048, choices=range(1, 5121), metavar="1..5120")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--part-mib", type=int, choices=[5, 8, 10], nargs="+", default=[5, 8, 10])
    parser.add_argument("--parallel", type=int, choices=[1, 3, 5], nargs="+", default=[1, 3, 5])
    options = parser.parse_args()
    if not options.origin.startswith(("http://127.0.0.1:", "http://localhost:")):
        parser.error("Use an isolated local demo instance")
    session = Session(options.origin)
    password, _ = demo_passwords()
    report = {"startedAt": datetime.now(timezone.utc).isoformat(), "origin": options.origin,
              "sizeBytes": options.size_mib * MIB, "results": [], "failures": []}
    for part, parallel in product(options.part_mib, options.parallel):
        try:
            session.login("demo-reviewer-a", password)
            row = run_case(session, report["sizeBytes"], part, parallel)
            report["results"].append(row)
            print(json.dumps(row), flush=True)
        except (RuntimeError, AssertionError, OSError) as failure:
            report["failures"].append({"partMiB": part, "parallel": parallel, "error": str(failure)})
            print(f"FAIL {part} MiB x {parallel}: {failure}", flush=True)
        finally:
            options.output.write_text(json.dumps(report, indent=2), encoding="utf8")
    if report["failures"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
