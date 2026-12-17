"""Populate the near-cutoff and expired day-2 projects with ready-to-use examples."""
import json
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

from verify_day2 import LOCAL, ROOT, files, grant, init, json_file, poll, request, save, sessions, sha, utcnow


def existing(client, project_id, name):
    return next((row for row in files(client, project_id) if row["name"] == name), None)


def run():
    index_path = ROOT / "四类项目.json"
    index = json.loads(index_path.read_text(encoding="utf8"))
    origin = index["origin"]
    run_dir = ROOT / "runs" / index["run"]
    folder = run_dir / "样本" / "临近与到期"
    folder.mkdir(exist_ok=True)
    clients = sessions(origin)
    b, _ = clients["b"]
    reviewer, _ = clients["internal"]
    near = index["projects"]["nearDeadline"]
    late = index["projects"]["expired"]
    near_id, late_id = near["id"], late["id"]
    marker = index["run"]

    near_name = "临近截止已保存.txt"
    near_bytes = f"窗口到期前仍可编辑，到期后可自动提交。\n测试批次 {marker}\n".encode("utf8")
    (folder / near_name).write_bytes(near_bytes)
    saved = existing(b, near_id, near_name)
    if saved is None:
        saved = save(b, near_id, near_name, near_bytes)
    near_view = request(b, "GET",f"/projects/{near_id}",200)
    assert saved["state"]=="SAVED" and near_view["canUpload"]

    partial_name = "待续传-17字节尾片.bin"
    sample_path = folder / partial_name
    if not sample_path.exists():
        tail = b"day2-pending-tail"
        assert len(tail)==17
        sample_path.write_bytes((uuid4().bytes * (8*1024*1024//16))+tail)
    data = sample_path.read_bytes()
    pending = init(b, near_id, partial_name, data)
    assert pending["status"]=="UPLOADING" and pending["totalChunks"]==2
    if pending["uploadedChunks"] != [0]:
        assert pending["uploadedChunks"] == []
        b.upload_part(pending["uploadId"],0,data[:pending["chunkSize"]])
    pending = request(b,"GET",f"/uploads/{pending['uploadId']}",200)
    assert pending["uploadedChunks"]==[0]
    near["fileExamples"]={
        "savedDraft":{"id":saved["id"],"path":str((folder/near_name).relative_to(ROOT)).replace("\\","/"),"sha256":saved["sha256"]},
        "partialUpload":{"uploadId":pending["uploadId"],"uploadedChunks":pending["uploadedChunks"],
            "path":str(sample_path.relative_to(ROOT)).replace("\\","/"),"size":len(data),"sha256":sha(data)}
    }
    print("PASS 临近截止：一份 SAVED 草稿，一份只确认首片的待续传任务",flush=True)

    expired_name="已超期项目历史提交件.txt"
    expired_bytes=f"用于演示关闭后的历史文件列表和只读状态。\n测试批次 {marker}\n".encode("utf8")
    (folder/expired_name).write_bytes(expired_bytes)
    kept = existing(b,late_id,expired_name)
    if kept is None:
        grant(reviewer,late_id,utcnow()+timedelta(seconds=11),"第2天生成到期历史提交件")
        kept = save(b,late_id,expired_name,expired_bytes)
    if kept["state"]!="SUBMITTED":
        settled=poll(b,f"/projects/{late_id}/files",lambda rows:any(row["id"]==kept["id"] and row["state"]=="SUBMITTED" for row in rows))
        kept=next(row for row in settled if row["id"]==kept["id"])
    late_view=request(b,"GET",f"/projects/{late_id}",200)
    assert not late_view["canUpload"]
    assert init(b,late_id,"不能再传.txt",marker.encode(),status=403)["code"]=="UPLOAD_WINDOW_CLOSED"
    audit=request(reviewer,"GET",f"/audit-logs?projectId={late_id}&action=AUTO_SUBMIT",200)
    assert audit["total"]==1 and audit["items"][0]["fileId"]==kept["id"]
    assert audit["items"][0]["result"]=="SUCCESS"
    assert request(reviewer,"POST",f"/projects/{late_id}/return-files",403,
                   {"phase":"ACCEPTANCE","files":[{"fileId":kept["id"],"version":kept["version"]}],
                    "reason":"超期打回应拒绝"})["code"]=="UPLOAD_WINDOW_CLOSED"
    late["cutoff"]=late_view["effectiveClosesAt"]
    late["cutoffAsiaShanghai"]=datetime.fromisoformat(late["cutoff"]).astimezone(LOCAL).isoformat()
    late["fileExamples"]={"submitted":{"id":kept["id"],"sha256":kept["sha256"],
        "path":str((folder/expired_name).relative_to(ROOT)).replace("\\","/"),"autoSubmitAudit":audit["items"][0]["id"]}}
    index["capturedAt"]=utcnow().isoformat()
    json_file(index_path,index)
    json_file(run_dir/"四类项目.json",index["projects"])
    manifest_path=run_dir/"样本清单.json"
    manifest=json.loads(manifest_path.read_text(encoding="utf8"))
    extras=[path for path in folder.iterdir() if path.is_file()]
    updated={record["path"]:record for record in manifest}
    for path in extras:
        relative=path.relative_to(run_dir/"样本").as_posix()
        raw=path.read_bytes()
        updated[relative]={"path":relative,"bytes":len(raw),"sha256":sha(raw)}
    json_file(manifest_path,list(updated.values()))
    json_file(run_dir/"窗口夹具结果.json",{"nearDraftState":saved["state"],"nearUploadId":pending["uploadId"],
              "nearConfirmedChunks":[0],"expiredHistoricalState":kept["state"],"expiredAutoAuditCount":audit["total"],
              "expiredUploadHttp":403,"expiredReturnHttp":403})
    print("PASS 已超期：有历史已提交文件，上传和打回均为 403",flush=True)


if __name__=="__main__":
    run()
