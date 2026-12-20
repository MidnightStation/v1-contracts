// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Midnight Station
//
// legacy/drop.compact: the first drop contract. It behaves as src/drop.compact does, except that
// the whole mint price goes to the payout address.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, deploy, hex, fill32, rand32, padded, sum, CURRENCY, T0, sends, inputs, refused } from './helpers.mjs'
import { buildAllowlist } from './allowlist.mjs'

const mod = await load('legacy-drop')
const pure = mod.pureCircuits

const OWNER_SK = fill32(0x0a), REVEAL_SK = fill32(0x0e), PAYOUT = fill32(0xc3)
const ALICE = fill32(0xa1), BOB = fill32(0xb2)
const ALICE_SECRET = fill32(0x51), OTHER_SECRET = fill32(0x53)
const MONEY = hex(CURRENCY)
const DAY = 86_400, PRICE = 5_000_000n

const allowlist = buildAllowlist(pure, [{ key: pure.allow_key(ALICE_SECRET), allowance: 1 }])

const drop = ({ supply = 500n, shielded = false } = {}) => deploy(mod, [
  'Example Collection', padded('EXMPL', 10), shielded, pure.owner_key(OWNER_SK), pure.reveal_key(REVEAL_SK), CURRENCY, PAYOUT,
  supply, fill32(0x77), 'ipfs://collection',
  padded('Item', 32), padded('Not revealed yet.', 256), padded('ipfs://blank', 256), padded('image/png', 32)])

const update = (c, change, sk = OWNER_SK) =>
  c.call('update', sk, pure.owner_key(OWNER_SK), pure.reveal_key(REVEAL_SK), { ...c.ledger().settings, ...change }, 'ipfs://collection')

/** An open drop: a free allowlist phase from T0, the public phase at PRICE from T0 + one day. */
async function openDrop(o = {}) {
  const c = await drop(o)
  await update(c, {
    open: true, wl_root: allowlist.root, wl_start: BigInt(T0), wl_end: 0n, wl_price: 0n, wl_total: 0n,
    pub_open: true, pub_start: BigInt(T0 + DAY), pub_price: PRICE, pub_limit: 0n, ends_at: 0n,
  })
  return c
}

test('a public mint takes in exactly the price and pays all of it to the payout address', async () => {
  const c = await openDrop(); c.at(T0 + DAY)
  const r = await c.call('mint', 5n, ALICE)
  assert.deepEqual(inputs(r.effects), [{ color: MONEY, amount: PRICE }])
  const paid = sends(r.effects).filter((s) => s.color === MONEY)
  assert.deepEqual(paid, [{ color: MONEY, to: hex(PAYOUT), amount: PRICE }])
  const item = sends(r.effects).filter((s) => s.color !== MONEY)
  assert.equal(item.length, 1)
  assert.equal(item[0].to, hex(ALICE))
  assert.equal(sum(item.map((s) => s.amount)), 1n)
})

test('an allowlist entry opens only with its own secret, and only as often as its allowance', async () => {
  const c = await openDrop()
  const p = allowlist.proofOf(pure.allow_key(ALICE_SECRET))
  await refused(() => c.call('mint_allow', 1n, OTHER_SECRET, BOB, p.allowance, p.path))
  const r = await c.call('mint_allow', 1n, ALICE_SECRET, ALICE, p.allowance, p.path)
  assert.deepEqual(inputs(r.effects), [], 'a free mint moves no money')
  await refused(() => c.call('mint_allow', 2n, ALICE_SECRET, ALICE, p.allowance, p.path), /mint limit reached/)
})

test('nothing mints while the mint is closed, before the public phase, twice, or beyond the supply', async () => {
  const closed = await drop()
  await refused(() => closed.call('mint', 0n, ALICE), /mint is closed/)
  const c = await openDrop({ supply: 3n })
  await refused(() => c.call('mint', 0n, ALICE), /not started/)
  c.at(T0 + DAY)
  await refused(() => c.call('mint', 3n, ALICE), /no such token/)
  await c.call('mint', 2n, ALICE)
  await refused(() => c.call('mint', 2n, BOB), /already minted/)
})

test('a shielded collection mints a shielded coin and refuses the public circuit', async () => {
  const c = await openDrop({ shielded: true }); c.at(T0 + DAY)
  await refused(() => c.call('mint', 1n, ALICE), /shielded collection/)
  const r = await c.call('mint_shielded', 1n, ALICE, rand32())
  assert.deepEqual(inputs(r.effects), [{ color: MONEY, amount: PRICE }])
  assert.equal(r.zswap.outputs.length, 1, 'one shielded coin: the item')
})

test('update needs the owner secret, and the revealer writes the record of a minted item once', async () => {
  const c = await openDrop(); c.at(T0 + DAY)
  await refused(() => update(c, { pub_price: 1n }, REVEAL_SK), /not owner/)
  const record = [padded('Item #1', 32), padded('An item.', 256), padded('ipfs://items/1.png', 256), padded('image/png', 32)]
  await refused(() => c.call('set_record', REVEAL_SK, 1n, ...record), /not minted/)
  await c.call('mint', 1n, ALICE)
  await c.call('set_record', REVEAL_SK, 1n, ...record)
  await refused(() => c.call('set_record', REVEAL_SK, 1n, ...record), /already revealed/)
})
