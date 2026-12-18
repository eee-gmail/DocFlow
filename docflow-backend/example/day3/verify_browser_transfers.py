"""Browser-driven acceptance. The Docker restart only targets the isolated day-3 backend."""
import argparse
import json
import os
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import urlopen
from uuid import UUID, uuid4

ROOT = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path[:0] = [str(Path(os.environ["LOCALAPPDATA"]) / "Docflow/day3/dependencies"),
                str(ROOT.parents[1] / "backend/scripts")]
import psutil
from playwright.sync_api import sync_playwright
from verify_transfer_resume import Session, file_sha256

ORIGIN = "http://127.0.0.1:18097"
ART = ROOT / "artifacts"
DATA = json.loads((ART / "sample-manifest.json").read_text(encoding="utf8"))
STORAGE = Path("F:/docflow-browser-day3-storage-261215")
MIB = 1024**2


def log(value):
    print(json.dumps(value,ensure_ascii=False),flush=True)


def write(report):
    (ART / "browser-evidence.json").write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n",encoding="utf8")


def stamp():
    return datetime.now(timezone.utc).isoformat()


def passwords():
    config=ROOT.parents[1]/".env.local"
    values=dict(line.split("=",1) for line in config.read_text(encoding="utf-8-sig").splitlines()
                if "=" in line and not line.lstrip().startswith("#"))
    return [values["DOCFLOW_DEMO_PASSWORD_"+user].strip() for user in ("A","INTERNAL")]


def health():
    for _ in range(28):
        try:
            with urlopen(ORIGIN+"/api/v1/health",timeout=2) as response:
                if json.load(response)["status"]=="UP": return
        except OSError:
            pass
        time.sleep(1)
    raise RuntimeError("Isolated backend failed readiness check")


def started():
    return subprocess.check_output(["docker","inspect","--format","{{.State.StartedAt}}","docflow-day3-backend"],
                                   text=True,timeout=10).strip()


def on_disk(file):
    shell='export MYSQL_PWD=$MYSQL_PASSWORD; exec mysql -u "$MYSQL_USER" "$MYSQL_DATABASE" -NB'
    q=f"SELECT storage_key FROM file_record WHERE id='{UUID(file['id'])}';"
    key=subprocess.check_output(["docker","exec","-i","docflow-day3-db","sh","-c",shell],
                                text=True,input=q,timeout=10).strip()
    assert key.startswith("objects/") and len(key)==44
    target=STORAGE/key
    assert target.stat().st_size==file["size"]
    return file_sha256(target)


def visit(page,reload=False):
    if reload: page.reload(wait_until="load",timeout=15000)
    else: page.goto(ORIGIN,wait_until="load",timeout=15000)
    page.wait_for_function("typeof qa !== 'undefined' && !!globalThis.hashwasm?.createSHA256")


def signin(page,role,password):
    user=page.evaluate("v=>qa.signIn(v[0],v[1])",["demo-reviewer-"+role,password])
    assert user["role"]==("INTERNAL" if role=="internal" else "EXTERNAL")


def begin(page,sample):
    page.locator("#source").set_input_files(str(ART/sample["file"]))
    page.evaluate("expect=>qa.beginUpload(expect)",sample["sha256"])
    page.wait_for_function("['uploading','complete','error'].includes(qa.uploadPhase)",timeout=130000)
    status=page.evaluate("({phase:qa.uploadPhase,id:qa.uploadId,sha:qa.fileDigest,error:qa.uploadError})")
    assert status["phase"]!="error" and status["sha"]==sample["sha256"],status
    return status["id"]


def reached(page,minimum):
    page.wait_for_function("n=>qa.completedParts>=n || qa.uploadPhase==='error'",arg=minimum,timeout=150000)
    error=page.evaluate("qa.uploadError")
    assert not error,error


def completed(page,sample):
    page.wait_for_function("['complete','error'].includes(qa.uploadPhase)",timeout=240000)
    r=page.evaluate("({file:qa.uploadResult,error:qa.uploadError})")
    assert r["file"] and r["file"]["sha256"]==sample["sha256"],r
    return r["file"]


def upload(pw,pwd,report):
    with pw.chromium.launch(channel="chrome",headless=True) as browser:
        report["chrome"]=browser.version
        context=browser.new_context()
        tracking={"tag":"initial"}
        traces={}
        def track(req):
            if req.method=="PUT" and "/chunks/" in req.url:
                traces.setdefault(tracking["tag"],[]).append(int(req.url.rsplit("/",1)[-1]))
        def tab():
            new=context.new_page()
            new.on("request",track)
            visit(new)
            return new

        page=tab()
        signin(page,"a",pwd)
        reader=Session(ORIGIN)
        reader.login("demo-reviewer-a",pwd)
        sample=DATA["2GiB"]
        task_id=begin(page,sample)
        report["uploadId"]=task_id
        write(report)
        states={}
        def acknowledged():
            return reader.expect("GET","/uploads/"+task_id,200)[0]["uploadedChunks"]
        def mark(tag,**details):
            before=acknowledged()
            states[tag]={"scenario":tag,"before":before,**details}
            tracking["tag"]=tag
            log({"uploadCase":tag,"confirmed":len(before),"id":task_id})
        def reselect(tag,**details):
            mark(tag,**details)
            assert begin(page,sample)==task_id
        reached(page,6)
        page.evaluate("qa.pauseUpload()")
        page.wait_for_function("qa.uploadPhase==='paused'",timeout=25000)
        reselect("pause-and-resume")

        reached(page,24)
        tracking["tag"]="during-offline"
        context.set_offline(True)
        before=time.monotonic()
        assert page.evaluate("navigator.onLine") is False
        page.wait_for_timeout(30_000)
        offline=round(time.monotonic()-before,3)
        mark("offline-30s-recovery",offlineSeconds=offline)
        context.set_offline(False)
        page.wait_for_function("navigator.onLine === true")
        reached(page,45)
        assert offline>=30

        visit(page,reload=True)
        assert page.locator("#source").evaluate("n=>n.files.length")==0
        assert page.evaluate("qa.restore()")["role"]=="EXTERNAL"
        reselect("refresh-and-reselect",filePickerReselected=True)

        reached(page,75)
        page.close()
        assert page.is_closed()
        page=tab()
        assert page.evaluate("qa.restore()")["role"]=="EXTERNAL"
        reselect("close-tab-and-reselect",oldPageClosed=True)

        reached(page,120)
        prior=acknowledged()
        old_started=started()
        subprocess.run(["docker","restart","--time","2","docflow-day3-backend"],
                       check=True,stdout=subprocess.PIPE,timeout=25)
        health()
        new_started=started()
        assert new_started!=old_started
        visit(page,reload=True)
        signin(page,"a",pwd)
        reader.login("demo-reviewer-a",pwd)
        assert set(prior).issubset(acknowledged())
        reselect("backend-restart",serverStartedBefore=old_started,serverStartedAfter=new_started,
                 confirmedBeforeRestart=len(prior))

        big=completed(page,sample)
        assert on_disk(big)==sample["sha256"]
        for name,item in states.items():
            before=item.pop("before")
            repeated=sorted(set(before).intersection(traces.get(name,[])))
            assert not repeated,(item,repeated)
            item.update(alreadyConfirmed=len(before),resentConfirmed=repeated,putRequests=len(traces.get(name,[])))
        report["upload"]={"file":big,"sourceAndServerSha256":sample["sha256"],"scenarios":list(states.values())}
        write(report)
        log({"uploadComplete":big["size"],"digest":big["sha256"]})
        tracking["tag"]="512MiB-control"
        begin(page,DATA["512MiB"])
        small=completed(page,DATA["512MiB"])
        report["controlFile"]=small
        write(report)
        return big,small


class Memory:
    def __init__(self,profile):
        target=os.path.normcase(os.path.normpath(profile))
        matches=[]
        for p in psutil.process_iter(["name","cmdline"]):
            try:
                args=p.info["cmdline"] or []
                if p.info["name"].lower()!="chrome.exe" or any(flag.startswith("--type=") for flag in args):
                    continue
                for flag in args:
                    if flag.startswith("--user-data-dir=") and os.path.normcase(os.path.normpath(flag.split("=",1)[1]))==target:
                        matches.append(p)
            except (psutil.NoSuchProcess,psutil.AccessDenied):
                continue
        assert len(matches)==1,[(p.pid,p.info.get("name")) for p in matches]
        self.process=matches[0]
        self.done=threading.Event()
        self.values=[]

    def sample(self):
        total=0
        for p in [self.process]+self.process.children(recursive=True):
            try: total += p.memory_info().rss
            except (psutil.NoSuchProcess,psutil.AccessDenied): pass
        return total/MIB

    def __enter__(self):
        self.values.append(self.sample())
        def collect():
            while not self.done.wait(.25):
                self.values.append(self.sample())
        self.worker=threading.Thread(target=collect,daemon=True)
        self.worker.start()
        return self

    def __exit__(self,*_):
        self.done.set()
        self.worker.join()
        self.values.append(self.sample())

    def result(self):
        return {"baselineRssMiB":round(self.values[0],2),"peakRssMiB":round(max(self.values),2),
                "peakAboveBaselineMiB":round(max(self.values)-self.values[0],2),"samples":len(self.values)}


def download(pw,pwd,file,mode,disrupt=False):
    profile=STORAGE/"browser-profiles"/uuid4().hex
    with pw.chromium.launch_persistent_context(profile,channel="chrome",headless=True,accept_downloads=True) as context:
        page=context.new_page()
        visit(page)
        signin(page,"internal",pwd)
        offline=segments=None
        quota=page.evaluate("navigator.storage.estimate()")["quota"]
        with Memory(profile) as memory:
            start=time.monotonic()
            if mode=="native":
                with page.expect_download(timeout=35000) as signaled:
                    page.evaluate("file=>qa.startNative(file)",file)
                target=signaled.value.path()
                seconds=round(time.monotonic()-start,3)
                assert target.stat().st_size==file["size"]
                digest=file_sha256(target)
            else:
                page.evaluate("file=>qa.beginStream(file,false)",file)
                if disrupt:
                    page.wait_for_function("qa.streamOffset>134217728 || qa.streamStatus==='error'",timeout=150000)
                    assert page.evaluate("qa.streamStatus")!="error",page.evaluate("qa.streamError")
                    context.set_offline(True)
                    at=time.monotonic()
                    assert page.evaluate("navigator.onLine") is False
                    # Terminate the established TCP response as well as emulating offline new requests.
                    subprocess.run(["docker","stop","--time","0","docflow-day3-nginx"],
                                   check=True,stdout=subprocess.PIPE,timeout=20)
                    try:
                        page.wait_for_function("['offline','error'].includes(qa.streamStatus)",timeout=17000)
                        assert page.evaluate("qa.streamStatus")=="offline",page.evaluate("qa.streamError")
                        remaining=30.0-(time.monotonic()-at)
                        if remaining>0:
                            page.wait_for_timeout(remaining*1000)
                    finally:
                        subprocess.run(["docker","start","docflow-day3-nginx"],
                                       check=True,stdout=subprocess.PIPE,timeout=20)
                    health()
                    offline=round(time.monotonic()-at,3)
                    assert offline>=30
                    context.set_offline(False)
                page.wait_for_function("['hashing','complete','error'].includes(qa.streamStatus)",timeout=300000)
                seconds=round(time.monotonic()-start,3)
                page.wait_for_function("['complete','error'].includes(qa.streamStatus)",timeout=120000)
                state=page.evaluate("({sha:qa.streamDigest,segments:qa.segments,error:qa.streamError})")
                assert not state["error"],state
                digest,segments=state["sha"],state["segments"]
                if disrupt:
                    assert len(segments)==2 and segments[0]["interrupted"] and segments[1]["status"]==206,segments
                    assert segments[0]["committed"]==segments[1]["from"]
        assert digest==file["sha256"]
        data={"mode":mode,"bytes":file["size"],"sha256":digest,"transferSeconds":seconds,
              "quotaBytes":quota,"profile":"disk-backed",**memory.result()}
        if offline is not None: data["offlineSeconds"]=offline
        if segments is not None:
            data["segments"]=segments
            opfs=profile/"Default"/"File System"
            candidates=[item for item in opfs.rglob("*") if item.is_file() and item.stat().st_size==file["size"]]
            if candidates:
                disk_sha=file_sha256(candidates[0])
                assert disk_sha==digest
                data["profileDiskSha256"]=disk_sha
        log(data)
        return data


def main():
    health()
    a,i=passwords()
    parser=argparse.ArgumentParser(description=__doc__)
    flags=parser.add_mutually_exclusive_group()
    flags.add_argument("--downloads-only",action="store_true")
    flags.add_argument("--offline-only",action="store_true")
    options=parser.parse_args()
    with sync_playwright() as pw:
        if options.downloads_only or options.offline_only:
            report=json.loads((ART/"browser-evidence.json").read_text(encoding="utf8"))
            big,small=report["upload"]["file"],report["controlFile"]
        else:
            report={"origin":ORIGIN,"startedAt":stamp(),"comparison":[]}
            write(report)
            big,small=upload(pw,a,report)
        if not options.offline_only:
            report["comparison"]=[]
            report["comparisonStartedAt"]=stamp()
            write(report)
            for file in (small,big):
                for mode in ("native","stream"):
                    report["comparison"].append(download(pw,i,file,mode))
                    write(report)
        report["offlineDownload"]=download(pw,i,big,"stream",disrupt=True)
        report["finishedAt"]=stamp()
        write(report)


if __name__=="__main__":
    main()
