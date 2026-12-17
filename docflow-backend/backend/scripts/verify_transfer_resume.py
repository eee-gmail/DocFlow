"""Exercise upload and download recovery through the local Nginx entry point."""

import argparse
import hashlib
import http.client
import http.cookiejar
import json
import secrets
import socket
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
CHUNK_SIZE = 8 * 1024 * 1024
SAMPLE_SIZE = CHUNK_SIZE + 17
DOWNLOAD_OFFSET = 4 * 1024 * 1024 + 37


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def file_sha256(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


class Session:
    def __init__(self, origin):
        self.origin = origin
        self.cookies = http.cookiejar.CookieJar()
        self.client = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(self.cookies)
        )
        self.csrf = None

    def request(self, method, path, *, payload=None, data=None, headers=None):
        request_headers = {"Origin": self.origin, **(headers or {})}
        if self.csrf and method in {"POST", "PUT", "DELETE"}:
            request_headers["X-CSRF-Token"] = self.csrf
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            request_headers["Content-Type"] = "application/json"
        request = urllib.request.Request(
            f"{self.origin}/api/v1{path}", method=method, data=data, headers=request_headers
        )
        try:
            return self.client.open(request, timeout=30)
        except urllib.error.HTTPError as response:
            return response

    def expect(self, method, path, status, **kwargs):
        with self.request(method, path, **kwargs) as response:
            raw = response.read()
            require(response.status == status, f"{method} {path}: expected {status}, got {response.status} {raw[:500]!r}")
            require(response.headers.get("X-Request-Id"), f"{method} {path}: missing request ID")
            return json.loads(raw) if raw else None, response.headers

    def login(self, username, password):
        body, headers = self.expect("POST", "/auth/login", 200, payload={
            "username": username, "password": password,
        })
        self.csrf = headers.get("X-CSRF-Token")
        require(self.csrf and body["username"] == username, f"{username}: session not established")
        return body

    def logout(self):
        self.expect("POST", "/auth/logout", 204)
        self.csrf = None

    def upload_part(self, upload_id, index, content, status=204):
        return self.expect("PUT", f"/uploads/{upload_id}/chunks/{index}", status, data=content, headers={
            "Content-Type": "application/octet-stream",
            "X-Chunk-SHA256": hashlib.sha256(content).hexdigest(),
        })[0]

    def disconnect_during_part(self, upload_id, index, content):
        path = f"/api/v1/uploads/{upload_id}/chunks/{index}"
        url = urllib.parse.urlsplit(self.origin)
        cookie_request = urllib.request.Request(self.origin + path)
        self.cookies.add_cookie_header(cookie_request)
        cookie = cookie_request.get_header("Cookie")
        require(cookie, "Missing session cookie for interrupted transfer")
        connection = http.client.HTTPConnection(url.hostname, url.port, timeout=10)
        try:
            connection.putrequest("PUT", path)
            connection.putheader("Origin", self.origin)
            connection.putheader("Cookie", cookie)
            connection.putheader("X-CSRF-Token", self.csrf)
            connection.putheader("X-Chunk-SHA256", hashlib.sha256(content).hexdigest())
            connection.putheader("Content-Type", "application/octet-stream")
            connection.putheader("Content-Length", str(len(content)))
            connection.endheaders()
            connection.send(content[:len(content) // 2])
            connection.sock.shutdown(socket.SHUT_WR)
        finally:
            connection.close()


def demo_passwords():
    config_path = ROOT / ".env.local"
    values = {}
    for line in config_path.read_text(encoding="utf-8-sig").splitlines():
        key, separator, value = line.partition("=")
        if separator:
            values[key.strip()] = value.strip()
    return values["DOCFLOW_DEMO_PASSWORD_A"], values["DOCFLOW_DEMO_PASSWORD_INTERNAL"]


def start_upload(session, body, key):
    task, _ = session.expect("POST", "/uploads/init", 200, payload=body, headers={"Idempotency-Key": key})
    require(task["chunkSize"] == CHUNK_SIZE and task["totalChunks"] == 2, f"Unexpected task geometry: {task}")
    return task


def prepare(origin, work_dir, password):
    session = Session(origin)
    health, _ = session.expect("GET", "/health", 200)
    require(health["status"] == "UP" and health["components"]["db"]["status"] == "UP", "Health check failed")
    user = session.login("demo-reviewer-a", password)
    require(user["role"] == "EXTERNAL", "Upload must use an external account")
    project, _ = session.expect("GET", "/projects/project-demo-a1", 200)
    require(project["canUpload"], "The demo project DEMO-A1 needs an open upload window")

    sample_name = f"resume-verification-{uuid.uuid4().hex[:12]}.bin"
    sample_path = work_dir / sample_name
    with sample_path.open("xb") as sample:
        sample.write(secrets.token_bytes(CHUNK_SIZE))
        sample.write(bytes(range(17)))
    body = {
        "projectId": project["id"], "name": sample_name, "size": SAMPLE_SIZE,
        "chunkSize": CHUNK_SIZE, "sha256": file_sha256(sample_path),
    }
    task = start_upload(session, body, str(uuid.uuid4()))
    require(task["status"] == "UPLOADING" and task["uploadedChunks"] == [], "Expected a new upload")
    with sample_path.open("rb") as sample:
        session.upload_part(task["uploadId"], 0, sample.read(CHUNK_SIZE))
        session.disconnect_during_part(task["uploadId"], 1, sample.read())
    confirmed, _ = session.expect("GET", f"/uploads/{task['uploadId']}", 200)
    require(confirmed["uploadedChunks"] == [0], "Interrupted tail must not be acknowledged")
    session.logout()
    state = {"origin": origin, "uploadId": task["uploadId"], "init": body}
    with (work_dir / "checkpoint.json").open("x", encoding="utf-8") as checkpoint:
        json.dump(state, checkpoint, indent=2)
    print(f"PASS prepare uploadId={task['uploadId']} bytes={SAMPLE_SIZE} confirmed=[0] interrupted=1", flush=True)


def download_with_resume(origin, work_dir, file, password, expected_sha256):
    session = Session(origin)
    user = session.login("demo-reviewer-internal", password)
    require(user["role"] == "INTERNAL", "Download must use an internal account")
    download, _ = session.expect("POST", "/downloads", 201, payload={
        "files": [{"fileId": file["id"], "version": file["version"]}],
    }, headers={"Idempotency-Key": str(uuid.uuid4())})
    require(download["status"] == "READY", "Download session is not ready")
    file_path = f"/files/{file['id']}/content"
    _, metadata = session.expect("HEAD", file_path, 200)
    etag = metadata.get("ETag")
    require(etag and not etag.startswith("W/"), "Expected a strong ETag")
    require(int(metadata["Content-Length"]) == SAMPLE_SIZE, "HEAD length mismatch")
    require(metadata["X-File-SHA256"] == expected_sha256, "HEAD SHA-256 mismatch")
    url = file_path + "?" + urllib.parse.urlencode({"downloadId": download["id"]})
    downloaded = work_dir / ("downloaded-" + file["name"])
    with downloaded.open("xb") as target:
        with session.request("GET", url) as response:
            require(response.status == 200, f"Expected full download, got HTTP {response.status}")
            prefix = response.read(DOWNLOAD_OFFSET)
            require(len(prefix) == DOWNLOAD_OFFSET, "Download disconnected before the intended offset")
            target.write(prefix)
        offset = target.tell()
        target.flush()
        with session.request("GET", url, headers={"Range": f"bytes={offset}-", "If-Range": etag}) as response:
            require(response.status == 206, f"Expected partial download, got HTTP {response.status}")
            require(response.headers["ETag"] == etag, "Content version changed during resume")
            content_range = f"bytes {offset}-{SAMPLE_SIZE - 1}/{SAMPLE_SIZE}"
            require(response.headers["Content-Range"] == content_range, "Range start or length mismatch")
            while data := response.read(64 * 1024):
                target.write(data)
    require(downloaded.stat().st_size == SAMPLE_SIZE, "Downloaded size mismatch")
    sha256 = file_sha256(downloaded)
    require(sha256 == expected_sha256, "Downloaded SHA-256 mismatch")
    session.logout()
    print(f"PASS download status=200,206 offset={offset} bytes={SAMPLE_SIZE} sha256={sha256}", flush=True)
    return {"downloadId": download["id"], "offset": offset, "sha256": sha256, "downloadedFile": downloaded.name}


def resume(origin, work_dir, external_password, internal_password):
    state = json.loads((work_dir / "checkpoint.json").read_text(encoding="utf-8"))
    require(state["origin"] == origin, "Resume must use the origin that created the checkpoint")
    body = state["init"]
    sample = work_dir / body["name"]
    require(file_sha256(sample) == body["sha256"], "Selected file differs from the checkpoint")

    session = Session(origin)
    session.login("demo-reviewer-a", external_password)
    task_path = f"/uploads/{state['uploadId']}"
    task, _ = session.expect("GET", task_path, 200)
    require(task["status"] == "UPLOADING" and task["uploadedChunks"] == [0], "Confirmed chunks were not retained")
    recovered = start_upload(session, body, str(uuid.uuid4()))
    require(recovered["uploadId"] == state["uploadId"] and recovered["uploadedChunks"] == [0], "Re-init did not recover the upload")
    incomplete, _ = session.expect("POST", task_path + "/complete", 409)
    require(incomplete["code"] == "STATE_CONFLICT", "Incomplete upload should not merge")
    with sample.open("rb") as source:
        source.seek(CHUNK_SIZE)
        tail = source.read()
    require(len(tail) == 17, "Unexpected tail length")
    session.upload_part(state["uploadId"], 1, tail)
    confirmed, _ = session.expect("GET", task_path, 200)
    require(confirmed["uploadedChunks"] == [0, 1], "Tail was not confirmed")
    merged, _ = session.expect("POST", task_path + "/complete", 202)
    for _ in range(80):
        if merged["status"] != "MERGING":
            break
        time.sleep(0.15)
        merged, _ = session.expect("GET", task_path, 200)
    require(merged["status"] == "COMPLETED", f"Merge did not complete: {merged}")
    file = merged["file"]
    require(file["state"] == "SAVED" and file["size"] == SAMPLE_SIZE and file["sha256"] == body["sha256"],
            "Merged file metadata mismatch")
    repeated, _ = session.expect("POST", task_path + "/complete", 200)
    require(repeated["file"]["id"] == file["id"], "Repeated completion created a new file")
    files, _ = session.expect("GET", f"/projects/{body['projectId']}/files", 200)
    require(sum(item["name"] == file["name"] for item in files) == 1, "Expected a single published record")
    session.logout()
    print(f"PASS resume uploadId={state['uploadId']} resent=[1] tail=17 fileId={file['id']} state=SAVED", flush=True)
    result = download_with_resume(origin, work_dir, file, internal_password, body["sha256"])
    (work_dir / "result.json").write_text(json.dumps({
        "uploadId": state["uploadId"], "fileId": file["id"], "size": SAMPLE_SIZE,
        "uploadedAfterRecovery": [1], **result,
    }, indent=2), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default="http://127.0.0.1:8088")
    parser.add_argument("--phase", choices=["all", "prepare", "resume"], default="all")
    parser.add_argument("--work-dir", type=Path, help="Where to keep the sample and checkpoint")
    args = parser.parse_args()
    url = urllib.parse.urlsplit(args.origin)
    if (url.scheme != "http" or url.hostname not in {"localhost", "127.0.0.1"}
            or url.username or url.password or url.path or url.query or url.fragment):
        parser.error("--origin must be a local HTTP origin, such as http://127.0.0.1:8088")
    if args.phase == "resume" and args.work_dir is None:
        parser.error("--phase resume requires the original --work-dir")
    target = ROOT / "backend" / "target"
    target.mkdir(parents=True, exist_ok=True)
    work_dir = args.work_dir or Path(tempfile.mkdtemp(prefix="transfer-resume-", dir=target))
    if args.phase != "resume":
        work_dir.mkdir(parents=True, exist_ok=True)
        require(not (work_dir / "checkpoint.json").exists(), "The checkpoint directory was already used")
    external_password, internal_password = demo_passwords()
    print(f"Work directory: {work_dir.resolve()}", flush=True)
    if args.phase in {"all", "prepare"}:
        prepare(args.origin, work_dir, external_password)
    if args.phase in {"all", "resume"}:
        resume(args.origin, work_dir, external_password, internal_password)


if __name__ == "__main__":
    main()
