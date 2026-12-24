<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../docs/brand/logo-dark.svg">
  <img src="../../docs/brand/logo-light.svg" alt="Code Beaver" width="420">
</picture>

# code-beaver-orca

Code Beaver plugin for [Orca](https://orca.dev): retained code reviews and findings backed by the local `code-beaver` daemon.

## Install

From the Code Beaver catalog on GitHub; Orca keeps the plugin current from it:

```sh
orca plugin catalog add Theodagan/code-beaver
orca plugin install theodagan.code-beaver
```

Each command reports a permission fingerprint; review what it grants and rerun it with the
reported `--approve <fingerprint>`. The installer does the same (and installs the shared daemon):

```sh
curl -fsSL https://raw.githubusercontent.com/Theodagan/code-beaver/main/install.sh | bash -s -- --orca
```

The plugin keeps the shared daemon `~/.code-beaver/bin/code-beaver` at least at its own release,
downloading it from the matching GitHub release when it is missing or older.

## Daemon binary

The per-OS release packages (`@theodagan/code-beaver-orca-<os>-<arch>`) carry the `code-beaver`
daemon binary. The plugin looks for the daemon in the **Daemon path** setting, then the shared location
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
