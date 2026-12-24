// Use only generated test certificates and a TLS listener bound to IPv4 loopback.
// Run "node transport/check.mjs" after staging native dependencies.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:tls'
import { promisify } from 'node:util'

assert.ok(process.argv.length === 2 || (process.argv.length === 4 && process.argv[2] === '--probe'),
  'usage: node transport/check.mjs [--probe PATH]')
const tmp = mkdtempSync(join(tmpdir(), 'bloodcode-tls-'))
const path = name => join(tmp, name)
const cleanup = () => rmSync(tmp, { recursive: true, force: true })
process.once('exit', cleanup)
const probe = process.argv[3] ? resolve(process.argv[3]) : path(process.platform === 'win32' ? 'tlscheck.exe' : 'tlscheck')

// Keep fixture capabilities, generated files and the compiler database out of
// the product workspace. Only the pinned HTTP dependency is needed here.
function buildProbe() {
  const src = import.meta.dirname
  mkdirSync(path('transport'))
  for (const file of ['package.blood', 'src', 'openssl.c', 'check']) {
    cpSync(join(src, file), path('transport/' + file), { recursive: true })
  }
  if (process.platform !== 'linux') cpSync(join(src, '.openssl'), path('transport/.openssl'), { recursive: true })
  const lock = readFileSync(join(src, '..', 'package.lock'), 'utf8').replaceAll('\r\n', '\n')
  const deps = lock.match(/^    LockedDep \{\n      name: "(?:http|schedule|tls|tls\.io)"[\s\S]*?^    \}$/gm)
  assert.equal(deps?.length, 4, 'expected the pinned HTTP dependency tree')
  writeFileSync(path('package.lock'), 'Lock {\n  deps: [\n' + deps.join('\n') + '\n  ]\n}\n')
  writeFileSync(path('workspace.blood'), 'Workspace { members: ["transport", "transport/check"], toolchain: "0.0.20" }\n')
  mkdirSync(path('.blood'))
  execFileSync('blood', ['build', 'tlscheck.main', '--dev', '-o', probe], {
    cwd: tmp, stdio: 'inherit', env: { ...process.env, BLOOD_JOBS: '1', BLOOD_DB: path('.blood/fixture') },
  })
}

const openssl = (...args) => execFileSync('openssl', args, { cwd: tmp, stdio: 'pipe', timeout: 15_000 })

function certificates() {
  writeFileSync(path('root.cnf'), `[req]
distinguished_name = dn
prompt = no
x509_extensions = ca
[dn]
CN = Loopback fixture root
[ca]
basicConstraints = critical,CA:true
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
`)
  const constraints = `basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
`
  writeFileSync(path('leaf.cnf'), constraints + 'subjectAltName = DNS:relay.test,IP:127.0.0.1,IP:::1\n')
  writeFileSync(path('cn-only.cnf'), constraints)
  for (const name of ['root', 'other']) {
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-x509', '-days', '1', '-config', 'root.cnf',
      '-subj', '/CN=Loopback fixture ' + name, '-keyout', name + '.key', '-out', name + '.pem')
  }
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=relay.test',
    '-keyout', 'leaf.key', '-out', 'leaf.csr')
  for (const [name, serial] of [['leaf', '3'], ['cn-only', '4']]) {
    openssl('x509', '-req', '-in', 'leaf.csr', '-CA', 'root.pem', '-CAkey', 'root.key',
      '-set_serial', serial, '-days', '1', '-extfile', name + '.cnf', '-out', name + '.pem')
  }
  for (const name of ['root', 'leaf']) {
    writeFileSync(path(name + '.der'), new X509Certificate(readFileSync(path(name + '.pem'))).raw)
  }
  return { key: readFileSync(path('leaf.key')), cert: readFileSync(path('leaf.pem')), ALPNProtocols: ['http/1.1'] }
}

const ok = 'HTTP/1.1 200 OK\r\n'
const responses = {
  chunked: ok + 'Transfer-Encoding: chunked\r\n\r\n1\r\no\r\n1\r\nk\r\n0\r\n\r\n',
  chunksize: ok + 'Transfer-Encoding: chunked\r\n\r\n11\r\n12345678901234567\r\n0\r\n\r\n',
  truncated: ok + 'Transfer-Encoding: chunked\r\n\r\n2\r\nok\r\n',
  short: ok + 'Content-Length: 3\r\n\r\nok',
  oversize: ok + 'Content-Length: 17\r\n\r\n',
  until: ok + 'Connection: close\r\n\r\nok',
  redirect: 'HTTP/1.1 302 Found\r\nLocation: /not-followed\r\nContent-Length: 0\r\n\r\n',
  refused: 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n',
}

// Exercise a coalesced upgrade, a fragmented text frame, a Ping in the middle,
// further messages across TLS records and a normal two-way Close.
function upgrade(socket, head, replies, holdClose) {
  const key = /Sec-WebSocket-Key: ([^\r]+)/i.exec(head)[1]
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  socket.write(Buffer.concat([
    Buffer.from('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n'),
    Buffer.from('\x01\x03wel\x89\x01p\x80\x04come\x81\x05ready', 'latin1'),
  ]))
  let bytes = Buffer.alloc(0)
  socket.on('data', data => {
    bytes = Buffer.concat([bytes, data])
    while (bytes.length >= 6) {
      const op = bytes[0] & 15
      const len = bytes[1] & 127
      assert.ok(bytes[1] & 128, 'client frame must be masked')
      assert.ok(len < 126)
      if (bytes.length < 6 + len) break
      const payload = bytes.subarray(6, 6 + len)
      for (let i = 0; i < len; ++i) payload[i] ^= bytes[2 + i % 4]
      bytes = bytes.subarray(6 + len)
      replies.push([op, op === 8 ? payload.readUInt16BE() : payload.toString()])
      if (op === 1 && payload.toString() === 'hello') {
        const frame = Buffer.alloc(10)
        frame.set([0x81, 127])
        frame.writeBigUInt64BE(70_000n, 2)
        socket.write(Buffer.concat([frame, Buffer.from('abc' + 'x'.repeat(69_994) + 'xyz'), Buffer.from('\x81\x04next', 'latin1')]))
      } else if (op === 1) socket.write(Buffer.from([0x88, 2, 3, 232]))
      else if (op === 8 && !holdClose) socket.end()
    }
  })
}

async function check(options, mode) {
  const replies = []
  const requests = []
  const sockets = new Set()
  let connections = 0
  const server = createServer({ ...options, minVersion: 'TLSv1.2', maxVersion: mode === 'tls12' ? 'TLSv1.2' : 'TLSv1.3' }, socket => {
    socket.on('error', () => {})
    if (mode === 'upload') {
      socket.pause()
      setTimeout(() => socket.resume(), 45)
    }
    let text = ''
    let received = 0
    socket.on('data', function read(bytes) {
      if (mode === 'upload' && text.includes('\r\n\r\n')) {
        assert.ok(bytes.equals(Buffer.alloc(bytes.length)))
        received += bytes.length
      } else {
        text += bytes.toString()
        if (mode === 'upload' && text.includes('\r\n\r\n')) {
          const end = text.indexOf('\r\n\r\n') + 4
          received = text.length - end
          assert.equal(text.slice(end), '\0'.repeat(received))
          text = text.slice(0, end)
        }
      }
      if (mode === 'upload' && received < 4_194_304) return
      if (mode === 'upload') {
        assert.equal(received, 4_194_304)
        assert.match(text, /\r\ncontent-length: 4194304\r\n/i)
      }
      if (!text.includes('\r\n\r\n') || (mode === 'post' && !text.endsWith('{"hello":"world"}'))) return
      socket.off('data', read)
      requests.push(text)
      assert.equal(socket.alpnProtocol, 'http/1.1')
      assert.equal(socket.servername || '', ['ip', 'ipv6'].includes(mode) ? '' : 'relay.test')
      if (mode === 'ws' || mode === 'ws-timeout') return upgrade(socket, text, replies, mode === 'ws-timeout')
      if (mode === 'stalled') return
      if (mode === 'abrupt') return socket.write(responses.until, () => socket.destroy())
      const response = responses[mode] || 'HTTP/1.1 100 Continue\r\n\r\n' + ok + 'Content-Length: 2\r\n\r\nok'
      socket.write(response.slice(0, 9))
      socket.end(response.slice(9))
    })
  })
  server.on('connection', socket => {
    connections += 1
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const root = ['der', 'denied', 'denied-root'].includes(mode) ? 'root.der' : mode === 'untrusted' ? 'other.pem' : 'root.pem'
    await promisify(execFile)(probe, [mode, String(server.address().port), path(root), path('leaf.der')], { timeout: 9000 })
    assert.equal(connections, 1, 'one TLS attempt without retries or fallback')
    const rejected = ['mismatch', 'wrong-ip', 'cn-only', 'untrusted', 'denied', 'denied-root', 'tls12']
    assert.equal(requests.length, rejected.includes(mode) ? 0 : 1, mode)
    if (mode === 'post') {
      assert.match(requests[0], /^POST \/post HTTP\/1.1\r\n/i)
      assert.match(requests[0], /\r\nX-Check: yes\r\n/i)
      assert.match(requests[0], /\r\nContent-Type: application\/json\r\n/i)
    }
    if (mode === 'ws') assert.deepEqual(replies, [[10, 'p'], [1, 'hello'], [1, 'done'], [8, 1000]])
    if (mode === 'ws-timeout') assert.deepEqual(replies, [[10, 'p'], [8, 1000]])
    console.log('passed', mode)
  } finally {
    for (const socket of sockets) socket.destroy()
    server.close()
  }
}

try {
  if (!process.argv[3]) buildProbe()
  const options = certificates()
  await check({ ...options, cert: readFileSync(path('cn-only.pem')) }, 'cn-only')
  for (const mode of ['sized', 'post', 'upload', 'chunked', 'until', 'der', 'ip', 'ipv6', 'mismatch', 'wrong-ip',
    'untrusted', 'denied', 'denied-root', 'tls12', 'short', 'oversize', 'chunksize', 'truncated', 'abrupt', 'stalled',
    'redirect', 'refused', 'ws', 'ws-timeout']) {
    await check(options, mode)
  }
} finally {
  cleanup()
  process.off('exit', cleanup)
}
