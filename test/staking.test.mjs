// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Midnight Station
//
// staking.compact. Every call is made directly against the contract, as any caller could make it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load, rt, deploy, hex, fill32, rand32, usd, CURRENCY, T0, ZERO32, sends, inputs, outputs, publicHex, plain, passes, refused } from './helpers.mjs'

const mod = await load('staking')
const pure = mod.pureCircuits

const COLLECTION = fill32(0x22) // the contract that minted the items
const SELF = rt.dummyContractAddress()
const SELF_BYTES = typeof SELF === 'string' ? new Uint8Array(Buffer.from(SELF, 'hex')) : (SELF.bytes ?? SELF)
const ALICE = fill32(0xa1), BOB = fill32(0xb2), MALLORY = fill32(0x66)
const ALICE_KEY = fill32(0xe1), BOB_KEY = fill32(0xe2), MALLORY_KEY = fill32(0xe6)
const MONEY = hex(CURRENCY)
const FIRST_REWARD = usd(1), MAX_REST = 3600n, SUPPLY = 500n

const colourOf = (token) => pure.item_colour(COLLECTION, BigInt(token))
const ticketColour = (token, since) => pure.ticket_colour(SELF_BYTES, colourOf(token), BigInt(since))
const ticket = (token, since, value = 1n) => ({ nonce: rand32(), color: ticketColour(token, since), value })

const staking = () => deploy(mod, [COLLECTION, SUPPLY, MAX_REST, CURRENCY, FIRST_REWARD])

/** stake(token, coin, since, ticket_to, ticket_nonce, by) */
const stake = (c, token, since, o = {}) => c.call('stake', BigInt(token),
  o.coin ?? { nonce: rand32(), color: colourOf(token), value: 1n }, BigInt(since),
  { bytes: o.ticketTo ?? ALICE_KEY }, rand32(), o.by ?? ALICE)

/** unstake(colour, ticket, to) */
const unstake = (c, token, t, to = ALICE_KEY) => c.call('unstake', colourOf(token), t, { bytes: to })

test('a stake and its unstake never pass at the same block time, whatever moment is named', async () => {
  for (const since of [T0 + 1, T0 + 2, T0 + 120, T0 + 3600]) {
    for (const time of [T0, since - 1, since, since + 1, since + 5000]) {
      const c = await staking(); c.at(time)
      const staked = await passes(() => stake(c, 1, since))
      const unstaked = staked && await passes(() => unstake(c, 1, ticket(1, since)))
      assert.ok(!(staked && unstaked), `stake and unstake both passed at T0+${time - T0} with the moment T0+${since - T0}`)
      assert.equal(staked, time < since && time >= since - Number(MAX_REST), 'a stake passes only before its moment, and at most max_rest ahead of it')
    }
  }
})

test('a stake is refused for a moment too far ahead or already passed, a zero address or key, an unknown item, or the wrong coin', async () => {
  const c = await staking()
  await refused(() => stake(c, 1, T0 + 3601), /too far ahead/)
  await refused(() => stake(c, 1, T0), /too late/)
  await refused(() => stake(c, 1, 10)) // a moment below max_rest: the subtraction refuses it
  await refused(() => stake(c, 1, T0 + 60, { by: ZERO32 }), /zero address/)
  await refused(() => stake(c, 1, T0 + 60, { ticketTo: ZERO32 }), /zero key/)
  await refused(() => stake(c, 500, T0 + 60), /no such item/)
  await refused(() => stake(c, 1, T0 + 60, { coin: { nonce: rand32(), color: colourOf(2), value: 1n } }), /wrong coin/)
  await refused(() => stake(c, 1, T0 + 60, { coin: { nonce: rand32(), color: colourOf(1), value: 2n } }), /wrong coin value/)
  await refused(() => stake(c, 1, T0 + 60, { coin: { nonce: rand32(), color: CURRENCY, value: 1n } }), /wrong coin/)
})

test('an item leaves only for the ticket of its current stake, and a stake is opened once', async () => {
  const c = await staking()
  await stake(c, 1, T0 + 60)
  await stake(c, 2, T0 + 60, { by: BOB, ticketTo: BOB_KEY })
  await refused(() => unstake(c, 1, ticket(1, T0 + 60)), /not yet/)
  c.at(T0 + 60)
  const wrongTickets = {
    "another item's ticket": ticket(2, T0 + 60),
    'a ticket of this item for another moment': ticket(1, T0 + 61),
    'the item itself': { nonce: rand32(), color: colourOf(1), value: 1n },
    'two tickets in one coin': ticket(1, T0 + 60, 2n),
    'a ticket of no value': ticket(1, T0 + 60, 0n),
    'the reward currency': { nonce: rand32(), color: CURRENCY, value: 1n },
    'a ticket derived from the item alone, without the moment': { nonce: rand32(), color: new Uint8Array(Buffer.from(rt.rawTokenType(colourOf(1), SELF), 'hex')), value: 1n },
  }
  for (const [what, t] of Object.entries(wrongTickets)) await refused(() => unstake(c, 1, t, MALLORY_KEY), /wrong ticket/, what)
  await refused(() => unstake(c, 1, ticket(1, T0 + 60), ZERO32), /zero key/)

  const r = await unstake(c, 1, ticket(1, T0 + 60))
  assert.equal(r.zswap.outputs.filter((o) => o.recipient.is_left).length, 1, 'the item, to the key named')
  assert.equal(c.ledger().staked.member(colourOf(1)), false)
  await refused(() => unstake(c, 1, ticket(1, T0 + 60)), /not staked/)
  assert.equal(c.ledger().staked.member(colourOf(2)), true, 'no other item moved')
})

test('every stake has a ticket of its own: after a new stake, the old ticket opens nothing', async () => {
  const c = await staking()
  const first = await stake(c, 1, T0 + 60)
  assert.equal(plain([...first.effects.shieldedMints]), plain([[hex(pure.ticket_domain(colourOf(1), BigInt(T0 + 60))), 1n]]))
  c.at(T0 + 60)
  await unstake(c, 1, ticket(1, T0 + 60))
  await refused(() => stake(c, 1, T0 + 60), /too late/) // the same moment can never be used again
  await stake(c, 1, T0 + 200, { by: BOB, ticketTo: BOB_KEY })
  c.at(T0 + 200)
  await refused(() => unstake(c, 1, ticket(1, T0 + 60), MALLORY_KEY), /wrong ticket/)
  assert.equal(hex(c.ledger().first.lookup(colourOf(1)).by), hex(ALICE), 'the first stake stays on record')
  assert.equal(hex(c.ledger().staked.lookup(colourOf(1)).by), hex(BOB))
})

test("the first-stake reward is paid once per item, with the caller's own money, to the address of the first stake", async () => {
  const c = await staking()
  await refused(() => c.call('reward', colourOf(1)), /never staked/)
  await stake(c, 1, T0 + 60, { by: ALICE })
  c.at(T0 + 60)
  await unstake(c, 1, ticket(1, T0 + 60))
  await stake(c, 1, T0 + 120, { by: BOB, ticketTo: BOB_KEY })
  const r = await c.call('reward', colourOf(1))
  assert.deepEqual(inputs(r.effects), [{ color: MONEY, amount: FIRST_REWARD }])
  assert.deepEqual(outputs(r.effects), [{ color: MONEY, amount: FIRST_REWARD }])
  assert.deepEqual(sends(r.effects), [{ color: MONEY, to: hex(ALICE), amount: FIRST_REWARD }])
  await refused(() => c.call('reward', colourOf(1)), /already rewarded/)
  await refused(() => c.call('reward', colourOf(2)))
})

test('a stake and an unstake make public the item, the address named and the moment, not the coin keys', async () => {
  const c = await staking()
  const s = await stake(c, 1, T0 + 60, { by: ALICE, ticketTo: ALICE_KEY })
  c.at(T0 + 60)
  const u = await unstake(c, 1, ticket(1, T0 + 60), BOB_KEY)
  assert.ok(publicHex(s).includes(hex(ALICE)) && publicHex(s).includes(hex(colourOf(1))), 'the address and the item are public')
  assert.ok(!publicHex(s).includes(hex(ALICE_KEY)), 'the key the ticket goes to is not written')
  assert.ok(!publicHex(u).includes(hex(BOB_KEY)), 'the key the item goes to is not written')
})
