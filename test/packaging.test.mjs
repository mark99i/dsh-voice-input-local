/**
 * Packaging guard: every bare import of a Host module must be declared in
 * `dependencies`, so a clean install (a fresh profile, a published package)
 * resolves it instead of failing with ERR_MODULE_NOT_FOUND. Relative imports,
 * `node:` builtins and the harness-owned `@deepseek-ai/dsh-*` packages are
 * supplied by DSH itself and need no declaration.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

/** Host-module sources that ship in the package. */
const HOST_SOURCES = ['index.js']

/** One package name from an import specifier (`@scope/name` or `name`). */
function packageNameOf(specifier) {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

/** Bare module specifiers imported by one source file. */
function bareImports(source) {
  const specifiers = new Set()
  const patterns = [
    /^\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gmu,
    /^\s*export\s+[^'"]*?\s+from\s+['"]([^'"]+)['"]/gmu,
    /\brequire\(\s*['"]([^'"]+)['"]\s*\)/gu,
  ]
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) specifiers.add(match[1])
  }
  return [...specifiers].filter(specifier => !specifier.startsWith('.')
    && !specifier.startsWith('node:')
    && !specifier.startsWith('data:'))
}

test('every bare Host import is a declared dependency', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const declared = new Set(Object.keys(manifest.dependencies ?? {}))
  const missing = []
  for (const file of HOST_SOURCES) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    for (const specifier of bareImports(source)) {
      const name = packageNameOf(specifier)
      if (name.startsWith('@deepseek-ai/dsh-')) continue
      if (!declared.has(name)) missing.push(`${file}: ${specifier}`)
    }
  }
  assert.deepEqual(missing, [], 'declare these in package.json dependencies')
})

test('declared dependencies are ranges, not exact pins', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
    assert.ok(typeof version === 'string' && version.trim() !== '', `${name} must declare a range`)
    assert.doesNotMatch(version, /^\d+\.\d+\.\d+$/u, `${name} must not be pinned to one exact version, got ${version}`)
  }
})

test('the plugin declares no DSH version requirement', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(manifest.engines?.dsh, '*')
})
