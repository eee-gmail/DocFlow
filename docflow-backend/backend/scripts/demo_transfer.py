"""Run one transfer operation at a time against the local demo API."""

import argparse
import http.client
import shlex
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote, urlencode, urlsplit

from verify_backend_workflow import file_version, poll, request
from verify_transfer_resume import CHUNK_SIZE, ROOT, Session, demo_passwords, file_sha256, require


MIB = 1024 * 1024
DEFAULT_PROJECT = "project-demo-a1"


@dataclass
class Upload:
    owner: str
    path: Path
    task_path: str
    size: int
    sha256: str


@dataclass
class Download:
    owner: str
    id: str
    url: str
    target: Path
    partial: Path
    size: int
    sha256: str
    etag: str


class Progress:
    def __init__(self, label, total):
        self.label = label
        self.total = total
        self.last_percent = -100
        self.terminal = sys.stdout.isatty()

    def show(self, count, *, final=False):
        percent = (10_000 * count // self.total) / 100
        step = 1 if self.terminal else 10
        if not final and percent - self.last_percent < step:
            return
        self.last_percent = int(percent)
        bars = int(24 * count / self.total)
        bar = "#" * bars + "-" * (24 - bars)
        line = f"{self.label} [{bar}] {percent:6.2f}% {count:,}/{self.total:,} B"
        if self.terminal:
            print("\r" + line, end="\n" if final else "", flush=True)
        else:
            print(line, flush=True)


class Demo:
    def __init__(self, origin):
        self.session = Session(origin)
        self.user = None
        self.project = DEFAULT_PROJECT
        self.upload = None
        self.download = None
        self.last_file = None

    def login(self, args):
        require(self.user is None, "Run logout before switching accounts")
        external, internal = demo_passwords()
        username, password = {
            "external": ("demo-reviewer-a", external),
            "internal": ("demo-reviewer-internal", internal),
        }[args.role]
        self.user = self.session.login(username, password)
        print(f"HTTP 200  username={username}  role={self.user['role']}")

    def logout(self, _args=None):
        require(self.user is not None, "No active session")
        self.session.logout()
        print(f"HTTP 204  logged out {self.user['username']}")
        self.user = None

    def username(self, role=None):
        require(self.user is not None, "Run login external or login internal first")
        if role:
            require(self.user["role"] == role, f"This operation requires role={role}")
        return self.user["username"]

    def projects(self, _args):
        self.username()
        for item in request(self.session, "GET", "/projects", 200):
            print(f"{item['id']}  {item['code']}  {item['phase']}  canUpload={item['canUpload']}")

    def project_files(self):
        self.username()
        return request(self.session, "GET", f"/projects/{quote(self.project, safe='')}/files", 200)

    def files(self, args):
        if args.project:
            self.project = args.project
        print(f"project={self.project}")
        for item in self.project_files():
            marker = " (last upload)" if item["id"] == self.last_file else ""
            print(f"{item['id']}  {item['state']}  v{item['version']}  {item['size']:,} B  {item['name']}{marker}")

    def start_upload(self, args):
        owner = self.username("EXTERNAL")
        path = Path(args.file).resolve(strict=True)
        require(path.is_file(), "Choose a file")
        size = path.stat().st_size
        require(size > 0, "Choose a nonempty file")
        self.project = args.project or self.project
        sha256 = file_sha256(path)
        task = request(self.session, "POST", "/uploads/init", 200, {
            "projectId": self.project, "name": path.name, "size": size, "sha256": sha256, "chunkSize": CHUNK_SIZE,
        })
        self.upload = Upload(owner, path, f"/uploads/{task['uploadId']}", size, sha256)
        if task["status"] == "COMPLETED":
            print("Reused an existing file with the same content. Use a fresh sample to demonstrate pausing.")
            self.finish_upload(task)
            return
        self.send_upload(task, args.pause_after_chunks)

    def resume_upload(self, args):
        owner = self.username("EXTERNAL")
        require(self.upload and self.upload.owner == owner, "No upload to resume under this account")
        require(file_sha256(self.upload.path) == self.upload.sha256, "Source file changed, start a new upload")
        task = request(self.session, "GET", self.upload.task_path, 200)
        self.send_upload(task, args.pause_after_chunks)

    def send_upload(self, task, pause_after):
        if task["status"] == "MERGING":
            self.wait_for_merge(task)
            return
        if task["status"] == "COMPLETED":
            self.finish_upload(task)
            return
        require(task["status"] == "UPLOADING" and not task.get("errorCode"),
                f"Upload stopped: {task.get('errorCode') or task['status']}")
        upload = self.upload
        chunk_size = task["chunkSize"]
        confirmed = set(task["uploadedChunks"])
        print(f"uploadId={task['uploadId']}  server confirmed={sorted(confirmed)}")
        uploaded = sum(min(chunk_size, upload.size - index * chunk_size) for index in confirmed)
        pending = [index for index in range(task["totalChunks"]) if index not in confirmed]
        selected = pending[:pause_after]
        progress = Progress("Upload  ", upload.size)
        progress.show(uploaded)
        with upload.path.open("rb") as source:
            for index in selected:
                source.seek(index * chunk_size)
                data = source.read(min(chunk_size, upload.size - index * chunk_size))
                self.session.upload_part(task["uploadId"], index, data)
                uploaded += len(data)
                progress.show(uploaded, final=index == selected[-1])
        if not selected:
            progress.show(uploaded, final=True)
        elif len(selected) < len(pending):
            print(f"Paused after confirming chunks {selected}. Run upload-resume to continue.")
            return
        with self.session.request("POST", upload.task_path + "/complete") as response:
            require(response.status in {200, 202}, f"Merge request returned HTTP {response.status}")
            print(f"Merge request HTTP {response.status}")
        self.wait_for_merge(task)

    def wait_for_merge(self, task):
        print(f"Waiting for merge  uploadId={task['uploadId']}")
        result = poll(self.session, self.upload.task_path, lambda row: row["status"] != "MERGING")
        require(result["status"] == "COMPLETED", f"Merge stopped: {result.get('errorCode') or result['status']}")
        self.finish_upload(result)

    def finish_upload(self, task):
        file = task["file"]
        require(file["sha256"] == self.upload.sha256, "Server file SHA-256 differs from source")
        self.last_file = file["id"]
        self.upload = None
        print(f"Upload complete  uploadId={task['uploadId']}  fileId={file['id']}  state={file['state']}")
        print(f"SHA-256 {file['sha256']}")

    def start_download(self, args):
        owner = self.username("INTERNAL")
        file_id = self.last_file if args.file_id == "last" else args.file_id
        file = next((item for item in self.project_files() if item["id"] == file_id), None)
        require(file is not None, "Choose a file ID shown by files")
        download = request(self.session, "POST", "/downloads", 201, {"files": [file_version(file)]})
        require(download["status"] == "READY", f"Download status={download['status']}")
        query = urlencode({"mode": "download", "downloadId": download["id"]})
        url = f"/files/{quote(file['id'], safe='')}/content?{query}"
        _, headers = self.session.expect("HEAD", url, 200)
        etag = headers.get("ETag")
        require(etag and not etag.startswith("W/"), "Expected a strong ETag")
        require(headers.get("Content-Length") == str(file["size"]), "Download size differs from list entry")
        require(headers.get("X-File-SHA256") == file["sha256"], "File SHA-256 differs from list entry")
        base = ROOT / "backend" / "target"
        base.mkdir(parents=True, exist_ok=True)
        folder = Path(tempfile.mkdtemp(prefix="demo-download-", dir=base))
        target = folder / ("downloaded-" + Path(file["name"]).name)
        self.download = Download(owner, download["id"], url, target, folder / "download.part", file["size"], file["sha256"], etag)
        self.read_download(args.pause_after_mib)

    def resume_download(self, args):
        owner = self.username("INTERNAL")
        require(self.download and self.download.owner == owner, "No download to resume under this account")
        self.read_download(args.pause_after_mib)

    def read_download(self, pause_after):
        transfer = self.download
        offset = transfer.partial.stat().st_size if transfer.partial.exists() else 0
        require(offset <= transfer.size, "Partial file is longer than the source")
        if offset < transfer.size:
            self.read_segment(transfer, offset, pause_after)
        written = transfer.partial.stat().st_size
        if written < transfer.size:
            print(f"Paused at {written:,} bytes. Run download-resume to continue.")
            return
        require(file_sha256(transfer.partial) == transfer.sha256, "Downloaded SHA-256 differs from source")
        transfer.partial.rename(transfer.target)
        self.download = None
        print(f"Download saved: {transfer.target}\nSHA-256 {transfer.sha256} matches the source")

    def read_segment(self, transfer, offset, pause_after):
        headers = {"Range": f"bytes={offset}-", "If-Range": transfer.etag} if offset else {}
        end = min(offset + pause_after * MIB, transfer.size) if pause_after else transfer.size
        with self.session.request("GET", transfer.url, headers=headers) as response:
            expected = 206 if offset else 200
            require(response.status == expected, f"Expected HTTP {expected}, got {response.status}. Existing bytes were kept.")
            require(response.headers.get("ETag") == transfer.etag, "Download ETag changed")
            print(f"HTTP {response.status}  downloadId={transfer.id}  offset={offset:,}")
            if offset:
                content_range = response.headers.get("Content-Range")
                require(content_range == f"bytes {offset}-{transfer.size - 1}/{transfer.size}", "Unexpected Content-Range")
                print(f"Content-Range: {content_range}")
            progress = Progress("Download", transfer.size)
            progress.show(offset)
            with transfer.partial.open("ab") as target:
                while offset < end:
                    data = response.read(min(256 * 1024, end - offset))
                    require(data, "Download interrupted. Use download-resume to continue.")
                    target.write(data)
                    offset += len(data)
                    progress.show(offset, final=offset == end)


def positive(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("number must be positive")
    return number


def commands(demo):
    parser = argparse.ArgumentParser(prog="demo>")
    subparsers = parser.add_subparsers(dest="command", required=True)
    login = subparsers.add_parser("login", help="log in as external or internal")
    login.add_argument("role", choices=("external", "internal"))
    login.set_defaults(action=demo.login)
    subparsers.add_parser("logout", help="log out of the current session").set_defaults(action=demo.logout)
    subparsers.add_parser("projects", help="list visible projects").set_defaults(action=demo.projects)
    files = subparsers.add_parser("files", help="list files in the selected project")
    files.add_argument("project", nargs="?")
    files.set_defaults(action=demo.files)
    upload = subparsers.add_parser("upload", help="upload a chosen local file")
    upload.add_argument("file")
    upload.add_argument("--project")
    upload.add_argument("--pause-after-chunks", type=positive)
    upload.set_defaults(action=demo.start_upload)
    resume_upload = subparsers.add_parser("upload-resume", help="send remaining unconfirmed chunks")
    resume_upload.add_argument("--pause-after-chunks", type=positive)
    resume_upload.set_defaults(action=demo.resume_upload)
    download = subparsers.add_parser("download", help="download a file by ID or use last for the last upload")
    download.add_argument("file_id")
    download.add_argument("--pause-after-mib", type=positive)
    download.set_defaults(action=demo.start_download)
    resume_download = subparsers.add_parser("download-resume", help="download from the bytes already saved")
    resume_download.add_argument("--pause-after-mib", type=positive)
    resume_download.set_defaults(action=demo.resume_download)
    return parser


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default="http://127.0.0.1:18092")
    args = parser.parse_args()
    url = urlsplit(args.origin)
    if url.scheme != "http" or url.hostname not in {"localhost", "127.0.0.1"} or url.username or url.path or url.query or url.fragment:
        parser.error("Use only the local HTTP demo origin, without /api/v1")
    demo = Demo(args.origin)
    command_parser = commands(demo)
    print("Local transfer demo. Enter help for commands or exit to quit.")
    while True:
        try:
            line = input("demo> ").lstrip("\ufeff").strip()
            if line == "exit":
                break
            if line == "help":
                command_parser.print_help()
                continue
            if not line:
                continue
            tokens = shlex.shlex(line, posix=True)
            tokens.whitespace_split = True
            tokens.commenters = ""
            tokens.escape = ""
            operation = command_parser.parse_args(list(tokens))
            operation.action(operation)
        except EOFError:
            break
        except KeyboardInterrupt:
            print("\nInterrupted. Use upload-resume or download-resume for a transfer in progress.")
        except SystemExit:
            continue
        except (RuntimeError, AssertionError, OSError, ValueError, http.client.HTTPException) as exc:
            print(f"\nError: {exc}")
    if demo.user:
        demo.logout()


if __name__ == "__main__":
    main()
