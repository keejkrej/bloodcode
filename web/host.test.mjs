// The compiler-rt ABI supplied by the page. No browser, client or server is launched.
import test from "node:test"
import assert from "node:assert/strict"

test("the wasm32 division helper accepts signed i64 words and writes both unsigned result words", async () => {
  globalThis.document = { createElement: () => ({ getContext: () => ({}) }) }
  globalThis.matchMedia = () => ({ matches: false })
  try {
    const { Host } = await import("./page/host.js")
    const memory = new WebAssembly.Memory({ initial: 1 })
    const { __udivti3: divide } = Host.prototype.imports.call({ memory })
    const check = (low, high, byLow, byHigh, expectedLow, expectedHigh) => {
      divide(16, low, high, byLow, byHigh)
      const out = new DataView(memory.buffer)
      assert.equal(out.getBigUint64(16, true), expectedLow)
      assert.equal(out.getBigUint64(24, true), expectedHigh)
    }
    check(-1n, -1n, 1n, 0n, 0xffffffffffffffffn, 0xffffffffffffffffn)
    check(0n, 3n, 2n, 0n, 0x8000000000000000n, 1n)
    memory.grow(1)
    check(10n, 5n, 2n, 1n, 5n, 0n)
    check(1n, 0n, 0n, -1n, 0n, 0n)
    assert.throws(() => divide(16, 1n, 0n, 0n, 0n), RangeError)
  } finally { delete globalThis.document; delete globalThis.matchMedia }
})
