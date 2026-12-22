# code-beaver-orca

Code Beaver plugin for [Orca](https://orca.dev): retained code reviews and findings backed by the local `code-beaver` daemon.

## Install

One command (recommended — no npm token needed):

```sh
curl -fsSL https://raw.githubusercontent.com/Theodagan/code-beaver/main/install.sh | bash
```

Or through npm (needs a classic PAT with `read:packages` in `~/.npmrc`):

```sh
orca plugin install @theodagan/code-beaver-orca --registry=https://npm.pkg.github.com
```

Orca will report a permission fingerprint; review the requested capabilities and rerun with the reported `--approve <fingerprint>`.

## Daemon binary (per-OS packages)

This package declares optional per-OS dependencies that carry the `code-beaver` daemon binary:

- `@theodagan/code-beaver-orca-darwin-arm64`
- `@theodagan/code-beaver-orca-darwin-x64`
- `@theodagan/code-beaver-orca-linux-x64`
- `@theodagan/code-beaver-orca-linux-arm64`

The plugin looks for the daemon in the **Daemon path** setting, then the shared location
`~/.code-beaver/bin/code-beaver` (where the installer puts it, and where the OpenCode plugin looks
first too, so both use the same daemon), then the matching platform package, its bundled
`bin/code-beaver` and `PATH`. You can also build the binary (`scripts/build-orca.sh` in the source
repo).

## From source (development)

```sh
scripts/build-orca.sh
orca plugin install ./packages/orca
```

## What it does

- Opens the **Code Beaver** panel in Orca.
- Captures reviews and keeps findings for the focused workspace.
- Dispatches fix/check work to agents through Orca.
- Shares findings with the OpenCode plugin/CLI when both use the same `code-beaver` daemon.

See the repository root README for the full system overview.
