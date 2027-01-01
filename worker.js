// MinerU 工具站前端 Worker：页面 + 转发 + IP 限额（KV）
const BACKEND = "https://mineru-api.pbizk.com"; // 法兰克福 API，经 Cloudflare Tunnel 或反代暴露
const LIMITS = { flash: 10, basic: 3 };

const PAGE = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PDF 转 Markdown 在线工具 - 免费免注册，表格公式全保留</title>
<meta name="description" content="免费在线 PDF 转 Markdown，基于 MinerU，保留标题层级、表格、公式。免注册，快速档秒级，精准档排队。">
<style>
body{font-family:system-ui,sans-serif;max-width:860px;margin:0 auto;padding:24px 16px;color:#1a1a2e;background:#f7f8fc}
h1{font-size:28px} .sub{color:#555}
.card{background:#fff;border-radius:12px;padding:24px;box-shadow:0 2px 12px rgba(0,0,0,.06);margin:20px 0}
.drop{border:2px dashed #b9c2e0;border-radius:12px;padding:48px 16px;text-align:center;cursor:pointer}
.drop.on{border-color:#3b5bdb;background:#eef2ff}
button{background:#3b5bdb;color:#fff;border:0;border-radius:8px;padding:12px 28px;font-size:16px;cursor:pointer}
button:disabled{background:#aab}
label{margin-right:20px} pre{background:#0d1426;color:#dbe4ff;padding:16px;border-radius:8px;overflow:auto;max-height:480px;white-space:pre-wrap}
.bar{height:8px;background:#e3e7f5;border-radius:4px;overflow:hidden}.bar i{display:block;height:100%;background:#3b5bdb;width:0;transition:width .5s}
.note{color:#777;font-size:13px}
</style></head><body>
<h1>PDF 转 Markdown</h1>
<p class="sub">基于 MinerU 开源引擎，保留标题层级、表格、公式。免费免注册，文件解析后 1 小时删除。</p>
<div class="card">
<div class="drop" id="drop">拖放 PDF 到这里，或点击选择<input type="file" id="file" accept=".pdf" hidden></div>
<p>
<label><input type="radio" name="tier" value="flash"> 快速档（秒级，纯文字）</label>
<label><input type="radio" name="tier" value="basic" checked> 精准档（表格公式，每页约 7 秒）</label>
</p>
<button id="go" disabled>开始转换</button>
<p class="note">限制：20MB 以内。精准档每 IP 每日 3 次，快速档 10 次。</p>
<div id="prog" hidden><p id="stat"></p><div class="bar"><i id="fill"></i></div></div>
</div>
<div class="card" id="out" hidden>
<button id="copy">复制 Markdown</button> <button id="dl">下载 .md</button>
<pre id="md"></pre>
</div>
<p class="note">MinerU 是 OpenDataLab 开源项目，本站为自托管部署。解析在自有服务器完成。</p>
<script>
let f=null,mdText="";
const drop=document.getElementById('drop'),file=document.getElementById('file'),go=document.getElementById('go');
drop.onclick=()=>file.click();
file.onchange=()=>pick(file.files[0]);
drop.ondragover=e=>{e.preventDefault();drop.classList.add('on')};
drop.ondragleave=()=>drop.classList.remove('on');
drop.ondrop=e=>{e.preventDefault();drop.classList.remove('on');pick(e.dataTransfer.files[0])};
function pick(x){if(!x)return;if(x.size>20*1024*1024){alert('文件超过 20MB');return}
 f=x;drop.textContent=x.name+'（'+(x.size/1048576).toFixed(1)+' MB）';go.disabled=false}
go.onclick=async()=>{
 const tier=document.querySelector('input[name=tier]:checked').value;
 go.disabled=true;document.getElementById('prog').hidden=false;
 const stat=document.getElementById('stat'),fill=document.getElementById('fill');
 stat.textContent='上传中…';fill.style.width='10%';
 const r=await fetch('/api/parse?tier='+tier,{method:'POST',body:f});
 const j=await r.json();
 if(!r.ok){stat.textContent='失败：'+(j.error||r.status);go.disabled=false;return}
 const id=j.job_id;
 const timer=setInterval(async()=>{
  const s=await (await fetch('/api/job/'+id)).json();
  if(s.status==='queued'){stat.textContent='排队中，前面还有 '+(s.queue_pos-1)+' 个任务';fill.style.width='20%'}
  else if(s.status==='running'){stat.textContent='解析中，每页约 7 秒，请稍候…';fill.style.width='60%'}
  else if(s.status==='done'){clearInterval(timer);fill.style.width='100%';stat.textContent='完成';
   mdText=await (await fetch('/api/result/'+id)).text();
   document.getElementById('md').textContent=mdText;
   document.getElementById('out').hidden=false;go.disabled=false}
  else{clearInterval(timer);stat.textContent='解析失败：'+(s.error||'未知错误');go.disabled=false}
 },3000);
};
document.getElementById('copy').onclick=()=>navigator.clipboard.writeText(mdText);
document.getElementById('dl').onclick=()=>{
 const a=document.createElement('a');
 a.href=URL.createObjectURL(new Blob([mdText],{type:'text/markdown'}));
 a.download=(f?f.name.replace(/\\.pdf$/i,''):'result')+'.md';a.click()};
</script></body></html>`;

async function checkLimit(env, ip, tier) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `limit:${day}:${ip}:${tier}`;
  const cur = parseInt((await env.KV.get(key)) || "0");
  if (cur >= LIMITS[tier]) return false;
  await env.KV.put(key, String(cur + 1), { expirationTtl: 90000 });
  return true;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/") {
      return new Response(PAGE, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (url.pathname === "/api/parse" && req.method === "POST") {
      const tier = url.searchParams.get("tier") === "flash" ? "flash" : "basic";
      const ip = req.headers.get("CF-Connecting-IP") || "unknown";
      if (!(await checkLimit(env, ip, tier))) {
        return Response.json({ error: "今日次数已用完，明天再来" }, { status: 429 });
      }
      const r = await fetch(BACKEND + "/parse", {
        method: "POST", body: req.body,
        headers: { "X-Token": env.MINERU_TOKEN, "X-Tier": tier, "Content-Length": req.headers.get("Content-Length") || "" },
      });
      return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json" } });
    }
    const m = url.pathname.match(/^\/api\/(job|result)\/([a-f0-9]+)$/);
    if (m) {
      const r = await fetch(`${BACKEND}/${m[1]}/${m[2]}`, { headers: { "X-Token": env.MINERU_TOKEN } });
      return new Response(r.body, { status: r.status, headers: { "Content-Type": r.headers.get("Content-Type") || "application/json" } });
    }
    return new Response("not found", { status: 404 });
  },
};
