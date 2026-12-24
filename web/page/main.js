import { Host } from "./host.js"
const host = new Host(document.querySelector("#screen"), document.querySelector("#keys"), document.querySelector("#mirror"))
const { instance } = await WebAssembly.instantiateStreaming(fetch("/app.wasm"), { env: host.imports() })
const w = instance.exports
host.memory = w.memory
w.__wasm_call_ctors()
globalThis.t3host = host
const app = w.t3_web_open(host.w, host.h)
host.turn = () => w.t3_web_turn(app)
host.onstop = (e) => { console.error(e); const at = w.__blood_last_trap_ptr?.(); if (at) console.error(host.string(at, 300)) }
host.run()
