# Where this comes from

A copy of `pkg/http` from [Blood](https://github.com/anomalyco/blood) v0.0.20, commit aca318dd3399, under the
MIT licence in `LICENSE`. Only the server uses it. The relay and the desktop use Blood's own package.

**Why:** `http.BoundServer` reads request heads of at most 8 KiB and 32 fields. Its connections can take more
(`Conn.with_limits`), but the server has no way to ask for it, in v0.0.22 neither. The official T3 server takes 16 KiB.

**What is changed:** `limits.patch`, and nothing else. `Config` has two more fields, `max_head` and
`max_headers`, and a new connection starts with them. Both places are marked `BLOODCODE`. The defaults are the original's.

**What is different besides:** the namespace is `httpd`, because two packages cannot share one and the
desktop needs the original (`ui.terminal` uses it). Left out are the tests, HTTP/3 and `http.tls`.

Do not edit the copied files. `make.sh` makes them again, for example after a new version of Blood. Once Blood's
`ServerConfig` can say this itself, delete the folder and put `http` back into `server/package.blood`.

Server code from a branch that still says `http.` compiles again after this:

```
find server -name '*.blood' ! -name instructions.blood -exec perl -pi -e 's/\bhttp\.(?=[A-Za-z_])/httpd./g' {} +
```
