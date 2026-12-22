# Remote, self-updating sources (0.1.7)

Goal: both plugins load from remote sources and follow releases on their own, with no files from
the installer that can go stale.

## OpenCode

- Source: `@theodagan/code-beaver-opencode@latest` in `opencode.json` and `cli.json`. OpenCode
  re-resolves `@latest` on its own (new cache folder every few hours). GitHub Packages needs a
  token with `read:packages` in `~/.npmrc`, so this is the installer's `--opencode-source npm`;
  the tokenless default stays the release tarball under `$CODE_BEAVER_HOME/opencode`.
- Agents: the plugin registers `Sherlock`, `debug` and `hound` from its own `agents/*.md`
  (`agent.transform`; `update()` on an unknown id creates it). Probed on OpenCode 2.5:
  - transforms re-run on every recompute; the re-registered edit runs after the config and
    Markdown sources and sees composed agents, trailing host defaults included;
  - native `agents.<id>` fields (model, steps) still apply on top of a plugin agent.
  Rules: the edit appends the bundled rules after everything else, as the Markdown source does,
  so global and `agents.<id>.permissions` JSON rules stay shadowed by the catch-all deny exactly as
  before. It is in effect when every rule after the last bundled block is a private override
  (plugin `agents` option) or already decided the same way by the block (host defaults such as
  `browser * deny`); at most one re-append, so it cannot loop.
  Ownership: an agent file whose prompt lacks `Bundled identity: \`<id>\`` is the person's own and
  is left alone. A copy that keeps the line (the installer links of 0.1.6 and earlier) is replaced by
  the plugin's current definition, so stale links cannot pin an old prompt.
- Resolution instruction: added by the plugin to every request's system context (skipped when the
  text is already there, e.g. an old `instructions` entry).
- Installer: no longer links agents or adds the instruction; removes what earlier versions added
  (links into `$CODE_BEAVER_HOME/opencode/agents`, the instruction entry).

## Orca

- Source: a catalog in this repository, `orca-catalog.json` (catalog v2, `source.path:
  packages/orca`, `ref: refs/tags/vX.Y.Z`). `orca plugin catalog add Theodagan/code-beaver`, then
  `orca plugin install theodagan.code-beaver`; Orca updates catalog plugins itself.
- Release step: after tagging, `scripts/orca-catalog-release.mjs` adds the
  `orca plugin release-entry` of the tagged commit (newest first) and the catalog is committed.

## Daemon

- The daemon reports the release version (`Cargo.toml` workspace version = package version;
  check.sh guards drift).
- Each plugin keeps `$CODE_BEAVER_HOME/bin/code-beaver` at least at its own version: when the
  binary is missing or older, it downloads the matching platform tarball of its own release
  (`CODE_BEAVER_ASSET_DIR` for tests), checks that the new binary reports that version, and renames
  it into place. Never downgrades. A running daemon older than the plugin is stopped; both clients
  already restart it on their next request. Skipped when `daemonPath` is set. Offline or failed:
  logged, and the existing daemon is used.

## Verification

- Unit: bundled agents (create, config-only entry, own file, stale copy, idempotent order,
  overrides last), instruction, provisioning (upgrade, no downgrade, bad download), patcher.
- Effective-permission equivalence: Sherlock, debug and hound decisions under 0.1.6 Markdown links
  and under 0.1.7 plugin agents, on the user's config, for every rule in their definitions.
- Install e2e (isolated), npm-source rehearsal (isolated), Orca catalog rehearsal from a pushed
  branch before release.
