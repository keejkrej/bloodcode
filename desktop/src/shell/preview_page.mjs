// The test page of `preview_check.sh`, on this machine only: node preview_page.mjs PORT
import { createServer } from "node:http";
const port = Number(process.argv[2]);
const cookies = [];
let loads = 0;
const html = (res, body, more = {}) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...more }); res.end(`<!doctype html><meta name=viewport content="width=device-width"><style>body{font:16px system-ui;margin:24px;background:#fff;color:#222}button,input{font:inherit;padding:8px 14px;margin:6px 0}a{display:inline-block;margin:4px 12px 4px 0}</style>${body}`); };
createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  if (path === "/") {
    cookies.push(req.headers.cookie || "");
    loads++;
    return html(res, `<title>Test page</title><h1>Test page ${loads}</h1>
<p>Everything the browser panel's check needs.</p>
<button id=press>Press me</button> <button id=off disabled>Not now</button><br>
<label>Name <input id=name></label> <input id=secret type=password value=hunter2 aria-label=Secret><br>
<form id=form><input id=find aria-label=Find></form>
<p id=said></p>
<a href="/two">Second page</a><a id=file href="file:///etc/hosts">A file</a><a id=mail href="mailto:nobody@example.invalid">Mail</a><a id=moved href="/to-file">Moved to a file</a>
<a id=tab href="/two?tab" target=_blank>New tab</a><a id=load href="/zip">Download</a>
<div style="position:relative;width:200px"><button id=under>Under</button><div id=over style="position:absolute;inset:0;background:#0001"></div></div>
<button id=spot>Spot</button> <select id=one aria-label=One><option value=a>First<option value=b>Second</select>
<select id=many multiple aria-label=Many><option value=a>One<option value=b>Two<option value=c>Three</select>
<div style="position:relative;height:60px"><span id=card draggable=true style="position:absolute;left:0;padding:8px;background:#cde">card</span><span id=bin style="position:absolute;left:120px;padding:8px;background:#ddd">bin</span>
<span id=knob style="position:absolute;left:0;top:36px;width:20px;height:20px;background:#48f"></span><span id=slot style="position:absolute;left:150px;top:36px;width:24px;height:24px;background:#8d8"></span></div>
<input id=files type=file multiple aria-label=Files> <input id=hidden type=file accept=".txt" hidden><button id=choose>Choose</button> <button id=ask>Ask</button>
<div style="height:1200px"></div>
<script>
let n = 0, frames = 0;
const tick = () => { frames++; window.frames_ = frames; requestAnimationFrame(tick) }; tick();
document.getElementById("press").onclick = (e) => { n++; window.trusted = e.isTrusted; document.title = "Pressed " + n; };
document.getElementById("name").oninput = (e) => { said.textContent = "Hello " + e.target.value; };
form.onsubmit = (e) => { e.preventDefault(); said.textContent = "Found " + document.getElementById("find").value; };
const $ = (id) => document.getElementById(id);
window.log = {};
$("spot").onmouseenter = (e) => { log.spot = e.isTrusted && e.buttons === 0; };
$("many").onchange = () => { log.many = [...$("many").selectedOptions].map((o) => o.value).join(); };
$("card").ondragstart = (e) => e.dataTransfer.setData("text/plain", "the card");
$("bin").ondragover = (e) => e.preventDefault();
$("bin").ondrop = (e) => { e.preventDefault(); log.bin = e.dataTransfer.getData("text/plain"); };
$("knob").onmousedown = (e) => { e.preventDefault(); let n = 0; const x = e.clientX; onmousemove = (m) => { n++; $("knob").style.left = m.clientX - x + "px"; }; onmouseup = () => { onmousemove = onmouseup = null; log.knob = n > 5 ? Math.round(parseFloat($("knob").style.left)) : -1; }; };
const read = async (list) => (await Promise.all([...list].map(async (f) => f.name + "=" + (await f.text()).trim()))).join();
$("files").onchange = async (e) => { log.files = await read(e.target.files); };
$("hidden").onchange = async (e) => { log.hidden = await read(e.target.files); };
$("choose").onclick = () => $("hidden").click();
$("ask").onclick = () => { log.ask = prompt("Your name?", "nobody"); };
document.cookie = "seen=yes"; localStorage.seen = "yes";
</script>`);
  }
  if (path === "/two") return html(res, "<title>Second page</title><h1>Second page</h1><a href='/'>Back to the first</a>");
  if (path === "/to-file") { res.writeHead(302, { location: "file:///etc/hosts" }); return res.end(); }
  if (path === "/zip") { res.writeHead(200, { "content-type": "application/zip", "content-disposition": "attachment; filename=a.zip" }); return res.end("PK"); }
  if (path === "/cookies") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(cookies)); }
  res.writeHead(404); res.end();
}).listen(port, "127.0.0.1", () => console.log("ready"));
