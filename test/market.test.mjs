// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Midnight Station
//
// market.compact. Every call is made directly against the contract, as any caller could make it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, deploy, hex, fill32, rand32, usd, sum, CURRENCY, T0, ZERO32, sends, inputs, refused } from './helpers.mjs'

const mod = await load('market')
const pure = mod.pureCircuits

const ADMIN_SK = fill32(0x0a), PLATFORM = fill32(0xf0), NEW_PLATFORM = fill32(0xf1), CREATOR = fill32(0xc1)
const ALICE = fill32(0xa1), BOB = fill32(0xb2), MALLORY = fill32(0x66)
const ALICE_KEY = fill32(0xe1), BOB_KEY = fill32(0xe2)
const PUBLIC = fill32(0x11), SHIELDED = fill32(0x22) // two collection contracts on the register
const SECRET = fill32(0x5e)
const MONEY = hex(CURRENCY)
const FEE_BPS = 100n, ROYALTY_BPS = 400n

/** The smallest fee or royalty the contract accepts: ceil(price × bps / 10,000). */
const atLeast = (price, bps) => (price * bps + 9999n) / 10000n
const colourOf = (collection, token) => pure.item_colour(collection, pure.item_domain(BigInt(token)))

async function market() {
  const c = await deploy(mod, [pure.admin_key(ADMIN_SK), PLATFORM, CURRENCY, FEE_BPS])
  await c.call('set_collection', ADMIN_SK, PUBLIC, false, ROYALTY_BPS, CREATOR, true)
  await c.call('set_collection', ADMIN_SK, SHIELDED, true, ROYALTY_BPS, CREATOR, true)
  return c
}

/** list(collection, domain, price, fee, royalty, seller_payout, return_to, cancel_hash, expires) */
const list = (c, token, price, o = {}) => c.call('list', PUBLIC, pure.item_domain(BigInt(token)), price,
  o.fee ?? atLeast(price, FEE_BPS), o.royalty ?? atLeast(price, ROYALTY_BPS), o.seller ?? ALICE, o.returnTo ?? ALICE,
  pure.cancel_key(o.secret ?? SECRET), o.expires ?? 0n)

/** list_shielded(collection, domain, coin, price, fee, royalty, seller_payout, return_commitment, expires) */
const listShielded = (c, token, price, o = {}) => c.call('list_shielded', SHIELDED, pure.item_domain(BigInt(token)),
  o.coin ?? { nonce: rand32(), color: colourOf(SHIELDED, token), value: 1n }, price,
  atLeast(price, FEE_BPS), atLeast(price, ROYALTY_BPS), o.seller ?? ALICE,
  pure.return_commit(o.returnKey ?? ALICE_KEY, o.secret ?? SECRET), o.expires ?? 0n)

// ── Payment ──────────────────────────────────────────────────────────────────────────────────

test('a purchase takes in exactly the price and pays all of it out: fee, royalty, and the rest to the seller', async () => {
  for (const price of [usd(25), 2n, 101n, 9_999n, (1n << 64n) - 1n]) {
    const c = await market()
    await list(c, 1, price)
    const r = await c.call('buy', colourOf(PUBLIC, 1), BOB)
    const fee = atLeast(price, FEE_BPS), royalty = atLeast(price, ROYALTY_BPS)
    assert.deepEqual(inputs(r.effects), [{ color: MONEY, amount: price }])
    const paid = sends(r.effects)
    const to = (who) => sum(paid.filter((s) => s.color === MONEY && s.to === hex(who)).map((s) => s.amount))
    assert.equal(to(PLATFORM), fee)
    assert.equal(to(CREATOR), royalty)
    assert.equal(to(ALICE), price - fee - royalty)
    assert.equal(sum(paid.filter((s) => s.color === MONEY).map((s) => s.amount)), price, 'money out = money in')
    assert.deepEqual(paid.filter((s) => s.color !== MONEY), [{ color: hex(colourOf(PUBLIC, 1)), to: hex(BOB), amount: 1n }])
    const sale = c.ledger().sales.lookup(colourOf(PUBLIC, 1))
    assert.equal(sale.price, price)
    assert.equal(sale.count, 1n)
  }
})

test('a shielded purchase pays out the same way and sends the item to the coin key the buyer names', async () => {
  const c = await market()
  const price = usd(25), colour = colourOf(SHIELDED, 4)
  await listShielded(c, 4, price)
  const r = await c.call('buy_shielded', colour, { bytes: BOB_KEY })
  assert.deepEqual(inputs(r.effects), [{ color: MONEY, amount: price }])
  assert.equal(sum(sends(r.effects).filter((s) => s.color === MONEY).map((s) => s.amount)), price)
  assert.equal(r.zswap.outputs.length, 1)
  assert.equal(hex(r.zswap.outputs[0].recipient.left.bytes), hex(BOB_KEY))
  assert.equal(c.ledger().listings.member(colour), false)
})

test('a listing cannot under-state the fee or the royalty, and fee + royalty never exceed the price', async () => {
  const c = await market()
  const price = usd(25), fee = atLeast(price, FEE_BPS), royalty = atLeast(price, ROYALTY_BPS)
  await refused(() => list(c, 1, price, { fee: fee - 1n }), /fee too low/)
  await refused(() => list(c, 1, price, { royalty: royalty - 1n }), /royalty too low/)
  await refused(() => list(c, 1, price, { fee: price, royalty }), /fees exceed price/)
  await refused(() => list(c, 1, 0n, { fee: 0n, royalty: 0n }), /zero price/)
  await refused(() => list(c, 1, 1n), /fees exceed price/) // the smallest price that lists is 2 units
  await list(c, 1, 2n)
})

test('nothing leaves the contract without a listing', async () => {
  const c = await market()
  const unlisted = colourOf(PUBLIC, 7)
  const attempts = [
    () => c.call('buy', unlisted, MALLORY),
    () => c.call('cancel', unlisted, rand32()),
    () => c.call('cancel', unlisted, ZERO32),
    () => c.call('buy_shielded', unlisted, { bytes: MALLORY }),
    () => c.call('cancel_shielded', unlisted, { bytes: MALLORY }, rand32()),
    () => c.call('buy', CURRENCY, MALLORY),
    () => c.call('cancel', CURRENCY, rand32()),
  ]
  for (const attempt of attempts) await refused(attempt)
})

test('only a registered collection can be listed, as its own kind, and a listing takes in the item it names', async () => {
  const c = await market()
  const price = usd(1), fee = atLeast(price, FEE_BPS), royalty = atLeast(price, ROYALTY_BPS)
  const unregistered = fill32(0x99)
  await refused(() => c.call('list', unregistered, pure.item_domain(1n), price, fee, royalty, ALICE, ALICE, pure.cancel_key(SECRET), 0n))
  await refused(() => c.call('list', SHIELDED, pure.item_domain(1n), price, fee, royalty, ALICE, ALICE, pure.cancel_key(SECRET), 0n), /shielded collection/)
  // a coin of another collection, or more than one unit, offered as an item of the shielded collection
  await refused(() => listShielded(c, 1, price, { coin: { nonce: rand32(), color: colourOf(PUBLIC, 1), value: 1n } }), /wrong coin/)
  await refused(() => listShielded(c, 1, price, { coin: { nonce: rand32(), color: colourOf(SHIELDED, 1), value: 2n } }), /wrong coin value/)
  const r = await list(c, 1, price)
  assert.deepEqual(inputs(r.effects), [{ color: hex(colourOf(PUBLIC, 1)), amount: 1n }])
})

// ── Cancelling, and one use only ─────────────────────────────────────────────────────────────

test('a public listing is cancelled by its secret, by the admin, or by anyone once expired; the item always goes to the address the seller fixed', async () => {
  const cases = [['the seller', SECRET, T0], ['the admin', ADMIN_SK, T0], ['anyone, once expired', rand32(), T0 + 100]]
  for (const [who, secret, time] of cases) {
    const c = await market()
    const colour = colourOf(PUBLIC, 1)
    await list(c, 1, usd(25), { returnTo: ALICE, expires: BigInt(T0 + 100) })
    await refused(() => c.call('cancel', colour, rand32()), /wrong secret/)
    await refused(() => c.call('cancel', colour, pure.cancel_key(SECRET)), /wrong secret/) // the hash on chain is not the secret
    c.at(time)
    const r = await c.call('cancel', colour, secret)
    assert.deepEqual(sends(r.effects), [{ color: hex(colour), to: hex(ALICE), amount: 1n }], who)
    assert.deepEqual(inputs(r.effects), [])
  }
})

test('a listing is used once', async () => {
  const c = await market()
  await list(c, 1, usd(25))
  await c.call('buy', colourOf(PUBLIC, 1), BOB)
  await refused(() => c.call('buy', colourOf(PUBLIC, 1), BOB))
  await refused(() => c.call('cancel', colourOf(PUBLIC, 1), SECRET))

  await list(c, 2, usd(25))
  await c.call('cancel', colourOf(PUBLIC, 2), SECRET)
  await refused(() => c.call('buy', colourOf(PUBLIC, 2), BOB))

  await list(c, 3, usd(25), { expires: BigInt(T0 + 100) })
  await refused(() => list(c, 3, usd(1)), /already listed/)
  c.at(T0 + 100)
  await refused(() => c.call('buy', colourOf(PUBLIC, 3), BOB), /listing expired/)
})

test('a shielded listing goes back only to the key its seller committed to, with the seller secret', async () => {
  const c = await market()
  const colour = colourOf(SHIELDED, 4)
  await listShielded(c, 4, usd(25), { returnKey: ALICE_KEY, secret: SECRET })
  await refused(() => c.call('cancel_shielded', colour, { bytes: MALLORY }, SECRET), /wrong destination or secret/)
  await refused(() => c.call('cancel_shielded', colour, { bytes: ALICE_KEY }, ADMIN_SK), /wrong destination or secret/)
  await refused(() => c.call('cancel', colour, ADMIN_SK), /shielded listing/)
  await refused(() => c.call('buy', colour, MALLORY), /shielded listing/)
  const r = await c.call('cancel_shielded', colour, { bytes: ALICE_KEY }, SECRET)
  assert.equal(r.zswap.outputs.length, 1)
  assert.equal(hex(r.zswap.outputs[0].recipient.left.bytes), hex(ALICE_KEY))
})

// ── Admin ────────────────────────────────────────────────────────────────────────────────────

test('admin circuits need the admin secret', async () => {
  const c = await market()
  for (const sk of [rand32(), pure.admin_key(ADMIN_SK), ZERO32]) {
    await refused(() => c.call('admin_set', sk, pure.admin_key(sk), MALLORY, 0n, CURRENCY, false), /not admin/)
    await refused(() => c.call('set_collection', sk, PUBLIC, false, 0n, MALLORY, true), /not admin/)
  }
})

test('the fee and royalty caps hold for the admin too, and a collection never changes kind', async () => {
  const c = await market()
  await refused(() => c.call('admin_set', ADMIN_SK, pure.admin_key(ADMIN_SK), PLATFORM, 251n, CURRENCY, false), /sale fee above cap/)
  await refused(() => c.call('set_collection', ADMIN_SK, PUBLIC, false, 1001n, CREATOR, true), /royalty above cap/)
  await refused(() => c.call('set_collection', ADMIN_SK, PUBLIC, true, ROYALTY_BPS, CREATOR, true), /kind is permanent/)
})

test('pausing stops listing and buying, never cancelling', async () => {
  const c = await market()
  await list(c, 1, usd(25))
  await c.call('admin_set', ADMIN_SK, pure.admin_key(ADMIN_SK), PLATFORM, FEE_BPS, CURRENCY, true)
  await refused(() => c.call('buy', colourOf(PUBLIC, 1), BOB), /paused/)
  await refused(() => list(c, 2, usd(25)), /paused/)
  await c.call('cancel', colourOf(PUBLIC, 1), SECRET)
})

test('a listing keeps the fee and royalty it was made with', async () => {
  const c = await market()
  const price = usd(25)
  await list(c, 1, price)
  await c.call('admin_set', ADMIN_SK, pure.admin_key(ADMIN_SK), NEW_PLATFORM, 250n, CURRENCY, false)
  const r = await c.call('buy', colourOf(PUBLIC, 1), BOB)
  const toNewRecipient = sum(sends(r.effects).filter((s) => s.color === MONEY && s.to === hex(NEW_PLATFORM)).map((s) => s.amount))
  assert.equal(toNewRecipient, atLeast(price, FEE_BPS), 'the amount fixed at listing; the fee address is read at the sale')
})
