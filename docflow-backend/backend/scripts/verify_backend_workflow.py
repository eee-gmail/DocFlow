"""Exercise application workflows using throwaway demo data. Run against an isolated local instance."""
import argparse
import hashlib
import io
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit
from uuid import uuid4
from zipfile import ZipFile

from verify_transfer_resume import ROOT, Session, demo_passwords


def request(session, method, path, status, payload=None, key=None, headers=None):
    headers = dict(headers or {})
    if method in {"POST", "PATCH"}:
        headers["Idempotency-Key"] = key or str(uuid4())
    if method == "PATCH":
        headers["X-CSRF-Token"] = session.csrf
    return session.expect(method, path, status, payload=payload, headers=headers)[0]


def poll(session, path, predicate):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        result = request(session, "GET", path, 200)
        if predicate(result):
            return result
        time.sleep(0.2)
    raise AssertionError(f"Timed out waiting for {path}")


def file_version(file):
    return {"fileId": file["id"], "version": file["version"]}


def init(session, project, name, data, folder=None):
    payload = {"projectId": project, "name": name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
    if folder:
        payload["relativePath"] = f"{folder}/{name}"
    return request(session, "POST", "/uploads/init", 200, payload)


def save(session, project, name, data, folder=None):
    task = init(session, project, name, data, folder)
    assert task["chunkSize"] == 8 * 1024 * 1024
    assert task["status"] == "UPLOADING", task
    session.upload_part(task["uploadId"], 0, data)
    path = f"/uploads/{task['uploadId']}"
    request(session, "POST", path + "/complete", 202)
    return poll(session, path, lambda result: result["status"] == "COMPLETED")["file"]


def pdf(marker):
    output = bytearray(f"%PDF-1.4\n% {marker}\n".encode())
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>",
        b"<< /Length 0 >>\nstream\nendstream",
    ]
    offsets = [0]
    for number, content in enumerate(objects, 1):
        offsets.append(len(output))
        output.extend(f"{number} 0 obj\n".encode() + content + b"\nendobj\n")
    xref = len(output)
    output.extend(b"xref\n0 5\n0000000000 65535 f \n")
    for offset in offsets[1:]:
        output.extend(f"{offset:010d} 00000 n \n".encode())
    output.extend(f"trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return bytes(output)


def run(origin):
    first_password, reviewer_password = demo_passwords()
    config = dict(line.split("=", 1) for line in (ROOT / ".env.local").read_text(encoding="utf-8-sig").splitlines()
                  if "=" in line and not line.lstrip().startswith("#"))
    external = Session(origin)
    other = Session(origin)
    reviewer = Session(origin)
    exterior = external.login("demo-reviewer-a", first_password)
    outsider = other.login("demo-reviewer-b", config["DOCFLOW_DEMO_PASSWORD_B"].strip())
    reviewer.login("demo-reviewer-internal", reviewer_password)

    now = datetime.now(timezone.utc)
    marker = uuid4().hex[:12]
    create = {"code": f"VERIFY-{marker}", "name": "Workflow verification", "issuer": "Fixture",
              "organizationId": exterior["organizationId"], "acceptedAt": (now - timedelta(days=700)).isoformat()}
    key = str(uuid4())
    project = request(reviewer, "POST", "/projects", 201, create, key=key)
    assert project == request(reviewer, "POST", "/projects", 201, create, key=key)
    pid = project["id"]
    path = "/projects/" + pid
    request(other, "GET", path, 404)
    request(external, "POST", "/projects", 403, create)

    body = {"name": "Edited fixture", "issuer": "Issuer", "version": project["version"]}
    edited = request(reviewer, "PATCH", path, 200, body)
    assert edited["version"] == body["version"] + 1
    request(reviewer, "PATCH", path, 412, body)

    end = datetime.now(timezone.utc) + timedelta(seconds=10)
    granted = request(reviewer, "POST", path + "/upload-window", 201,
                      {"until": end.isoformat(), "reason": "Fixture opening"})
    assert granted["effectiveClosesAt"] != granted["closesAt"]
    data = pdf(marker)
    first = save(external, pid, "report.pdf", data, "source")
    reused = init(external, pid, "same-content.pdf", data, "source")
    assert reused["status"] == "COMPLETED" and reused["duplicate"] and reused["file"]["id"] == first["id"], reused
    # Duplicate uploads reuse the first file. Use different content for the second auto-submit candidate.
    extra = save(external, pid, "extra.pdf", pdf(marker + "-extra"), "source")
    outside = init(other, "project-demo-b1", "report.pdf", data)
    assert outside["status"] == "UPLOADING" and outsider["organizationId"] != exterior["organizationId"]
    pending = init(external, pid, "partial.bin", marker.encode())
    assert pending["status"] == "UPLOADING"
    download_path = f"/files/{first['id']}/content?mode=preview"
    for reader in (reviewer, external):
        request(reader, "HEAD", download_path, 200)
        with reader.request("GET", download_path, headers={"Range": "bytes=0-7"}) as response:
            assert response.status == 206 and response.headers.get_content_type() == "application/pdf"
            assert response.read() == data[:8]
            assert response.headers["Content-Disposition"].startswith("inline;")
    for method in ("HEAD", "GET"):
        request(other, method, download_path, 404)
        request(external, method, download_path.replace("mode=preview", "mode=download"), 403)
    request(external, "POST", "/downloads", 403, {"files": [file_version(first)]})

    files = poll(external, path + "/files", lambda rows: len(rows) == 2 and
                 all(row["state"] == "SUBMITTED" for row in rows))
    assert {row["id"] for row in files} == {first["id"], extra["id"]}
    request(external, "HEAD", download_path, 200)
    submitted_first = next(row for row in files if row["id"] == first["id"])
    assert request(external, "GET", f"/uploads/{pending['uploadId']}", 200)["errorCode"] == "UPLOAD_WINDOW_CLOSED"
    request(external, "GET", "/audit-logs", 403)
    logs_path = f"/audit-logs?projectId={pid}&action=AUTO_SUBMIT"
    page = request(reviewer, "GET", logs_path + "&pageSize=1", 200)
    assert page["total"] == 2 and len(page["items"]) == 1 and page["items"][0]["role"] == "SYSTEM", page
    assert request(reviewer, "GET", logs_path + "&page=2&pageSize=1", 200)["items"][0]["id"] != page["items"][0]["id"]
    assert request(reviewer, "POST", f"/files/{first['id']}/verify", 200)["sha256"] == hashlib.sha256(data).hexdigest()

    latest = request(reviewer, "GET", path, 200)
    registration = request(reviewer, "POST", path + "/phase", 200,
                           {"version": latest["version"], "registrationAt": datetime.now(timezone.utc).isoformat()})
    assert registration["phase"] == "REGISTRATION"
    request(external, "DELETE", f"/files/{first['id']}", 403, headers={"If-Match": '"2"'})
    second_data = b"Second file: " + marker.encode()
    second = save(external, pid, "report.pdf", second_data, "source")
    assert second["phase"] == "REGISTRATION"
    submit_key = str(uuid4())
    payload = {"files": [file_version(second)]}
    submitted = request(external, "POST", path + "/submit", 200, payload, key=submit_key)
    assert submitted == request(external, "POST", path + "/submit", 200, payload, key=submit_key)

    download = request(reviewer, "POST", "/downloads", 201,
                       {"files": [file_version(submitted_first), file_version(submitted[0])]})
    assert download["status"] == "BUILDING"
    download_url = f"/downloads/{download['id']}"
    poll(reviewer, download_url, lambda task: task["status"] == "READY")
    with reviewer.request("GET", download_url + "/archive") as response:
        assert response.status == 200
        with ZipFile(io.BytesIO(response.read())) as archive:
            names = archive.namelist()
            assert len(names) == 2 and len(set(names)) == 2
            assert {archive.read(name) for name in names} == {data, second_data}
    request(external, "GET", download_url + "/archive", 403)
    print(f"PASS project={pid} deduplication, preview, timed settlement, audit, integrity, registration and ZIP", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", required=True)
    options = parser.parse_args()
    url = urlsplit(options.origin)
    if url.scheme != "http" or url.hostname not in {"127.0.0.1", "localhost"} or url.username or url.path or url.query or url.fragment:
        parser.error("Use an isolated local demo instance")
    run(options.origin)
