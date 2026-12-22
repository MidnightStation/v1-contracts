# Midnight Station v1 Contracts

[![CI](https://github.com/MidnightStation/v1-contracts/actions/workflows/ci.yml/badge.svg)](https://github.com/MidnightStation/v1-contracts/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)

The smart contracts behind [Midnight Station](https://midnightstation.io), an NFT marketplace on the
Midnight network. They are written in [Compact](https://docs.midnight.network), Midnight's smart
contract language.

| Contract | Source | What it does |
| --- | --- | --- |
| Drop | [`src/drop.compact`](src/drop.compact) | One NFT collection and its mint: allowlist and public phases, blind mint and reveal, and a mint price that is split on chain |
| Market | [`src/market.compact`](src/market.compact) | Fixed-price listings for public and shielded collections, with the platform fee and creator royalty paid out at the sale |
| Staking | [`src/staking.compact`](src/staking.compact) | Staking for the items of one shielded collection: the chain shows what is staked, by which address, and since when |

Each source file opens with a full description of its design. This README is the overview.

[`legacy/drop.compact`](legacy/drop.compact) is the first version of the drop contract, used by
the Station 4 collection. It is kept here so that collections deployed from it can be verified.
It is the current drop contract without the on-chain split of the mint price: the whole price goes
to the collection's payout address.

## Design

- **An NFT is a native token.** Every item is one unit of its own token type, derived from the
  collection contract's address and the token id. A wallet holds it like any other token. A
  collection is either public (unshielded tokens, the holder is visible) or shielded (shielded
  coins, holder and transfers are private).
- **Payments are never held.** A mint price or a sale price is split and paid out in the same call
  that takes it in. No contract here keeps a balance of the payment currency. The market holds the
  items that are listed and the staking contract holds the items that are staked, and nothing else.
- **Roles are secrets, not addresses.** The ledger stores the hash of a secret for each role. A
  caller proves knowledge of the secret in zero knowledge; no circuit depends on who the caller is.
- **Limits are in the code.** Fee, royalty and platform-share caps are constants in the circuits:
  no owner or admin key can change them.
- **No witnesses.** Every input is a circuit argument and is constrained in the circuit.

## Contracts

### Drop

One deployment is one collection. A collection is deployed closed, and its owner then sets the
schedule.

| Circuit | Who may call | What it does |
| --- | --- | --- |
| `mint`, `mint_shielded` | anyone, in the public phase | Mints the chosen token id to the recipient and pays the public price |
| `mint_allow`, `mint_allow_shielded` | the holder of an allowlist entry's secret | Mints at the allowlist price, up to the entry's allowance |
| `set_record` | the owner, or the revealer once per minted item | Writes the display record of an item (the reveal) |
| `update` | the owner | Changes prices, schedule, allowlist, payout address, owner and revealer |

- The allowlist is a Merkle tree of `(key, allowance)` leaves, where a key is the hash of a secret.
  A mint proves knowledge of the secret without revealing it, so the list itself can be public.
- The platform's share of each mint price and the address it is paid to are set at deployment and
  cannot be changed afterwards. The share cannot exceed 10 %.
- The supply can only shrink. Once a collection is frozen, its metadata hash and its records can
  never change. Freezing covers the metadata only: prices, schedule and payout address stay the
  owner's to change.
- The mint is blind: the minter picks a token id, and every unrevealed item shows the same
  placeholder record.

### Market

One deployment serves many collections. The admin keeps a register of the collections that can be
listed, with each collection's kind (public or shielded) and royalty.

| Circuit | Who may call | What it does |
| --- | --- | --- |
| `list`, `list_shielded` | a holder of the item | Moves the item into the market and records the listing; fee and royalty are fixed here |
| `buy`, `buy_shielded` | anyone | Takes the price, pays the seller, the creator and the platform, and sends the item to the buyer |
| `cancel` | the seller, the admin, or anyone once the listing has expired | Returns a public item to the address fixed at listing |
| `cancel_shielded` | the seller | Returns a shielded item to the key committed to at listing |
| `set_collection` | the admin | Adds a collection to the register or changes its royalty |
| `admin_set` | the admin | Changes the fee rate and currency for new listings and the address fees are paid to, or pauses listing and buying |

- The platform fee cannot exceed 2.5 % and a creator royalty cannot exceed 10 %.
- A listed item can only ever return to the destination its seller fixed when listing it.
- Pausing stops listing and buying. It never stops cancelling.

### Staking

One deployment serves one shielded collection. It has no admin, holds no money and promises no
reward: it is a public record of what is staked.

| Circuit | Who may call | What it does |
| --- | --- | --- |
| `stake` | a holder of the item | Moves the item into the contract, records the staker's address and the moment, and mints a ticket to the staker |
| `unstake` | the holder of that stake's ticket | Consumes the ticket and sends the item to the key the caller names |
| `reward` | anyone, with their own funds | Pays the fixed first-stake reward to the address that first staked an item, once per item |

- A stake and its unstake can never land in the same transaction or block, and every stake has a
  ticket of its own. The source file explains why both matter.
- No circuit can pause, close or withdraw anything.

## Trust model

There are two layers. The role keys below are what the circuits know. The contract maintenance
authority, described after the table, stands above the circuits.

What each role key can do, and what it cannot.

| Key | Can | Cannot |
| --- | --- | --- |
| Drop owner | Change prices, schedule, allowlist, payout address and revealer at any time; write any item's record until the collection is frozen | Change the platform share or its address, raise the supply, or unfreeze a collection |
| Drop revealer | Write the record of a minted item, once | Anything else |
| Market admin | Pause listing and buying; change the fee rate (up to the cap) and currency for new listings, and the address fees are paid to; register collections and set royalties (up to the cap); cancel a public listing back to its seller | Take an item, change the price, fee or royalty of an existing listing, or redirect a seller's proceeds |
| Staking | There is no role key | |

**Contract maintenance authority.** Midnight lets a contract be deployed with a maintenance
authority: a set of keys that can remove or replace the contract's circuits. A replaced circuit is
not bound by anything above: not by the table, and not by the caps. Where a deployment has such an
authority, its holder is the root of trust for that contract and for whatever it holds: listed
items in the market, staked items in the staking contract.

Midnight Station's own deployments of these contracts each have a maintenance authority of one
key, held by Midnight Station. It is kept so that a faulty circuit can be repaired. Using it
leaves a public trace: the authority's update counter in the contract's state rises with every
change, and the changed circuit no longer matches this repository.

Whether a deployment has a maintenance authority, and how often it was used, is visible in its
on-chain state.

## Things to know

- **Payments are public.** Prices are paid in an unshielded currency, also for shielded
  collections: the paying address and the amount are visible.
- **Shielded recipients.** The coin key an item is sent to is never written to the chain. However,
  when the market or the staking contract sends an item on, someone who already knows a coin key
  can test whether the item was sent to it. Mints are not affected.
- **Mint limits.** The public-phase limit of a public collection counts mints per recipient
  address, not per person, and a shielded collection has no such limit. An allowlist entry is a
  bearer secret: whoever knows it can use it and choose where the item goes.
- **Reveal.** The contract stores the hash of the collection file and lets the revealer write each
  minted item's record once. It does not itself check which picture an item receives: that is
  verifiable off chain against the collection file.
- **Sale record.** The market's `sales` map logs settled listings (last price and a count). It is
  not a measure of market value: as on any open market, both sides of a sale may be the same party.

## Build and test

Requirements:

- [Node.js](https://nodejs.org) 22 or later
- The [Compact developer tools](https://docs.midnight.network) with compiler 0.36.0 (Linux or
  macOS; on Windows, use WSL)

```sh
compact update 0.36.0
npm install
npm run compile   # circuits and JavaScript, without keys
npm test
```

The tests run the compiled circuits in the Compact runtime's simulator. They need no node, no
proof server and no funds.

## Verifying a deployment

A deployed contract's state holds one verifier key per circuit, so anyone can check that a
contract on chain runs the circuits in this repository. Builds are reproducible: the same source
and compiler version produce the same keys.

```sh
npm run build     # a full build, with prover and verifier keys
node scripts/verify-deployment.mjs market <contract address> --rpc <node rpc url>
```

The script reads the contract's state from a Midnight node, compares every circuit's verifier key
with the local build, and prints one line per circuit. It only reads. The contract name is `drop`,
`market`, `staking` or `legacy-drop`.

A match shows which circuits the contract runs now. It does not show that they cannot be replaced:
that depends on the contract's maintenance authority (see [Trust model](#trust-model)).

## Security

To report a vulnerability, see [SECURITY.md](SECURITY.md). Please do not open a public issue.

## License

[Apache License 2.0](LICENSE)
