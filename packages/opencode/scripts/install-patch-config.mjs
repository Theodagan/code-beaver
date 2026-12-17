#!/usr/bin/env node
/**
 * Patch an OpenCode config (JSON or JSONC) to register the Code Beaver plugin
 * and its resolution instruction — without destroying comments or formatting.
 *
 * Usage: node install-patch-config.mjs <config-file> <plugin-abs-path> <instructions-abs-path>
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

function isCodeBeaver(entry) {
  if (typeof entry === "string") return entry.includes("code-beaver");
  return Boolean(
    entry &&
      typeof entry === "object" &&
      typeof entry.package === "string" &&
      entry.package.includes("code-beaver"),
  );
}

export function patchConfigText(text, { pkgPath, instr }) {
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

  // instructions: ensure array exists and contains the path (deduped).
  const instructions = Array.isArray(data?.instructions) ? data.instructions : [];
  if (!Array.isArray(data?.instructions)) {
    apply(["instructions"], [instr]);
  } else if (!instructions.includes(instr)) {
    apply(["instructions", instructions.length], instr, { isArrayInsertion: true });
  }

  // plugins: update an existing code-beaver entry, or append one.
  const plugins = Array.isArray(data?.plugins) ? data.plugins : [];
  if (!Array.isArray(data?.plugins)) {
    apply(["plugins"], [{ package: pkgPath, options: { daemon: false } }]);
  } else {
    const idx = plugins.findIndex(isCodeBeaver);
    if (idx === -1) {
      apply(["plugins", plugins.length], { package: pkgPath, options: { daemon: false } }, {
        isArrayInsertion: true,
      });
    } else {
      const entry = plugins[idx];
      if (typeof entry === "string") {
        apply(["plugins", idx], { package: pkgPath, options: { daemon: false } });
      } else if (entry.package !== pkgPath) {
        // Preserve the user's existing options; only point at this install.
        apply(["plugins", idx, "package"], pkgPath);
      }
    }
  }

  // Integrity check: never emit a file we can't parse back.
  const outErrors = parseErrors(out);
  if (outErrors.length) {
    throw new Error("patched config did not re-parse cleanly");
  }
  return { text: out, changed };
}

export function patchConfigFile(file, { pkgPath, instr }) {
  const existed = existsSync(file);
  const original = existed
    ? readFileSync(file, "utf8")
    : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
  const { text, changed } = patchConfigText(original, { pkgPath, instr });
  if (!existed) {
    writeFileSync(file, text);
    return { status: "created", changed: true };
  }
  if (!changed) return { status: "up-to-date", changed: false };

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
  return { status: "updated", changed: true };
}

function main(argv = process.argv.slice(2)) {
  const [file, pkgPath, instr] = argv;
  if (!file || !pkgPath || !instr) {
    console.error(
      "Usage: node scripts/install-patch-config.mjs <config-file> <plugin-abs-path> <instructions-abs-path>",
    );
    process.exit(2);
  }
  try {
    const result = patchConfigFile(path.resolve(file), { pkgPath, instr });
    console.log(`${result.status}: ${file}`);
  } catch (error) {
    // Manual-entry fallback; the installer owns the user-facing message.
    console.error(`code-beaver: could not patch ${file}: ${error.message}`);
    process.exit(3);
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
