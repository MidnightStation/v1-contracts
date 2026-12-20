// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Midnight Station
//
// drop.compact. Every call is made directly against the contract, as any caller could make it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, deploy, hex, fill32, rand32, padded, sum, CURRENCY, T0, ZERO32, sends, inputs, outputs, plain, refused } from './helpers.mjs'
import { buildAllowlist } from './allowlist.mjs'

const mod = await load('drop')
const pure = mod.pureCircuits

const OWNER_SK = fill32(0x0a), REVEAL_SK = fill32(0x0e)
const PAYOUT = fill32(0xc3), PLATFORM = fill32(0xf0)
const ALICE = fill32(0xa1), BOB = fill32(0xb2), MALLORY = fill32(0x66)
const ALICE_SECRET = fill32(0x51), BOB_SECRET = fill32(0x52), MALLORY_SECRET = fill32(0x53)
const MONEY = hex(CURRENCY)
const DAY = 86_400

const allowlist = buildAllowlist(pure, [
  { key: pure.allow_key(ALICE_SECRET), allowance: 2 },
  { key: pure.allow_key(BOB_SECRET), allowance: 1 },
])
const proofOf = (secret) => allowlist.proofOf(pure.allow_key(secret))

/** A newly deployed drop: closed, no phases. */
const drop = ({ bps = 1000n, supply = 1500n, shielded = false } = {}) => deploy(mod, [
  'Example Collection', padded('EXMPL', 10), shielded, pure.owner_key(OWNER_SK), pure.reveal_key(REVEAL_SK), CURRENCY, PAYOUT,
  bps, PLATFORM, supply, fill32(0x77), 'ipfs://collection',
  padded('Item', 32), padded('Not revealed yet.', 256), padded('ipfs://blank', 256), padded('image/png', 32)])

const update = (c, change, sk = OWNER_SK) =>
  c.call('update', sk, pure.owner_key(OWNER_SK), pure.reveal_key(REVEAL_SK), { ...c.ledger().settings, ...change }, 'ipfs://collection')

/** An open drop: a free allowlist phase from T0, the public phase at `price` from T0 + one day. */
async function openDrop(o = {}) {
  const c = await drop(o)
  await update(c, {
    open: true, wl_root: allowlist.root, wl_start: BigInt(T0), wl_end: 0n, wl_price: 0n, wl_total: 0n,
    pub_open: true, pub_start: BigInt(T0 + DAY), pub_price: o.price ?? 5_000_000n, pub_limit: 0n, ends_at: 0n,
  })
  return c
}
const platformShare = (price, bps) => (price * bps) / 10000n

// ── Payment ──────────────────────────────────────────────────────────────────────────────────

test('a public mint takes in exactly the price and pays all of it out: the share to the platform, the rest to the payout address', async () => {
  const cases = [[5_000_000n, 1000n], [1n, 1000n], [9n, 1000n], [9_999n, 500n], [10_001n, 1n], [(1n << 64n) - 1n, 1000n], [20_000_000n, 0n]]
  for (const [price, bps] of cases) {
    const c = await openDrop({ price, bps }); c.at(T0 + DAY)
    const share = platformShare(price, bps)
    const r = await c.call('mint', 5n, ALICE, share)
    assert.deepEqual(inputs(r.effects), [{ color: MONEY, amount: price }])
    assert.equal(sum(outputs(r.effects).filter((o) => o.color === MONEY).map((o) => o.amount)), price, 'what leaves is what came in')
    const paid = sends(r.effects).filter((s) => s.color === MONEY)
    assert.equal(sum(paid.filter((s) => s.to === hex(PLATFORM)).map((s) => s.amount)), share)
    assert.equal(sum(paid.filter((s) => s.to === hex(PAYOUT)).map((s) => s.amount)), price - share)
    assert.equal(paid.filter((s) => s.to !== hex(PLATFORM) && s.to !== hex(PAYOUT)).length, 0, 'no third address is paid')
  }
})

test('exactly one value of `share` is accepted', async () => {
  for (const [price, bps] of [[5_000_000n, 1000n], [9n, 1000n], [9_999n, 500n], [1n, 1000n]]) {
    const good = platformShare(price, bps)
    for (const bad of [good + 1n, good - 1n, 0n, price, (1n << 64n) - 1n].filter((x) => x !== good && x >= 0n)) {
      const c = await openDrop({ price, bps }); c.at(T0 + DAY)
      await refused(() => c.call('mint', 5n, ALICE, bad), /wrong platform share/)
    }
  }
})

test('a free allowlist mint moves no money and accepts no share but 0', async () => {
  const c = await openDrop()
  const p = proofOf(ALICE_SECRET)
  await refused(() => c.call('mint_allow', 1n, ALICE_SECRET, ALICE, p.allowance, p.path, 1n), /wrong platform share/)
  const r = await c.call('mint_allow', 1n, ALICE_SECRET, ALICE, p.allowance, p.path, 0n)
  assert.deepEqual(inputs(r.effects), [])
  assert.deepEqual(outputs(r.effects), [])
  assert.equal(sends(r.effects).filter((s) => s.color === MONEY).length, 0)
})

test('a mint creates exactly one unit of the item it names and sends it to the address named', async () => {
  const c = await openDrop(); c.at(T0 + DAY)
  const r = await c.call('mint', 7n, BOB, 500_000n)
  // A mint is recorded under the item's domain; the ledger derives the colour from it and the contract address.
  assert.equal(plain([...r.effects.unshieldedMints]), plain([[hex(pure.item_domain(7n)), 1n]]))
  const item = sends(r.effects).filter((s) => s.color !== MONEY)
  assert.equal(item.length, 1)
  assert.equal(item[0].amount, 1n)
  assert.equal(item[0].to, hex(BOB))
})

// ── Allowlist ────────────────────────────────────────────────────────────────────────────────

test('an allowlist entry opens only with its own secret, its own allowance and its own path', async () => {
  const c = await openDrop()
  const a = proofOf(ALICE_SECRET), b = proofOf(BOB_SECRET)
  const attempts = {
    'a secret that is not on the list': () => c.call('mint_allow', 1n, MALLORY_SECRET, MALLORY, a.allowance, a.path, 0n),
    "one entry's secret with another entry's path": () => c.call('mint_allow', 1n, BOB_SECRET, BOB, a.allowance, a.path, 0n),
    'a larger allowance than the entry has': () => c.call('mint_allow', 1n, BOB_SECRET, BOB, 9n, b.path, 0n),
    "an entry's public key (allow_key) in place of its secret": () => c.call('mint_allow', 1n, pure.allow_key(ALICE_SECRET), MALLORY, a.allowance, a.path, 0n),
    'an allowance of 0': () => c.call('mint_allow', 1n, BOB_SECRET, BOB, 0n, b.path, 0n),
  }
  for (const [what, attempt] of Object.entries(attempts)) await refused(attempt, undefined, what)
})

test('an allowlist entry is used up after its allowance, wherever its mints go', async () => {
  const c = await openDrop()
  const a = proofOf(ALICE_SECRET), b = proofOf(BOB_SECRET)
  await c.call('mint_allow', 1n, ALICE_SECRET, ALICE, 2n, a.path, 0n)
  await c.call('mint_allow', 2n, ALICE_SECRET, BOB, 2n, a.path, 0n) // the holder of the secret chooses the destination
  await refused(() => c.call('mint_allow', 3n, ALICE_SECRET, ALICE, 2n, a.path, 0n), /mint limit reached/)
  await c.call('mint_allow', 3n, BOB_SECRET, BOB, 1n, b.path, 0n)
  await refused(() => c.call('mint_allow', 4n, BOB_SECRET, BOB, 1n, b.path, 0n), /mint limit reached/)
  assert.equal(c.ledger().wl_minted, 3n)
})

// ── Supply and timing ────────────────────────────────────────────────────────────────────────

test('nothing mints while the mint is closed, before a phase starts, after the mint ends, or beyond the supply', async () => {
  const closed = await drop()
  await refused(() => closed.call('mint', 0n, ALICE, 0n), /mint is closed/)

  const c = await openDrop({ supply: 3n })
  const a = proofOf(ALICE_SECRET)
  c.at(T0 - 1)
  await refused(() => c.call('mint_allow', 0n, ALICE_SECRET, ALICE, 2n, a.path, 0n), /not started/)
  c.at(T0 + DAY - 1)
  await refused(() => c.call('mint', 0n, ALICE, 500_000n), /not started/)
  c.at(T0 + DAY)
  await refused(() => c.call('mint', 3n, ALICE, 500_000n), /no such token/)
  await refused(() => c.call('mint', (1n << 32n) - 1n, ALICE, 500_000n), /no such token/)
  await c.call('mint', 2n, ALICE, 500_000n)
  await refused(() => c.call('mint', 2n, BOB, 500_000n), /already minted/)
  await refused(() => c.call('mint_allow', 2n, ALICE_SECRET, ALICE, 2n, a.path, 0n), /already minted/)
  await update(c, { ends_at: BigInt(T0 + DAY + 3600) })
  c.at(T0 + DAY + 3600)
  await refused(() => c.call('mint', 1n, ALICE, 500_000n), /mint ended/)
  assert.equal(c.ledger().minted, 1n)
})

test('the public phase opens early only once the stated number of allowlist mints has been made', async () => {
  const c = await openDrop()
  await update(c, { wl_total: 3n })
  const a = proofOf(ALICE_SECRET), b = proofOf(BOB_SECRET)
  await c.call('mint_allow', 1n, ALICE_SECRET, ALICE, 2n, a.path, 0n)
  await c.call('mint_allow', 2n, ALICE_SECRET, ALICE, 2n, a.path, 0n)
  await refused(() => c.call('mint', 9n, BOB, 500_000n), /not started/)
  await c.call('mint_allow', 3n, BOB_SECRET, BOB, 1n, b.path, 0n)
  await c.call('mint', 9n, BOB, 500_000n)
})

test('the public-phase limit counts mints per recipient address', async () => {
  const c = await openDrop(); c.at(T0 + DAY)
  await update(c, { pub_limit: 2n })
  await c.call('mint', 1n, ALICE, 500_000n)
  await c.call('mint', 2n, ALICE, 500_000n)
  await refused(() => c.call('mint', 3n, ALICE, 500_000n), /mint limit reached/)
  await c.call('mint', 3n, BOB, 500_000n)
})

test('a public collection refuses the shielded circuits, and a shielded collection the public ones', async () => {
  const c = await openDrop(); c.at(T0 + DAY)
  await refused(() => c.call('mint_shielded', 1n, ALICE, rand32(), 500_000n), /public collection/)
  const s = await openDrop({ shielded: true }); s.at(T0 + DAY)
  await refused(() => s.call('mint', 1n, ALICE, 500_000n), /shielded collection/)
  const r = await s.call('mint_shielded', 1n, ALICE, rand32(), 500_000n)
  assert.deepEqual(inputs(r.effects), [{ color: MONEY, amount: 5_000_000n }])
  assert.equal(r.zswap.outputs.length, 1, 'one shielded coin: the item')
})

// ── Owner and revealer ───────────────────────────────────────────────────────────────────────

test('update needs the owner secret', async () => {
  const c = await openDrop()
  for (const sk of [REVEAL_SK, pure.owner_key(OWNER_SK), rand32(), ZERO32]) {
    await refused(() => update(c, { pub_price: 1n, payout: MALLORY }, sk), /not owner/)
  }
  assert.equal(hex(c.ledger().settings.payout), hex(PAYOUT))
})

test('no update reaches the platform share or its address, and the supply never grows', async () => {
  const c = await openDrop()
  await update(c, { payout: fill32(0xc9), pub_price: 7_000_000n })
  assert.equal(c.ledger().platform.bps, 1000n)
  assert.equal(hex(c.ledger().platform.recipient), hex(PLATFORM))
  await refused(() => update(c, { max_supply: 1501n }), /supply may only shrink/)
})

test('a drop cannot be deployed with a platform share above the cap', async () => {
  await refused(() => drop({ bps: 1001n }), /platform share above cap/)
})

test('the revealer writes the record of a minted item, once; the owner may correct it until the collection is frozen', async () => {
  const c = await openDrop(); c.at(T0 + DAY)
  const record = [padded('Item #1', 32), padded('An item.', 256), padded('ipfs://items/1.png', 256), padded('image/png', 32)]
  await refused(() => c.call('set_record', REVEAL_SK, 1n, ...record), /not minted/)
  await c.call('mint', 1n, ALICE, 500_000n)
  await refused(() => c.call('set_record', rand32(), 1n, ...record), /not allowed/)
  await c.call('set_record', REVEAL_SK, 1n, ...record)
  await refused(() => c.call('set_record', REVEAL_SK, 1n, ...record), /already revealed/)
  await c.call('set_record', OWNER_SK, 1n, padded('Item #1 (corrected)', 32), record[1], record[2], record[3])
  await update(c, { meta_frozen: true })
  await refused(() => c.call('set_record', OWNER_SK, 1n, ...record), /collection is frozen/)
  await refused(() => update(c, { meta_frozen: false }), /collection is frozen/)
})
