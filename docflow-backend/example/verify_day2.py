"""Create day-2 examples, then verify business behavior in a local demo environment."""
import argparse
import hashlib
import io
import json
import struct
import zlib
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from uuid import uuid4
from zipfile import ZipFile
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

ROOT = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT.parent / "backend" / "scripts"))
from verify_backend_workflow import file_version, pdf, poll, request
from verify_transfer_resume import Session

try:
    LOCAL = ZoneInfo("Asia/Shanghai")
except ZoneInfoNotFoundError:
    LOCAL = timezone(timedelta(hours=8))


def sha(data):
    return hashlib.sha256(data).hexdigest()


def utcnow():
    return datetime.now(timezone.utc)


def json_file(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


def sessions(origin):
    config = dict(line.split("=", 1) for line in (ROOT.parent / ".env.local").read_text(encoding="utf-8-sig").splitlines()
                  if "=" in line and not line.lstrip().startswith("#"))
    clients = {}
    for role in ("a", "b", "internal"):
        client = Session(origin)
        user = client.login("demo-reviewer-" + role, config["DOCFLOW_DEMO_PASSWORD_" + role.upper()].strip())
        clients[role] = (client, user)
    return clients


def init(client, project_id, name, data, relative_path=None, replace=None, status=200):
    body = {"projectId": project_id, "name": name, "size": len(data), "sha256": sha(data)}
    if relative_path is not None:
        body["relativePath"] = relative_path
    if replace is not None:
        body["replace"] = file_version(replace)
    return request(client, "POST", "/uploads/init", status, body)


def save(client, project_id, name, data, relative_path=None, replace=None):
    task = init(client, project_id, name, data, relative_path, replace)
    assert task["status"] == "UPLOADING", task
    path = f"/uploads/{task['uploadId']}"
    client.upload_part(task["uploadId"], 0, data)
    request(client, "POST", path + "/complete", 202)
    file = poll(client, path, lambda row: row["status"] == "COMPLETED")["file"]
    assert file["sha256"] == sha(data) and file["state"] == "SAVED"
    return file


def add_project(reviewer, code, title, org, event, key=None):
    data = {"code": code, "name": title, "issuer": "演示发行人", "organizationId": org, "acceptedAt": event.isoformat()}
    project = request(reviewer, "POST", "/projects", 201, data, key=key)
    return project


def grant(reviewer, project_id, until, reason):
    return request(reviewer, "POST", f"/projects/{project_id}/upload-window", 201,
                   {"until": until.isoformat(), "reason": reason})


def files(client, pid):
    return request(client, "GET", f"/projects/{pid}/files", 200)


def submit(client, pid, *selected, key=None):
    return request(client, "POST", f"/projects/{pid}/submit", 200,
                   {"files": [file_version(row) for row in selected]}, key=key)


def delete(client, file, status=204):
    return request(client, "DELETE", f"/files/{file['id']}", status,
                   headers={"If-Match": f'"{file["version"]}"'})


def cutoff_20(event):
    date = event.astimezone(LOCAL).date()
    worked = 0
    while worked < 20:
        date += timedelta(days=1)
        worked += date.weekday() < 5
    return datetime.combine(date + timedelta(days=1), datetime.min.time(), tzinfo=LOCAL).astimezone(timezone.utc)


def png_sample(tag):
    width, height = 96, 48
    accent = bytes(64 + value % 128 for value in hashlib.sha256(tag.encode()).digest()[:3])
    rows = b"".join(
        b"\x00" + (accent if 8 <= y < 40 else b"\xff\xff\xff") * width
        for y in range(height)
    )

    def chunk(kind, payload):
        content = kind + payload
        return struct.pack(">I", len(payload)) + content + struct.pack(">I", zlib.crc32(content))

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def save_samples(folder, tag):
    png = png_sample(tag)
    items = {
        "目录上传/财务/2025/核查说明.txt": f"财务底稿 · {tag}\n复核记录一。\n".encode(),
        "目录上传/法务/2025/核查说明.txt": f"法务底稿 · {tag}\n复核记录二。\n".encode(),
        "目录上传/财务/2025/数据核对.csv": ("项目,金额,批次\n样本A,100," + tag + "\n").encode("utf-8-sig"),
        "目录上传/法务/资质/开户材料.txt": f"演示资质 · {tag}\n".encode(),
        "修改与复验/初稿.txt": f"初稿 · {tag}\n".encode(),
        "修改与复验/修订稿.txt": f"修订稿 · {tag}\n已复核。\n".encode(),
        "修改与复验/打回后删除.txt": f"打回删除 · {tag}\n".encode(),
        "修改与复验/临时草稿.txt": f"直接删除 · {tag}\n".encode(),
        "修改与复验/受理阶段确认件.txt": f"受理阶段锁定 · {tag}\n".encode(),
        "修改与复验/注册阶段新增件.txt": f"注册阶段新增 · {tag}\n".encode(),
        "预览/底稿预览.pdf": pdf(tag),
        "预览/印章示例.png": png,
    }
    for relative, data in items.items():
        file = folder / relative
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(data)
    return items


def run(origin, tag):
    run_dir = ROOT / "runs" / tag
    run_dir.mkdir(parents=True)
    sample_dir = run_dir / "样本"
    samples = save_samples(sample_dir, tag)
    sample_manifest = [{"path": name, "bytes": len(data), "sha256": sha(data)} for name, data in samples.items()]
    json_file(run_dir / "样本清单.json", sample_manifest)
    result = {"origin": origin, "run": tag, "checks": [], "startedAt": utcnow().isoformat(), "fixtures": {}}

    def record(code, label, **evidence):
        result["checks"].append({"code": code, "label": label, "status": "通过", "evidence": evidence})
        json_file(run_dir / "业务验收数据.json", result)
        print(f"PASS {code} {label}", flush=True)

    accounts = sessions(origin)
    a, user_a = accounts["a"]
    b, user_b = accounts["b"]
    reviewer, internal = accounts["internal"]
    assert internal["role"] == "INTERNAL"

    for client, owner, expected in [(a, user_a, {"DEMO-A1", "DEMO-A2"}), (b, user_b, {"DEMO-B1", "DEMO-B2"})]:
        rows = request(client, "GET", "/projects", 200)
        assert {row["code"] for row in rows if row["code"].startswith("DEMO-")} == expected
        assert all(row["organizationId"] == owner["organizationId"] for row in rows)
    record("P1–P2", "预置项目与机构列表隔离", baseline=["DEMO-A1", "DEMO-A2", "DEMO-B1", "DEMO-B2"])

    prefix = "DAY2-" + tag
    now = utcnow()
    accepted_at = now - timedelta(days=1)
    key = str(uuid4())
    acceptance = add_project(reviewer, prefix+"-ACC", "第2天·受理开放", user_a["organizationId"], accepted_at, key)
    assert acceptance == add_project(reviewer, prefix+"-ACC", "第2天·受理开放", user_a["organizationId"], accepted_at, key)
    pid = acceptance["id"]
    edit = {"name": acceptance["name"], "issuer": "演示发行人 A", "version": acceptance["version"]}
    edited = request(reviewer, "PATCH", f"/projects/{pid}", 200, edit)
    request(reviewer, "PATCH", f"/projects/{pid}", 412, edit)
    assert edited["issuer"] == "演示发行人 A"

    registration = add_project(reviewer, prefix+"-REG", "第2天·注册开放", user_a["organizationId"], now-timedelta(days=4))
    regid = registration["id"]
    old = save(a, regid, "受理阶段确认件.txt", samples["修改与复验/受理阶段确认件.txt"])
    old, = submit(a, regid, old)
    reg_at = utcnow()
    advanced = request(reviewer, "POST", f"/projects/{regid}/phase", 200,
                       {"version": registration["version"], "registrationAt": reg_at.isoformat()})
    assert advanced["phase"] == "REGISTRATION"
    assert datetime.fromisoformat(acceptance["closesAt"]) == cutoff_20(accepted_at)
    assert datetime.fromisoformat(advanced["closesAt"]) == cutoff_20(reg_at)
    assert delete(a, old, 403)["code"] == "UPLOAD_WINDOW_CLOSED"
    new = save(a, regid, "注册阶段新增件.txt", samples["修改与复验/注册阶段新增件.txt"])
    assert new["phase"] == "REGISTRATION" and old["phase"] == "ACCEPTANCE"
    assert any(row["id"] == old["id"] and row["state"] == "SUBMITTED" for row in files(a, regid))
    record("P5/T1/S5", "创建、编辑、版本冲突、20 工作日与阶段隔离",
           acceptanceCutoff=acceptance["closesAt"], registrationCutoff=advanced["closesAt"], oldFile=old["id"])

    near = add_project(reviewer,prefix+"-NEAR","第2天·临近截止",user_b["organizationId"],now-timedelta(days=90))
    late = add_project(reviewer,prefix+"-LATE","第2天·已超期",user_b["organizationId"],now-timedelta(days=90))
    nid, lid = near["id"], late["id"]
    near = grant(reviewer,nid,utcnow()+timedelta(hours=2),"第2天前端复测临近窗口")
    for code, project, owner, label in [
        ("acceptance",pid,a,"受理开放"),("registration",regid,a,"注册开放"),
        ("nearDeadline",nid,b,"临近截止"),("expired",lid,b,"已超期")
    ]:
        row = request(owner,"GET",f"/projects/{project}",200)
        assert row["canUpload"] == (code != "expired")
        result["fixtures"][code] = {"label":label,"id":row["id"],"code":row["code"],"organizationId":row["organizationId"],
                                    "phase":row["phase"],"canUpload":row["canUpload"],"cutoff":row["effectiveClosesAt"],
                                    "cutoffAsiaShanghai":datetime.fromisoformat(row["effectiveClosesAt"]).astimezone(LOCAL).isoformat()}
    json_file(run_dir/"四类项目.json",result["fixtures"])
    json_file(ROOT/"四类项目.json",{"origin":origin,"run":tag,"capturedAt":utcnow().isoformat(),"projects":result["fixtures"]})
    assert init(b,lid,"超期拒绝.txt",tag.encode(),status=403)["code"] == "UPLOAD_WINDOW_CLOSED"
    preview_data = samples["预览/底稿预览.pdf"]
    for user, target in ((b,pid),(a,nid)):
        request(user,"GET",f"/projects/{target}",404)
        request(user,"GET",f"/projects/{target}/files",404)
        assert init(user,target,"越权检查.pdf",preview_data,status=404)["code"] == "RESOURCE_NOT_FOUND"
    request(a,"GET","/audit-logs",403)
    assert {pid,regid,nid,lid}.issubset({p["id"] for p in request(reviewer,"GET","/projects",200)})
    record("P3–P4/T3", "跨机构读写拒绝、内部全量可见、超期初始化拒绝", projects=result["fixtures"])

    preview = save(a,pid,"底稿预览.pdf",preview_data,"预览/底稿预览.pdf")
    reused = init(a,pid,"秒传.pdf",preview_data,"预览/秒传.pdf")
    assert reused["status"] == "COMPLETED" and reused["uploadedChunks"] == []
    assert reused["file"]["id"] != preview["id"] and reused["file"]["sha256"] == preview["sha256"]
    outside = init(b,nid,"跨机构同摘要.pdf",preview_data)
    assert outside["status"] == "UPLOADING"
    request(b,"DELETE",f"/uploads/{outside['uploadId']}",204)
    record("U7", "机构内秒传生成独立记录，机构间同摘要不命中", immediateFile=reused["file"]["id"])

    preview_path = f"/files/{preview['id']}/content?mode=preview"
    with reviewer.request("GET",preview_path,headers={"Range":"bytes=0-7"}) as response:
        assert response.status==206 and response.headers.get_content_type()=="application/pdf"
        assert response.read()==preview_data[:8]
    request(a,"GET",preview_path,403)
    png = samples["预览/印章示例.png"]
    png_task = init(a,pid,"印章示例.png",png,"预览/印章示例.png")
    if png_task["status"]=="COMPLETED":
        image=png_task["file"]
    else:
        a.upload_part(png_task["uploadId"],0,png)
        path=f"/uploads/{png_task['uploadId']}"
        request(a,"POST",path+"/complete",202)
        image=poll(a,path,lambda row:row["status"]=="COMPLETED")["file"]
    with reviewer.request("GET",f"/files/{image['id']}/content?mode=preview") as response:
        assert response.status==200 and response.headers.get_content_type()=="image/png" and response.read()==png
    record("V1/V4/O07", "PDF Range、图片类型与预览角色隔离", pdfRangeStatus=206, pngContentType="image/png")

    directory = {}
    for relative, data in samples.items():
        if relative.startswith("目录上传/"):
            subpath = relative.removeprefix("目录上传/")
            stored = save(a,pid,Path(subpath).name,data,subpath)
            assert stored["relativePath"]==subpath
            directory[subpath] = stored
    returned_paths = {row.get("relativePath") for row in files(a,pid)}
    assert set(directory).issubset(returned_paths)
    record("U8", "通过接口逐文件上传，保留两级目录和同名文件", relativePaths=sorted(directory))

    first_path, second_path = "财务/2025/核查说明.txt", "法务/2025/核查说明.txt"
    first, second = directory[first_path], directory[second_path]
    conflict_data = ("同归档路径 · " + tag).encode()
    collision = save(a,pid,first["name"],conflict_data,first_path)
    archive = request(reviewer,"POST","/downloads",201,{"files":[file_version(row) for row in (first,second,collision)]})
    assert archive["status"]=="BUILDING"
    zip_path=f"/downloads/{archive['id']}"
    poll(reviewer,zip_path,lambda state:state["status"]=="READY")
    with reviewer.request("GET",zip_path+"/archive") as response:
        assert response.status==200 and response.headers.get_content_type()=="application/zip"
        zip_bytes=response.read()
    (run_dir/"批量下载-同名校验.zip").write_bytes(zip_bytes)
    with ZipFile(io.BytesIO(zip_bytes)) as package:
        names=package.namelist()
        assert len(names)==len(set(names))==3 and {first_path,second_path}.issubset(names)
        assert {sha(package.read(name)) for name in names}=={row["sha256"] for row in (first,second,collision)}
    request(b,"GET",zip_path+"/archive",403)
    record("D6", "异步 ZIP 保存目录，三份同名文件解压摘要一致", archiveId=archive["id"], entries=names)

    seed = save(a,pid,"初稿.txt",samples["修改与复验/初稿.txt"])
    replaced = save(a,pid,"修订稿.txt",samples["修改与复验/修订稿.txt"],replace=seed)
    assert seed["id"] not in {row["id"] for row in files(a,pid)}
    temporary = save(a,pid,"临时草稿.txt",samples["修改与复验/临时草稿.txt"])
    delete(a,temporary)
    assert temporary["id"] not in {row["id"] for row in files(a,pid)}
    other = save(a,pid,"打回后删除.txt",samples["修改与复验/打回后删除.txt"])
    key=str(uuid4())
    other_before = other
    submitted, other = submit(a,pid,replaced,other_before,key=key)
    assert [submitted,other] == submit(a,pid,replaced,other_before,key=key)
    assert submitted["state"]=="SUBMITTED"
    assert delete(a,submitted,409)["code"]=="STATE_CONFLICT"
    assert init(a,pid,"不应覆盖.txt",tag.encode(),replace=submitted,status=409)["code"]=="STATE_CONFLICT"
    verify=request(reviewer,"POST",f"/files/{submitted['id']}/verify",200)
    assert verify["sha256"]==submitted["sha256"]
    record("S1–S3", "保存、删除、替换、提交幂等、锁定和提交后复验", verifiedFile=submitted["id"], sha256=verify["sha256"])

    return_path=f"/projects/{pid}/return-files"
    bad={"phase":"ACCEPTANCE","files":[file_version(submitted),{"fileId":other["id"],"version":other["version"]+1}],
         "reason":"批量旧版本测试"}
    request(reviewer,"POST",return_path,412,bad)
    states={row["id"]:row["state"] for row in files(a,pid)}
    assert states[submitted["id"]]==states[other["id"]]=="SUBMITTED"
    return_body={"phase":"ACCEPTANCE","files":[file_version(submitted),file_version(other)],"reason":"联调打回样本"}
    request(a,"POST",return_path,403,return_body)
    return_key=str(uuid4())
    drafts=request(reviewer,"POST",return_path,200,return_body,key=return_key)
    assert drafts==request(reviewer,"POST",return_path,200,return_body,key=return_key)
    assert {row["returnOfFileId"] for row in drafts}=={submitted["id"],other["id"]}
    later_delete=next(row for row in drafts if row["returnOfFileId"]==other["id"])
    delete(a,later_delete)
    visible={row["id"] for row in files(a,pid)}
    assert other["id"] not in visible and later_delete["id"] not in visible
    record("S4/F05–F06（部分场景）", "批量打回原子性、权限、重放与归档原件保护", draftIds=[row["id"] for row in drafts])

    query=urlencode({"projectId":pid,"action":"RETURN","userId":internal["id"],"from":now.isoformat(),
                     "to":utcnow().isoformat(),"pageSize":1})
    page1=request(reviewer,"GET","/audit-logs?"+query,200)
    page2=request(reviewer,"GET","/audit-logs?"+query+"&page=2",200)
    assert page1["total"]==page2["total"]==2
    assert page1["items"][0]["id"]!=page2["items"][0]["id"]
    assert all(row["projectId"]==pid and row["action"]=="RETURN" and row["userId"]==internal["id"]
               for row in page1["items"]+page2["items"])
    record("L1–L4", "按项目、用户、动作、时间筛选与分页，打回日志不重复",
           logIds=[page1["items"][0]["id"],page2["items"][0]["id"]])

    result["finishedAt"] = utcnow().isoformat()
    json_file(run_dir / "业务验收数据.json", result)
    print(str(run_dir), flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin",default="http://127.0.0.1:18092")
    options=parser.parse_args()
    parsed=urlsplit(options.origin)
    if parsed.scheme!="http" or parsed.hostname not in {"127.0.0.1","localhost"} or parsed.path or parsed.query or parsed.fragment:
        parser.error("Use the local demo origin without /api/v1")
    tag=utcnow().astimezone(LOCAL).strftime("%Y%m%d-%H%M%S")+"-"+uuid4().hex[:5]
    run(options.origin,tag)
