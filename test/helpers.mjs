// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Midnight Station
//
// Test helpers. The compiled circuits run in the Compact runtime's simulator: no proofs and no
// chain. The simulator records what a call asks the ledger to do (token receives, sends and
// mints) but holds no balances; the ledger enforces those.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import * as rt from '@midnight-ntwrk/compact-runtime'

export { rt }

const here = dirname(fileURLToPath(import.meta.url))
const BUILD = process.env.CONTRACTS_BUILD ?? resolve(here, '../build')

/** Loads the compiled contract `name` (run `npm run compile` first). */
export const load = (name) => import(pathToFileURL(resolve(BUILD, name, 'contract/index.js')).href)

export const hex = (bytes) => Buffer.from(bytes).toString('hex')
export const fill32 = (n) => new Uint8Array(32).fill(n)
export const rand32 = () => new Uint8Array(randomBytes(32))
export const ZERO32 = new Uint8Array(32)
/** `text` as UTF-8 in a zero-padded array of `length` bytes. */
export const padded = (text, length) => { const b = new Uint8Array(length); b.set(new TextEncoder().encode(text)); return b }
/** A dollar amount in the smallest unit of a 6-decimal currency. */
export const usd = (n) => BigInt(Math.round(n * 1e6))
export const sum = (xs) => xs.reduce((a, x) => a + x, 0n)

/** The token type prices are paid in. Any 32 bytes will do in the simulator. */
export const CURRENCY = fill32(0xcc)
/** The block time a freshly deployed test contract starts at (unix seconds). */
export const T0 = 1_800_000_000

/** Deploys the compiled module `mod` in the simulator with the constructor arguments `args`. */
export async function deploy(mod, args, { address = rt.dummyContractAddress() } = {}) {
  const contract = new mod.Contract({})
  const init = await contract.initialState(rt.createConstructorContext({}, '0'.repeat(64)), ...args)
  let state = init.currentContractState
  let now = T0
  /** Runs one circuit against the current state. Throws, leaving the state unchanged, when an assert fails. */
  const call = async (name, ...callArgs) => {
    const context = rt.createCircuitContext({
      circuitId: name,
      contractAddress: address,
      coinPublicKeyOrZswapState: '0'.repeat(64),
      contractState: state,
      privateState: {},
      time: now,
    })
    const result = await contract.circuits[name](context, ...callArgs)
    const cc = result.context.callContext
    state = cc.currentQueryContext.state
    return { effects: cc.currentQueryContext.effects, zswap: cc.currentZswapLocalState, trace: result.context.callProofDataTrace }
  }
  return {
    address,
    call,
    /** Sets the block time of the calls that follow. */
    at: (time) => { now = time },
    ledger: () => mod.ledger(state.data ?? state),
  }
}

/** The unshielded payments a call makes, as { color, to, amount }. */
export const sends = (effects) => [...effects.claimedUnshieldedSpends].map(([[tokenType, to], amount]) =>
  ({ color: tokenType.raw, to: to.address ?? to.raw ?? hex(to.bytes ?? []), amount }))
/** The unshielded tokens a call takes in, as { color, amount }. */
export const inputs = (effects) => [...effects.unshieldedInputs].map(([tokenType, amount]) => ({ color: tokenType.raw, amount }))
/** The unshielded tokens a call sends out, as { color, amount }. */
export const outputs = (effects) => [...effects.unshieldedOutputs].map(([tokenType, amount]) => ({ color: tokenType.raw, amount }))

/** Every byte string a call makes public (its transcript), as one hex string. */
export function publicHex(result) {
  const found = []
  const walk = (v) => {
    if (v instanceof Uint8Array) found.push(hex(v))
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  walk(result.trace.map((t) => t.publicTranscript ?? t))
  return found.join('|')
}

/** JSON with bigints, bytes, maps and sets made comparable. */
export const plain = (x) => JSON.stringify(x, (k, v) =>
  typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? hex(v) : v instanceof Map || v instanceof Set ? [...v] : v)

/** True when `fn` runs without throwing. */
export async function passes(fn) {
  try { await fn(); return true } catch { return false }
}

/** Asserts that `fn` is refused, and (when `pattern` is given) with a message that matches it. */
export async function refused(fn, pattern, what = 'the call') {
  let message = null
  try { await fn() } catch (e) { message = String(e?.message ?? e) }
  assert.notEqual(message, null, `${what} should be refused, but it passed`)
  if (pattern) assert.match(message, pattern, what)
}
