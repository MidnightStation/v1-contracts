// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Midnight Station
//
// Builds a drop's allowlist: a Merkle tree of depth 14 whose leaves are
// wl_leaf(allow_key(secret), allowance). `pure` is the compiled drop contract's pureCircuits, so
// the tree is hashed exactly as the contract hashes it.
import { hex } from './helpers.mjs'

export const DEPTH = 14

/**
 * `entries` is a list of { key, allowance }, where `key` is allow_key(secret). Entries are sorted
 * by key, so the same list always gives the same root.
 */
export function buildAllowlist(pure, entries) {
  const sorted = [...entries].sort((a, b) => (hex(a.key) < hex(b.key) ? -1 : 1))
  const index = new Map(sorted.map((e, i) => [hex(e.key), i]))
  const levels = [sorted.map((e) => pure.wl_leaf(e.key, BigInt(e.allowance)))]
  for (let d = 0; d < DEPTH; d++) {
    const level = levels[d]
    const next = []
    for (let i = 0; i < level.length; i += 2) next.push(pure.wl_node(level[i], level[i + 1] ?? 0n))
    levels.push(next)
  }
  return {
    root: levels[DEPTH][0],
    /** Every mint the list allows: what a collection may state as wl_total. */
    total: sorted.reduce((n, e) => n + e.allowance, 0),
    /** What an allowlist mint needs for the entry `key`: { allowance, path }. */
    proofOf(key) {
      let i = index.get(hex(key))
      if (i === undefined) throw new Error('not on the allowlist')
      const allowance = BigInt(sorted[i].allowance)
      const path = []
      for (let d = 0; d < DEPTH; d++) {
        const isRight = (i & 1) === 1
        path.push({ sibling: levels[d][isRight ? i - 1 : i + 1] ?? 0n, node_is_right: isRight })
        i >>= 1
      }
      return { allowance, path }
    },
  }
}
