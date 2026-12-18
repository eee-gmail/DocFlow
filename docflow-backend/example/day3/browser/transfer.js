"use strict";

const CHUNK = 8 * 1024 * 1024;
const PROJECT_ID = "project-demo-a1";
const selectedFile = document.querySelector("#source");
const statusLine = document.querySelector("#status");
let csrf;
let activeUpload;
let downloadHandle;

function display(text, ratio = 0) {
    statusLine.textContent = text;
    document.querySelector("#progress").value = ratio;
}

async function api(path, { method = "GET", body, headers = {}, signal } = {}) {
    const requestHeaders = new Headers(headers);
    if (method !== "GET" && csrf) requestHeaders.set("X-CSRF-Token", csrf);
    if (body !== undefined && typeof body === "object" && !(body instanceof Blob)) {
        requestHeaders.set("Content-Type", "application/json");
        body = JSON.stringify(body);
    }
    const response = await fetch("/api/v1" + path, { method, headers: requestHeaders, body, signal });
    if (!response.ok) {
        const failure = new Error(`${method} ${path}: HTTP ${response.status}`);
        failure.status = response.status;
        throw failure;
    }
    if (response.headers.has("X-CSRF-Token")) csrf = response.headers.get("X-CSRF-Token");
    if (response.status === 204) return null;
    return response.json();
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const toHex = (value) => Array.from(new Uint8Array(value), (byte) => byte.toString(16).padStart(2, "0")).join("");
async function digestFile(file) {
    const hasher = await hashwasm.createSHA256();
    for (let offset = 0; offset < file.size; offset += CHUNK) {
        hasher.update(new Uint8Array(await file.slice(offset, offset + CHUNK).arrayBuffer()));
    }
    return hasher.digest("hex");
}

document.querySelector("#picker").addEventListener("click", async () => {
    try {
        downloadHandle = await window.showSaveFilePicker({
            suggestedName: "day3-stream-2GiB.bin",
            types: [{ description: "二进制文件", accept: { "application/octet-stream": [".bin"] } }],
        });
        display("已选定保存位置");
        window.qa.pickerStatus = "ready";
    } catch (error) {
        window.qa.pickerStatus = error.name;
        display(error.name);
    }
});

const qa = window.qa = {
    phase: "idle",
    pickerStatus: "idle",
    uploadPhase: "idle",
    completedParts: 0,
    events: [],
    streamOffset: 0,
    signIn: (username, password) => api("/auth/login", {method:"POST", body:{username,password}}),
    restore: () => api("/auth/me"),
    task: (id) => api("/uploads/" + id),
    pauseUpload() {
        if (activeUpload) {
            activeUpload.paused = true;
            activeUpload.controller.abort();
        }
    },
    beginUpload(expected) {
        activeUpload = { paused: false, controller: new AbortController() };
        qa.uploadPhase = "hashing";
        qa.uploadResult = null;
        qa.uploadError = null;
        this.upload(expected, activeUpload).catch((error) => {
            if (activeUpload.paused) {
                qa.uploadPhase = "paused";
            } else {
                qa.uploadPhase = "error";
                qa.uploadError = error.message;
            }
        });
    },
    async upload(expected, state) {
        const file = selectedFile.files[0];
        if (!file) throw new Error("请重新选择源文件");
        const digest = await digestFile(file);
        if (digest !== expected) throw new Error("源文件完整摘要不同");
        const task = await api("/uploads/init", {method:"POST",
            headers:{"Idempotency-Key":crypto.randomUUID()},
            body:{projectId:PROJECT_ID,name:file.name,size:file.size,sha256:digest,chunkSize:CHUNK}});
        qa.uploadId = task.uploadId;
        qa.fileDigest = digest;
        qa.uploadPhase = "uploading";
        const path = "/uploads/" + task.uploadId;
        let failures = 0;
        while (!state.paused) {
            if (!navigator.onLine) {
                qa.uploadPhase = "offline";
                while (!navigator.onLine && !state.paused) await delay(250);
                if (state.paused) break;
                qa.events.push({type:"online",at:Date.now()});
            }
            try {
                const current = await api(path);
                if (current.file) {
                    qa.uploadResult=current.file;
                    qa.completedParts=current.totalChunks;
                    qa.uploadPhase="complete";
                    display("上传完成",1);
                    return;
                }
                const existing = new Set(current.uploadedChunks);
                qa.completedParts = existing.size;
                const next=[];
                for (let i=0;i<current.totalChunks && next.length<3;i++) if (!existing.has(i)) next.push(i);
                if (next.length === 0) {
                    if (current.status === "UPLOADING") await api(path + "/complete", {method:"POST"});
                    if (current.status === "FAILED") throw new Error("合并失败");
                    await delay(350);
                    continue;
                }
                qa.uploadPhase = "uploading";
                const outcomes=await Promise.allSettled(next.map(async (index)=>{
                    const chunk=file.slice(index*CHUNK,(index+1)*CHUNK);
                    const hex=toHex(await crypto.subtle.digest("SHA-256",await chunk.arrayBuffer()));
                    await api(path+"/chunks/"+index,{method:"PUT",body:chunk,signal:state.controller.signal,
                        headers:{"Content-Type":"application/octet-stream","X-Chunk-SHA256":hex}});
                    qa.completedParts++;
                    display(`上传确认 ${qa.completedParts}/${current.totalChunks} 片`,qa.completedParts/current.totalChunks);
                }));
                const failure=outcomes.find((entry)=>entry.status==="rejected");
                if (failure && !state.paused) throw failure.reason;
                failures=0;
            } catch (error) {
                if (state.paused) break;
                if (error.status && ![429,500,502,503,504].includes(error.status)) throw error;
                if (!navigator.onLine) continue;
                if (++failures>6) throw error;
                qa.events.push({type:"retry",attempt:failures,at:Date.now()});
                await delay(Math.min(4000,250*2**failures));
            }
        }
        qa.uploadPhase = "paused";
    },
    async downloadSession(file) {
        const ticket=await api("/downloads",{method:"POST",headers:{"Idempotency-Key":crypto.randomUUID()},
            body:{files:[{fileId:file.id,version:file.version}]}});
        return `/api/v1/files/${file.id}/content?downloadId=${ticket.id}`;
    },
    async startNative(file) {
        const path=await this.downloadSession(file);
        const anchor=document.createElement("a");
        anchor.href=path; anchor.download=file.name;
        document.body.append(anchor); anchor.click(); anchor.remove();
    },
    async startStream(file, usePicker) {
        this.streamOffset = 0;
        this.segments = [];
        this.streamStatus = "starting";
        this.streamError = null;
        this.streamDigest = null;
        const handle = usePicker ? downloadHandle :
            await (await navigator.storage.getDirectory()).getFileHandle("transfer-stream.bin",{create:true});
        if (!handle) throw new Error("保存位置未指定");
        const path=await this.downloadSession(file);
        const meta=await fetch(path,{method:"HEAD"});
        const expected=Number(meta.headers.get("Content-Length"));
        const etag=meta.headers.get("ETag");
        if (!meta.ok || !etag || expected!==file.size) throw new Error("下载元数据不一致");
        while (this.streamOffset < expected) {
            while (!navigator.onLine) await delay(250);
            const from=this.streamOffset;
            const headers=from?{"Range":"bytes="+from+"-","If-Range":etag}:{};
            const response=await fetch(path,{headers});
            if (from && (response.status!==206 ||
                    response.headers.get("Content-Range")!==`bytes ${from}-${expected-1}/${expected}`))
                throw new Error("续传响应的区间不符");
            if (!from && response.status!==200) throw new Error("首次下载状态不符");
            const writer=await handle.createWritable({keepExistingData:from>0});
            await writer.seek(from);
            const reader=response.body.getReader();
            let interrupted=false;
            this.streamStatus="downloading";
            try {
                while (true) {
                    const {value,done}=await reader.read();
                    if (done) break;
                    await writer.write(value);
                    this.streamOffset+=value.byteLength;
                    if (this.streamOffset%1048576<value.byteLength)
                        display(`已写入 ${Math.floor(this.streamOffset/1048576)} MiB`,this.streamOffset/expected);
                }
            } catch (error) {
                if (navigator.onLine) { await writer.abort(); throw error; }
                interrupted=true;
            }
            await writer.close();
            const onDisk=(await handle.getFile()).size;
            if (onDisk!==this.streamOffset) throw new Error("实际保存大小不一致");
            this.segments.push({from,status:response.status,committed:onDisk,interrupted});
            if (interrupted) this.streamStatus="offline";
            if (!interrupted && onDisk !== expected) throw new Error("响应提前结束");
            if (!interrupted) break;
        }
        this.streamStatus="hashing";
        this.streamDigest=await digestFile(await handle.getFile());
        if(this.streamDigest!==file.sha256) throw new Error("下载摘要不同");
        this.streamStatus="complete";
        display("下载与摘要校验完成",1);
    },
    beginStream(file,usePicker=false){
        this.startStream(file,usePicker).catch((error)=>{
            this.streamError=error.message;
            this.streamStatus="error";
        });
    },
};
