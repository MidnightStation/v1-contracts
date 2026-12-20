// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Midnight Station
//
// Compiles the contracts into build/<name>/ with the pinned Compact compiler: every file of src/
// as <name>, and every file of legacy/ as legacy-<name>.
//
//   node scripts/compile.mjs               circuits and JavaScript only (enough for the tests)
//   node scripts/compile.mjs --zk          a full build, with prover and verifier keys
//   node scripts/compile.mjs market        one contract only
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The compiler version the deployed contracts were built with. */
const COMPILER = '0.36.0'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const zk = args.includes('--zk')
const wanted = args.filter((a) => !a.startsWith('--'))

const sourcesIn = (folder, prefix) => readdirSync(resolve(root, folder))
  .filter((f) => f.endsWith('.compact'))
  .map((f) => [prefix + f.slice(0, -'.compact'.length), resolve(root, folder, f)])
const sources = new Map([...sourcesIn('src', ''), ...sourcesIn('legacy', 'legacy-')].sort())
const names = wanted.length ? wanted : [...sources.keys()]

for (const name of names) {
  if (!sources.has(name)) {
    console.error(`no such contract: ${name} (have: ${[...sources.keys()].join(', ')})`)
    process.exit(2)
  }
  const out = resolve(root, 'build', name)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  console.log(`compiling ${name}${zk ? ' with keys' : ''}`)
  const run = spawnSync('compact', ['compile', `+${COMPILER}`, ...(zk ? [] : ['--skip-zk']), sources.get(name), out], { stdio: 'inherit' })
  if (run.error) {
    console.error(`could not run the Compact compiler: ${run.error.message}`)
    process.exit(1)
  }
  if (run.status !== 0) process.exit(run.status ?? 1)
}
