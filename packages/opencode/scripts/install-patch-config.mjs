#!/usr/bin/env node
/**
 * Patch an OpenCode config (JSON or JSONC) to register the Code Beaver plugin, and the terminal
 * config (cli.json) to register its TUI — without destroying comments or formatting. The plugin
 * is a folder (release install) or a package spec (`@theodagan/code-beaver-opencode@latest`).
 * The plugin ships its agents and resolution instruction itself, so the `instructions` entry
 * earlier installers added (…/code-beaver-resolution.md) is removed.
 *
 * Usage: node install-patch-config.mjs <config-file> <plugin-path-or-spec> [cli-config-file] [previous-install-folder]
 *
 * Exit 0: patched (or already up to date).  Exit 3: could not patch safely;
 * caller should print the manual entries.  Never rewrites the whole file.
 */
import { copyFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Use createRequire: jsonc-parser@3.3.1's ESM build contains extensionless
// internal imports that fail under Node's ESM resolver; the UMD/CJS build works.
// Resolve the dependency from the installed package location, not from the
// script's source tree (the installer runs the script via a symlink in $HOME).
const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(pkgRoot, "package.json"));
const { applyEdits, modify, parse, printParseErrorCode } = require("jsonc-parser");

const FORMAT = { formattingOptions: { tabSize: 2, insertSpaces: true, eol: "\n" } };

function parseErrors(text) {
  const errors = [];
  parse(text, errors, { allowTrailingComma: true });
  return errors;
}

// An entry is ours when it names Code Beaver, is this exact install, or is the release folder a
// previous install used (CODE_BEAVER_HOME may be any folder, so neither path need contain
// "code-beaver"; switching to the npm package must repoint that entry, not add a second one).
function isCodeBeaver(entry, pkgPath, previous) {
  const target = typeof entry === "string" ? entry : entry && typeof entry === "object" ? entry.package : undefined;
  return typeof target === "string" && (target === pkgPath || target === previous || target.includes("code-beaver"));
}

/** The instruction file earlier installers listed; the plugin now adds that text itself. */
const isOldResolutionInstruction = (entry) =>
  typeof entry === "string" && path.basename(entry) === "code-beaver-resolution.md";

export function patchConfigText(text, { pkgPath, previous }) {
  // Treat an empty/whitespace-only file as a fresh config (safe to replace).
  if (!text.trim()) {
    text = '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
  }
  const errors = parseErrors(text);
  if (errors.length) {
    const e = errors[0];
    throw new Error(
      `parse error at offset ${e.offset}: ${printParseErrorCode(e.error)}`,
    );
  }
  const data = parse(text, [], { allowTrailingComma: true });
  let out = text;
  let changed = false;

  const apply = (jsonPath, value, options = {}) => {
    const edits = modify(out, jsonPath, value, { ...FORMAT, ...options });
    if (!edits.length) return;
    out = applyEdits(out, edits);
    changed = true;
  };

  // instructions: drop the entry earlier installers added (last first, so indexes hold).
  const instructions = Array.isArray(data?.instructions) ? data.instructions : [];
  for (let i = instructions.length - 1; i >= 0; i--)
    if (isOldResolutionInstruction(instructions[i])) apply(["instructions", i], undefined);

  // plugins: update an existing code-beaver entry, or append one. New entries use the shared
  // daemon (the plugin default): the installer puts it in ~/.code-beaver/bin, where the OpenCode
  // and Orca plugins both look, so both see one findings pool.
  const plugins = Array.isArray(data?.plugins) ? data.plugins : [];
  let standalone = false;
  if (!Array.isArray(data?.plugins)) {
    apply(["plugins"], [pkgPath]);
  } else {
    const idx = plugins.findIndex((entry) => isCodeBeaver(entry, pkgPath, previous));
    if (idx === -1) {
      apply(["plugins", plugins.length], pkgPath, { isArrayInsertion: true });
    } else {
      const entry = plugins[idx];
      if (typeof entry === "string") {
        if (entry !== pkgPath) apply(["plugins", idx], pkgPath);
      } else {
        // Preserve the user's existing options, including an explicit storage choice; only point
        // at this install.
        if (entry.package !== pkgPath) apply(["plugins", idx, "package"], pkgPath);
        standalone = entry.options?.daemon === false;
      }
    }
  }

  // Integrity check: never emit a file we can't parse back.
  const outErrors = parseErrors(out);
  if (outErrors.length) {
    throw new Error("patched config did not re-parse cleanly");
  }
  return { text: out, changed, standalone };
}

// OpenCode loads terminal (TUI) plugins only from the global cli.json `plugins` list.
const CLI_SCHEMA = "https://opencode.ai/v2/cli.json"

export function patchCliConfigText(text, { pkgPath, previous }) {
  if (!text.trim()) text = `{\n  "$schema": "${CLI_SCHEMA}"\n}\n`
  const errors = parseErrors(text)
  if (errors.length) {
    const e = errors[0]
    throw new Error(`parse error at offset ${e.offset}: ${printParseErrorCode(e.error)}`)
  }
  const data = parse(text, [], { allowTrailingComma: true })
  let out = text
  let changed = false
  const apply = (jsonPath, value, options = {}) => {
    const edits = modify(out, jsonPath, value, { ...FORMAT, ...options })
    if (!edits.length) return
    out = applyEdits(out, edits)
    changed = true
  }
  const plugins = Array.isArray(data?.plugins) ? data.plugins : undefined
  if (!plugins) {
    apply(["plugins"], [pkgPath])
  } else {
    const idx = plugins.findIndex((entry) => isCodeBeaver(entry, pkgPath, previous))
    if (idx === -1) apply(["plugins", plugins.length], pkgPath, { isArrayInsertion: true })
    else if (typeof plugins[idx] === "string") {
      if (plugins[idx] !== pkgPath) apply(["plugins", idx], pkgPath)
    } else if (plugins[idx].package !== pkgPath) {
      // Keep the user's TUI options; only point at this install.
      apply(["plugins", idx, "package"], pkgPath)
    }
  }
  if (parseErrors(out).length) throw new Error("patched cli config did not re-parse cleanly")
  return { text: out, changed }
}

function writePatched(file, { text, changed }) {
  if (!existsSync(file)) {
    writeFileSync(file, text)
    return { status: "created", changed: true }
  }
  if (!changed) return { status: "up-to-date", changed: false }
  const backup = `${file}.code-beaver-backup`
  if (!existsSync(backup)) copyFileSync(file, backup)
  writeFileSync(file, text)
  if (parseErrors(readFileSync(file, "utf8")).length) {
    copyFileSync(backup, file)
    throw new Error("written config failed to re-parse; restored backup")
  }
  return { status: "updated", changed: true }
}

export function patchCliConfigFile(file, { pkgPath, previous }) {
  const original = existsSync(file) ? readFileSync(file, "utf8") : ""
  return writePatched(file, patchCliConfigText(original, { pkgPath, previous }))
}

export function patchConfigFile(file, { pkgPath, previous }) {
  const existed = existsSync(file);
  const original = existed
    ? readFileSync(file, "utf8")
    : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
  const { text, changed, standalone } = patchConfigText(original, { pkgPath, previous });
  if (!existed) {
    writeFileSync(file, text);
    return { status: "created", changed: true, standalone };
  }
  if (!changed) return { status: "up-to-date", changed: false, standalone };

  const backup = `${file}.code-beaver-backup`;
  // The caller also makes a backup; this one protects the atomic-ish swap below.
  if (!existsSync(backup)) copyFileSync(file, backup);
  writeFileSync(file, text);
  // Post-write sanity check against what landed on disk.
  const written = readFileSync(file, "utf8");
  if (parseErrors(written).length) {
    copyFileSync(backup, file);
    throw new Error("written config failed to re-parse; restored backup");
  }
  return { status: "updated", changed: true, standalone };
}

function main(argv = process.argv.slice(2)) {
  const [file, pkgPath, cliFile, previous] = argv;
  if (!file || !pkgPath) {
    console.error(
      "Usage: node scripts/install-patch-config.mjs <config-file> <plugin-path-or-spec> [cli-config-file] [previous-install-folder]",
    );
    process.exit(2);
  }
  for (const [target, patch] of [
    [file, () => patchConfigFile(path.resolve(file), { pkgPath, previous })],
    ...(cliFile ? [[cliFile, () => patchCliConfigFile(path.resolve(cliFile), { pkgPath, previous })]] : []),
  ]) {
    try {
      const result = patch();
      console.log(`${result.status}: ${target}`);
      if (result.standalone)
        console.log(
          `note: ${target} keeps standalone storage (daemon: false), so OpenCode findings are not shared with Orca. Remove that option to use the shared daemon.`,
        );
    } catch (error) {
      // Manual-entry fallback; the installer owns the user-facing message.
      console.error(`code-beaver: could not patch ${target}: ${error.message}`);
      process.exit(3);
    }
  }
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    const arg = path.resolve(process.argv[1]);
    const self = fileURLToPath(import.meta.url);
    return arg === self || realpathSync(arg) === realpathSync(self);
  } catch {
    return false;
  }
}

if (isMain()) main();
