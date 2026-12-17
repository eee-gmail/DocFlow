"""Verify time boundaries and physical cleanup against the disposable day-2 containers."""
import hashlib
import http.client
import json
import os
import subprocess
import time
from datetime import datetime, time as day_time, timedelta, timezone
from pathlib import Path
from urllib.request import Request
from uuid import uuid4

from verify_day2 import LOCAL, ROOT, add_project, files, file_version, grant, init, json_file, poll, request, save, sessions, sha, utcnow

ORIGIN = "http://127.0.0.1:18096"
DB = "docflow-day2-check-db"
STORAGE = Path(os.environ["LOCALAPPDATA"]) / "Docflow" / "day2" / "storage"


def sql(statement):
    script = 'export MYSQL_PWD=$MYSQL_PASSWORD; exec mysql -u "$MYSQL_USER" "$MYSQL_DATABASE" -NB'
    return subprocess.check_output(["docker", "exec", "-i", DB, "sh", "-c", script],
                                   input=statement.encode("utf8"), timeout=12).decode("utf8").strip()


def await_removed(key, query=None):
    path = STORAGE / key
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        if not path.exists() and (query is None or sql(query) == "0"):
            return
        time.sleep(0.2)
    raise RuntimeError(f"The cleanup worker retained {key}")


def crossed_deadline(client, upload_id, data, cutoff):
    path = f"/api/v1/uploads/{upload_id}/chunks/0"
    cookie_request = Request(ORIGIN + path)
    client.cookies.add_cookie_header(cookie_request)
    conn = http.client.HTTPConnection("127.0.0.1", 18096, timeout=12)
    try:
        conn.putrequest("PUT", path)
        conn.putheader("Cookie", cookie_request.get_header("Cookie"))
        conn.putheader("X-CSRF-Token", client.csrf)
        conn.putheader("Content-Type", "application/octet-stream")
        conn.putheader("Content-Length", str(len(data)))
        conn.putheader("X-Chunk-SHA256", hashlib.sha256(data).hexdigest())
        conn.endheaders()
        pivot = len(data) // 2
        conn.send(data[:pivot])
        assert utcnow() < cutoff
        time.sleep(max(0, (cutoff - utcnow()).total_seconds()) + .3)
        conn.send(data[pivot:])
        response = conn.getresponse()
        value = json.loads(response.read())
        assert response.status == 403 and value["code"] == "UPLOAD_WINDOW_CLOSED", value
    finally:
        conn.close()


def run():
    assert sql("SELECT DATABASE();") == "docflow_day2_check"
    clients = sessions(ORIGIN)
    a, external = clients["a"]
    reviewer, _ = clients["internal"]
    tag = uuid4().hex
    profile = json.loads((ROOT / "四类项目.json").read_text(encoding="utf8"))
    run_dir = ROOT / "runs" / profile["run"]
    output = []
    def record(code, label, **evidence):
        output.append({"code":code,"label":label,"status":"通过","evidence":evidence})
        json_file(run_dir / "时限与清理验收数据.json",
                  {"origin":ORIGIN,"run":profile["run"],"checks":output})
        print(f"PASS {code} {label}",flush=True)

    today = utcnow().astimezone(LOCAL).date()
    friday = today - timedelta(days=(today.weekday()-4)%7 or 7)
    saturday, monday = friday + timedelta(days=1), friday + timedelta(days=3)
    version = "day2-calendar-"+tag
    sql(f"INSERT INTO calendar_version (id,effective_at) VALUES ('{version}',UTC_TIMESTAMP(6));"
        f"INSERT INTO workday_override VALUES ('{version}','{saturday}',1,'weekend makeup'),"
        f"('{version}','{monday}',0,'weekday holiday');")
    event = datetime.combine(friday,day_time(9),tzinfo=LOCAL)
    calendar_project = add_project(reviewer,"DAY2-CAL-"+tag,"工作日覆盖验证",external["organizationId"],event)
    expected = datetime.combine(friday+timedelta(days=6),day_time(),tzinfo=LOCAL).astimezone(timezone.utc)
    assert datetime.fromisoformat(calendar_project["closesAt"]) == expected
    assert calendar_project["calendarVersion"] == version
    cid=calendar_project["id"]
    assert sql(f"SELECT workday_count FROM project_phase WHERE project_id='{cid}';")=="3"
    record("T1–T2", "3 个工作日，周六补班与周一假日覆盖生效",
           workdayCount=3,makeupSaturday=str(saturday),holidayMonday=str(monday),expectedClose=expected.isoformat())

    closed=add_project(reviewer,"DAY2-TIMED-"+tag,"截止竞态",external["organizationId"],utcnow()-timedelta(days=700))
    pid=closed["id"]
    cutoff=utcnow()+timedelta(seconds=15)
    grant(reviewer,pid,cutoff,"第一次测试窗口")
    complete_data=("只自动提交完整件 "+tag).encode()
    complete=save(a,pid,"完整待自动提交.txt",complete_data)
    part=uuid4().bytes*(8*1024*1024//16)
    tail=b"tail-17-bytes-xY!"
    assert len(tail)==17
    resumable=part+tail
    pending=init(a,pid,"只确认首片.bin",resumable)
    uid=pending["uploadId"]
    a.upload_part(uid,0,part)
    delayed_data=uuid4().bytes*65536
    delayed=init(a,pid,"在途跨截止.bin",delayed_data)
    crossed_deadline(a,delayed["uploadId"],delayed_data,cutoff)
    waiting=request(a,"GET",f"/uploads/{uid}",200)
    assert waiting["uploadedChunks"]==[0] and waiting["errorCode"]=="UPLOAD_WINDOW_CLOSED"
    assert request(a,"GET",f"/uploads/{delayed['uploadId']}",200)["uploadedChunks"]==[]
    assert request(a,"POST",f"/uploads/{uid}/complete",403)["code"]=="UPLOAD_WINDOW_CLOSED"
    record("T5", "分片开始于截止前，结束于截止后，未写入确认分片",
           chunkHttp=403,lateConfirmed=[],earlyConfirmed=waiting["uploadedChunks"])

    visible=poll(a,f"/projects/{pid}/files",lambda rows:any(row["state"]=="SUBMITTED" for row in rows))
    assert len(visible)==1 and visible[0]["id"]==complete["id"]
    submitted=visible[0]
    log_path=f"/audit-logs?projectId={pid}&action=AUTO_SUBMIT"
    log=request(reviewer,"GET",log_path,200)
    assert log["total"]==1 and log["items"][0]["fileId"]==submitted["id"]
    assert log["items"][0]["result"]=="SUCCESS" and log["items"][0]["role"]=="SYSTEM"
    record("S6–S7", "关窗只自动提交完整草稿，在途与缺片任务均未形成文件", filed=len(visible),auditCount=1)

    reopened=grant(reviewer,pid,utcnow()+timedelta(minutes=10),"测试续传，延长同一阶段窗口")
    resumed=init(a,pid,"只确认首片.bin",resumable)
    assert resumed["uploadId"]==uid and resumed["uploadedChunks"]==[0]
    a.upload_part(uid,1,tail)
    request(a,"POST",f"/uploads/{uid}/complete",202)
    saved=poll(a,f"/uploads/{uid}",lambda row:row["status"]=="COMPLETED")["file"]
    assert saved["sha256"]==sha(resumable)
    grants=request(reviewer,"GET",f"/audit-logs?projectId={pid}&action=GRANT",200)
    assert grants["total"]==2 and grants["items"][0]["reason"]=="测试续传，延长同一阶段窗口"
    assert datetime.fromisoformat(grants["items"][0]["effectiveClosesAt"])==datetime.fromisoformat(reopened["effectiveClosesAt"])
    assert request(reviewer,"GET",log_path,200)["total"]==1
    record("T4", "重新放开后用原任务续传，只补尾片，延期与关窗日志留痕",
           uploadId=uid,reusedChunks=[0],tailBytes=len(tail),grants=2)

    download=request(reviewer,"POST","/downloads",201,{"files":[file_version(submitted)]})
    content_path=f"/files/{submitted['id']}/content?downloadId={download['id']}"
    actual=bytearray()
    for start, end in ((0,1),(2,len(complete_data)-1)):
        with reviewer.request("GET",content_path,headers={"Range":f"bytes={start}-{end}"}) as response:
            assert response.status==206
            actual.extend(response.read())
    assert bytes(actual)==complete_data
    downloads=request(reviewer,"GET",f"/audit-logs?projectId={pid}&action=DOWNLOAD",200)
    assert downloads["total"]==1
    assert request(reviewer,"GET",f"/audit-logs?projectId={pid}&action=UPLOAD_START",200)["total"]==3
    assert request(reviewer,"GET",f"/audit-logs?projectId={pid}&action=UPLOAD_COMPLETE",200)["total"]==2
    record("L5", "审计按文件记录，重复 Range 使用同一条下载日志", downloadAudits=1,
           uploadStartAudits=3,uploadCompleteAudits=2)

    for state in ("expired","cancelled"):
        data=uuid4().bytes
        task=init(a,pid,state+".bin",data)
        target=task["uploadId"]
        a.upload_part(target,0,data)
        key=sql(f"SELECT storage_key FROM upload_chunk WHERE upload_id='{target}';")
        assert key.startswith("staging/") and (STORAGE/key).is_file()
        if state=="expired":
            sql(f"UPDATE upload_task SET expires_at=UTC_TIMESTAMP(6)-INTERVAL 1 SECOND WHERE id='{target}';")
            assert request(a,"GET",f"/uploads/{target}",410)["code"]=="UPLOAD_EXPIRED"
        else:
            request(a,"DELETE",f"/uploads/{target}",204)
        await_removed(key,f"SELECT COUNT(*) FROM upload_chunk WHERE upload_id='{target}';")

    archive=request(reviewer,"POST","/downloads",201,{"files":[file_version(submitted),file_version(saved)]})
    archive_id=archive["id"]
    archive_path=f"/downloads/{archive_id}"
    poll(reviewer,archive_path,lambda row:row["status"]=="READY")
    key=sql(f"SELECT archive_storage_key FROM download_task WHERE id='{archive_id}';")
    assert key.startswith("archives/") and (STORAGE/key).is_file()
    sql(f"UPDATE download_task SET expires_at=UTC_TIMESTAMP(6)-INTERVAL 1 SECOND WHERE id='{archive_id}';")
    assert request(reviewer,"GET",archive_path+"/archive",410)["code"]=="DOWNLOAD_EXPIRED"
    await_removed(key)
    assert len(files(a,pid))==2
    record("U9/D6", "过期、取消分片与过期 ZIP 物理回收，已发布件仍保留",
           deletedExpiredPart=True,deletedCancelledPart=True,deletedExpiredArchive=True,preservedFiles=2,
           mechanism="隔离库设置 expires_at 为过去时间，触发真实清理任务")


if __name__=="__main__":
    run()
