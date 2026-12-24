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
<div style="height:1200px"></div>
<script>
let n = 0, frames = 0;
const tick = () => { frames++; window.frames_ = frames; requestAnimationFrame(tick) }; tick();
document.getElementById("press").onclick = (e) => { n++; window.trusted = e.isTrusted; document.title = "Pressed " + n; };
document.getElementById("name").oninput = (e) => { said.textContent = "Hello " + e.target.value; };
form.onsubmit = (e) => { e.preventDefault(); said.textContent = "Found " + document.getElementById("find").value; };
document.cookie = "seen=yes"; localStorage.seen = "yes";
</script>`);
  }
  if (path === "/two") return html(res, "<title>Second page</title><h1>Second page</h1><a href='/'>Back to the first</a>");
  if (path === "/to-file") { res.writeHead(302, { location: "file:///etc/hosts" }); return res.end(); }
  if (path === "/zip") { res.writeHead(200, { "content-type": "application/zip", "content-disposition": "attachment; filename=a.zip" }); return res.end("PK"); }
  if (path === "/cookies") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(cookies)); }
  res.writeHead(404); res.end();
}).listen(port, "127.0.0.1", () => console.log("ready"));
