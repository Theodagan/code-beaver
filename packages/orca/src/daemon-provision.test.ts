// The shared daemon follows the plugin's release: installed when missing or older, never
// downgraded, left alone when a download is wrong or missing. Fake release tarballs stand in for
// GitHub (CODE_BEAVER_ASSET_DIR); nothing outside a temp folder is touched.
import { assert, test } from 'orca/testing'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { compareVersions, ensureSharedDaemon, provisionDaemon, releasePlatform } from './daemon-provision.ts'

const fakeDaemon = (version: string) =>
  `#!/bin/sh\ncase "$1" in version) echo "code-beaver ${version}" ;; stop) echo "not running" ;; esac\n`

function sandbox() {
  const root = mkdtempSync(path.join(tmpdir(), 'cb-provision-'))
  const assets = path.join(root, 'assets')
  mkdirSync(assets)
  const target = path.join(root, 'home', 'bin', 'code-beaver')
  const platform = releasePlatform()!
  /** A release tarball for `version` whose binary reports `reports`. */
  const release = (version: string, reports = version) => {
    const pkg = path.join(root, `pkg-${version}`, 'package', 'bin')
    mkdirSync(pkg, { recursive: true })
    writeFileSync(path.join(pkg, 'code-beaver'), fakeDaemon(reports))
    chmodSync(path.join(pkg, 'code-beaver'), 0o755)
    execFileSync('tar', ['-czf', path.join(assets, `theodagan-code-beaver-orca-${platform}-${version}.tgz`), '-C', path.join(root, `pkg-${version}`), 'package'])
  }
  const installed = (version: string) => {
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, fakeDaemon(version))
    chmodSync(target, 0o755)
  }
  const env = { ...process.env, CODE_BEAVER_ASSET_DIR: assets }
  return { root, target, release, installed, env, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('versions compare numerically', () => {
  assert.equal(compareVersions('0.1.10', '0.1.9'), 1)
  assert.equal(compareVersions('v0.1.7', '0.1.7'), 0)
  assert.equal(compareVersions('0.1.6', '0.1.7'), -1)
  assert.equal(releasePlatform('win32', 'x64'), undefined)
  assert.equal(releasePlatform('darwin', 'arm64'), 'darwin-arm64')
})

test('a missing shared daemon is installed from the release, an older one upgraded', async () => {
  const s = sandbox()
  try {
    s.release('0.1.7')
    const first = await provisionDaemon({ version: '0.1.7', target: s.target, env: s.env })
    assert.deepEqual(first, { status: 'installed', version: '0.1.7', previous: null })
    assert.match(execFileSync(s.target, ['version'], { encoding: 'utf8' }), /code-beaver 0\.1\.7/)
    s.installed('0.1.6')
    const second = await ensureSharedDaemon({ version: '0.1.7', target: s.target, env: s.env })
    assert.equal(second.quiet, false)
    assert.match(second.message, /0\.1\.6 -> 0\.1\.7/)
    assert.deepEqual(await provisionDaemon({ version: '0.1.7', target: s.target, env: s.env }), { status: 'current', version: '0.1.7' })
  } finally {
    s.cleanup()
  }
})

test('a newer shared daemon is never downgraded', async () => {
  const s = sandbox()
  try {
    s.installed('0.2.0')
    s.release('0.1.7')
    assert.deepEqual(await provisionDaemon({ version: '0.1.7', target: s.target, env: s.env }), { status: 'current', version: '0.2.0' })
    assert.match(readFileSync(s.target, 'utf8'), /0\.2\.0/)
  } finally {
    s.cleanup()
  }
})

test('a wrong or missing download leaves the installed daemon in place', async () => {
  const s = sandbox()
  try {
    s.installed('0.1.6')
    s.release('0.1.7', '0.1.5')
    const wrong = await provisionDaemon({ version: '0.1.7', target: s.target, env: s.env })
    assert.equal(wrong.status, 'failed')
    assert.match(readFileSync(s.target, 'utf8'), /0\.1\.6/)
    const missing = await provisionDaemon({ version: '0.1.8', target: s.target, env: s.env })
    assert.equal(missing.status, 'failed')
    assert.match(readFileSync(s.target, 'utf8'), /0\.1\.6/)
    assert.deepEqual(await provisionDaemon({ version: '0.1.7', target: s.target, env: s.env, platform: 'win32' }), {
      status: 'skipped',
      reason: 'no release daemon for win32-' + process.arch,
    })
  } finally {
    s.cleanup()
  }
})
