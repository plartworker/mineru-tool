#!/usr/bin/env python3
"""MinerU 解析 API 后端：单并发队列，token 校验，任务状态轮询。"""
import os, time, uuid, threading, subprocess, json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

TOKEN = os.environ.get("MINERU_TOKEN", "")
WORK = Path("/tmp/mineru-jobs"); WORK.mkdir(exist_ok=True)
VENV_BIN = str(Path.home() / ".mineru" / "bin" / "mineru-kit")
jobs = {}          # id -> {status, tier, pages, error, created}
queue = []
lock = threading.Lock()

def worker():
    while True:
        with lock:
            jid = queue.pop(0) if queue else None
        if not jid:
            time.sleep(1); continue
        job = jobs[jid]; job["status"] = "running"; job["started"] = time.time()
        src = WORK / f"{jid}.pdf"; out = WORK / f"{jid}.md"
        try:
            r = subprocess.run([VENV_BIN, "parse", str(src), "-o", str(out), "--tier", job["tier"]],
                               capture_output=True, text=True, timeout=1800)
            if out.exists() and out.stat().st_size > 0:
                job["status"] = "done"; job["size"] = out.stat().st_size
            else:
                job["status"] = "error"; job["error"] = (r.stderr or r.stdout)[-500:]
        except Exception as e:
            job["status"] = "error"; job["error"] = str(e)[-500:]
        job["finished"] = time.time()
        src.unlink(missing_ok=True)

def cleanup():
    while True:
        time.sleep(600)
        now = time.time()
        for jid in list(jobs):
            if now - jobs[jid]["created"] > 3600:
                (WORK / f"{jid}.md").unlink(missing_ok=True)
                jobs.pop(jid, None)

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers(); self.wfile.write(body)
    def auth(self):
        return TOKEN and self.headers.get("X-Token") == TOKEN
    def do_GET(self):
        if not self.auth(): return self.send_json(403, {"error": "forbidden"})
        parts = self.path.strip("/").split("/")
        if parts == ["health"]:
            with lock: q = len(queue)
            return self.send_json(200, {"ok": True, "queue": q})
        if len(parts) == 2 and parts[0] == "job":
            job = jobs.get(parts[1])
            if not job: return self.send_json(404, {"error": "not found"})
            with lock:
                pos = queue.index(parts[1]) + 1 if parts[1] in queue else 0
            return self.send_json(200, {**{k: job.get(k) for k in ("status","tier","error","size")}, "queue_pos": pos})
        if len(parts) == 2 and parts[0] == "result":
            f = WORK / f"{parts[1]}.md"
            if not f.exists(): return self.send_json(404, {"error": "not found"})
            body = f.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/markdown; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers(); self.wfile.write(body); return
        self.send_json(404, {"error": "not found"})
    def do_POST(self):
        if not self.auth(): return self.send_json(403, {"error": "forbidden"})
        if self.path != "/parse": return self.send_json(404, {"error": "not found"})
        tier = self.headers.get("X-Tier", "basic")
        if tier not in ("flash", "basic"): tier = "basic"
        length = int(self.headers.get("Content-Length", 0))
        if length <= 0 or length > 100 * 1024 * 1024:
            return self.send_json(413, {"error": "file too large, max 100MB"})
        data = self.rfile.read(length)
        if not data.startswith(b"%PDF"):
            return self.send_json(400, {"error": "not a pdf"})
        jid = uuid.uuid4().hex[:16]
        (WORK / f"{jid}.pdf").write_bytes(data)
        with lock:
            jobs[jid] = {"status": "queued", "tier": tier, "created": time.time()}
            queue.append(jid); pos = len(queue)
        self.send_json(200, {"job_id": jid, "queue_pos": pos})

if __name__ == "__main__":
    threading.Thread(target=worker, daemon=True).start()
    threading.Thread(target=cleanup, daemon=True).start()
    ThreadingHTTPServer(("127.0.0.1", 8765), H).serve_forever()
