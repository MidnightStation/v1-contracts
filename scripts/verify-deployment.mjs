// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Midnight Station
//
// Checks that a deployed contract runs the circuits in this repository.
//
// A Midnight contract's state on chain holds one verifier key per circuit. This script reads the
// state of the contract at <address> from a Midnight node and compares each key with the key of
// the same circuit in a local full build (`npm run build`). It only reads; it sends nothing.
//
//   node scripts/verify-deployment.mjs <contract> <address> --rpc <node rpc url>
//   node scripts/verify-deployment.mjs market 0123...cdef --rpc http://127.0.0.1:9944
//
// <contract> is drop, market, staking or legacy-drop. Exit code 0 means every circuit matches.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ContractState } from '@midnight-ntwrk/compact-runtime'

const usage = 'usage: node scripts/verify-deployment.mjs <contract> <address> --rpc <node rpc url>'
const args = process.argv.slice(2)
const rpcAt = args.indexOf('--rpc')
const rpc = rpcAt === -1 ? undefined : args[rpcAt + 1]
const [contract, address] = args.filter((a, i) => i !== rpcAt && i !== rpcAt + 1)
if (!contract || !address || !rpc) {
  console.error(usage)
  process.exit(2)
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const keysDir = join(root, 'build', contract, 'keys')
if (!existsSync(keysDir)) {
  console.error(`no keys in build/${contract}: run "npm run build" first (a full build, with keys)`)
  process.exit(2)
}

const response = await fetch(rpc, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'midnight_contractState', params: [address.replace(/^0x/, '')] }),
})
const body = await response.json()
if (!body.result) {
  console.error(`the node returned no state for ${address}: ${JSON.stringify(body.error ?? body).slice(0, 200)}`)
  process.exit(1)
}
const state = ContractState.deserialize(Buffer.from(String(body.result).replace(/^0x/, ''), 'hex'))

const deployed = new Map()
for (const name of state.operations()) deployed.set(String(name), Buffer.from(state.operation(name).verifierKey))
const local = new Map()
for (const file of readdirSync(keysDir)) {
  if (file.endsWith('.verifier')) local.set(file.slice(0, -'.verifier'.length), readFileSync(join(keysDir, file)))
}

const fingerprint = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16)
let mismatches = 0
for (const name of [...new Set([...deployed.keys(), ...local.keys()])].sort()) {
  const a = deployed.get(name), b = local.get(name)
  let verdict
  if (!a) verdict = 'NOT DEPLOYED'
  else if (!b) verdict = 'NOT IN THIS REPOSITORY'
  else verdict = a.equals(b) ? 'match' : 'DIFFERENT'
  if (verdict !== 'match') mismatches++
  console.log(`${name.padEnd(22)} ${verdict.padEnd(24)}${a ? ` deployed ${fingerprint(a)}` : ''}${b ? ` local ${fingerprint(b)}` : ''}`)
}
console.log(mismatches === 0
  ? `every circuit of the contract at ${address} matches build/${contract}`
  : `${mismatches} circuit(s) do not match`)
process.exit(mismatches === 0 ? 0 : 1)
