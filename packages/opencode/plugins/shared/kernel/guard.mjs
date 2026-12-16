// Reusable import guard for module-first, hexagonal plugins. Generalised from Spex's
// tests/guards/architecture.mjs and Runway Strip's architecture test.
//
// Paths are repo-relative and POSIX (`plugins/<p>/src/...`). A plugin opts in with a
// config `{ plugin, modules, lib?, root? }`:
// - `modules`: `{ <module>: [<module it may depend on>, ...] }`, checked acyclic;
// - `lib`: `{ "lib/<file>.mjs": [<layer or area allowed to import it>, ...] }`;
// - `root`: `{ "<plugin-root file>": [<layer or area>, ...] }` for legacy helpers that
//   still sit at the plugin root.
// Layers are domain, application, ports, api, driving, driven; areas are main, hosts,
// ui, contract, shared-driven (src/adapters/driven), types (src/contracts). "*" means any.

import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

export const LAYERS = ["domain", "application", "ports", "api", "driving", "driven"]

/** Which of its own module's layers each layer may import. */
export const OWN_MODULE_LAYERS = {
  domain: new Set(["domain"]),
  application: new Set(["domain", "application", "ports", "api"]),
  ports: new Set(["domain", "ports"]),
  api: new Set(["domain", "application", "ports"]),
  driving: new Set(["domain", "application", "ports", "driving"]),
  driven: new Set(["domain", "ports", "driven"]),
}

/** Layers that may only name another module's api for its types (`import type`). */
const TYPE_ONLY_CROSS_MODULE = new Set(["domain", "driven"])

/** Same-plugin areas outside src/modules each layer may import. */
const MODULE_OUTSIDE_AREAS = {
  domain: new Set(["types"]),
  application: new Set(["types"]),
  ports: new Set(["types"]),
  api: new Set(["types"]),
  driving: new Set(["types"]),
  driven: new Set(["types", "shared-driven"]),
}

/** Same-plugin areas each non-module area may import (modules handled separately). */
const AREA_RULES = {
  main: { areas: "*", moduleLayers: "*" },
  hosts: { areas: new Set(["hosts", "main", "contract", "types", "ui"]), moduleLayers: new Set(["api", "domain"]) },
  ui: { areas: new Set(["ui", "types", "contract"]), moduleLayers: new Set() },
  contract: { areas: new Set(["contract"]), moduleLayers: new Set() },
  "shared-driven": { areas: new Set(["shared-driven", "types"]), moduleLayers: new Set() },
  types: { areas: new Set(["types"]), moduleLayers: new Set() },
}

const SDK = /^@(?:opencode|opentui)/
const SDK_AREAS = new Set(["hosts", "ui", "main"])
const SOURCE = /\.(?:[cm]?[jt]sx?)$/
const DECLARATION = /\.d\.[cm]?ts$/

/** Every import/export specifier, with whether the statement is type-only. */
export function importsFrom(content) {
  const found = []
  const statement = /\b(import|export)\s+(type\s+)?(?:[\w*${}\s,]+?\s+from\s+)?["']([^"']+)["']/g
  for (const match of content.matchAll(statement)) found.push({ specifier: match[3], typeOnly: Boolean(match[2]) })
  for (const match of content.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g))
    found.push({ specifier: match[1], typeOnly: false })
  return found
}

/** Repo-relative target of a relative specifier, or null for a package/builtin. */
export function resolveSpecifier(file, specifier) {
  if (!specifier.startsWith(".")) return null
  return path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier))
}

/** Where a repo path sits: `{ plugin, area }` or `{ plugin, module, layer }`. */
export function locate(file) {
  if (file.startsWith("lib/")) return { area: "lib", path: file }
  const inPlugin = /^plugins\/([^/]+)\/(.*)$/.exec(file)
  if (!inPlugin) return { area: "outside", path: file }
  const [, plugin, rest] = inPlugin
  if (plugin === "shared") {
    if (rest.startsWith("kernel/")) return { plugin, area: "kernel" }
    if (rest.startsWith("ui/")) return { plugin, area: "shared-ui" }
    if (rest.startsWith("dispatch/")) return { plugin, area: "dispatch-kit" }
    return { plugin, area: "shared-other", path: rest }
  }
  if (rest.startsWith("contract/")) return { plugin, area: "contract" }
  const inModule = /^src\/modules\/([^/]+)\/(.+)$/.exec(rest)
  if (inModule) {
    const [, module, inner] = inModule
    if (/^api(?:\.[cm]?[jt]sx?)?$/.test(inner)) return { plugin, module, layer: "api" }
    for (const layer of ["domain", "application", "ports"])
      if (inner.startsWith(`${layer}/`)) return { plugin, module, layer }
    if (inner.startsWith("adapters/driving/")) return { plugin, module, layer: "driving" }
    if (inner.startsWith("adapters/driven/")) return { plugin, module, layer: "driven" }
    return { plugin, module, layer: "other" }
  }
  if (rest.startsWith("src/main/")) return { plugin, area: "main" }
  if (rest.startsWith("src/hosts/")) return { plugin, area: "hosts" }
  if (rest.startsWith("src/ui/")) return { plugin, area: "ui" }
  if (rest.startsWith("src/adapters/driven/")) return { plugin, area: "shared-driven" }
  if (rest.startsWith("src/contracts/")) return { plugin, area: "types" }
  if (rest.startsWith("src/")) return { plugin, area: "src-other", path: rest }
  return { plugin, area: "root", path: rest }
}

const keyOf = (where) => where.layer ?? where.area
/** "a domain file", "an application file". */
const aLayer = (layer) => `${/^[aeiou]/.test(layer) ? "an" : "a"} ${layer} file`
const allows = (list, key) => Array.isArray(list) && (list.includes("*") || list.includes(key))
const describe = (where) =>
  where.module ? `${where.module}/${where.layer}` : where.path ? `${where.area} ${where.path}` : where.area

/** Violations for one source file. `config` is the plugin's architecture config. */
export function violationsFor(config, file, content) {
  const violations = []
  const from = locate(file)
  const fromKey = keyOf(from)
  const modules = config.modules ?? {}
  const imports = importsFrom(content)

  if (from.module !== undefined && !Object.hasOwn(modules, from.module))
    violations.push(`${file}: module ${from.module} is not declared in the ${config.plugin} module graph`)
  if (from.layer === "other")
    violations.push(`${file}: unknown module layer; use domain, application, ports, adapters/{driving,driven} or api`)
  if (from.area === "src-other")
    violations.push(`${file}: unplaced source file; use src/modules, src/main, src/hosts, src/ui or src/contracts`)

  for (const { specifier, typeOnly } of imports) {
    const target = resolveSpecifier(file, specifier)
    if (target === null) {
      if (SDK.test(specifier) && !SDK_AREAS.has(fromKey))
        violations.push(`${file}: host SDK import outside src/hosts, src/ui or src/main: ${specifier}`)
      continue
    }
    const to = locate(target)

    // Leaving the plugin.
    if (to.plugin !== from.plugin) {
      if (to.area === "lib") {
        if (!allows(config.lib?.[target], fromKey))
          violations.push(`${file}: ${target} is not allowlisted for ${fromKey} in ${config.plugin}: ${specifier}`)
      } else if (to.plugin === "shared") {
        if (to.area !== "kernel" && to.area !== "shared-ui" && to.area !== "dispatch-kit")
          violations.push(`${file}: shared code outside plugins/shared/{kernel,ui,dispatch}: ${specifier}`)
      } else if (to.plugin === undefined) {
        violations.push(`${file}: import leaves plugins/ and lib/: ${specifier}`)
      } else if (to.area !== "contract") {
        violations.push(`${file}: cross-plugin import must target plugins/${to.plugin}/contract/: ${specifier}`)
      }
      continue
    }

    // Legacy helpers at the plugin root.
    if (to.area === "root") {
      if (!allows(config.root?.[to.path], fromKey))
        violations.push(`${file}: plugin-root ${to.path} is not allowlisted for ${fromKey}: ${specifier}`)
      continue
    }

    if (from.module !== undefined) {
      if (to.module === from.module) {
        if (!OWN_MODULE_LAYERS[from.layer]?.has(to.layer))
          violations.push(`${file}: ${aLayer(from.layer)} must not import its module's ${to.layer} layer: ${specifier}`)
      } else if (to.module !== undefined) {
        if (!(modules[from.module] ?? []).includes(to.module))
          violations.push(`${file}: module ${from.module} has no declared dependency on ${to.module}: ${specifier}`)
        else if (to.layer !== "api")
          violations.push(`${file}: cross-module import must go through ${to.module}/api: ${specifier}`)
        else if (TYPE_ONLY_CROSS_MODULE.has(from.layer) && !typeOnly)
          violations.push(`${file}: ${aLayer(from.layer)} may import ${to.module}/api for types only: ${specifier}`)
      } else if (!MODULE_OUTSIDE_AREAS[from.layer]?.has(to.area)) {
        violations.push(`${file}: ${aLayer(from.layer)} must not import ${describe(to)}: ${specifier}`)
      }
      continue
    }

    const rule = AREA_RULES[from.area]
    if (!rule) continue // root/src-other files are reported above or not scanned
    const permitted =
      to.module !== undefined
        ? rule.moduleLayers === "*" || rule.moduleLayers.has(to.layer)
        : rule.areas === "*" || rule.areas.has(to.area)
    if (!permitted) {
      const why =
        from.area === "ui"
          ? "the UI reaches the server only through contract/"
          : from.area === "hosts"
            ? "hosts reach modules through main or a module api"
            : `${from.area} must not import ${describe(to)}`
      violations.push(`${file}: ${why}: ${specifier}`)
    }
  }

  // A driven adapter implements one of its own module's ports.
  if (from.layer === "driven" && /\.adapter\.[cm]?[jt]s$/.test(file)) {
    const implementsPort = imports.some(({ specifier }) => {
      const target = resolveSpecifier(file, specifier)
      if (target === null) return false
      const to = locate(target)
      return to.module === from.module && to.layer === "ports"
    })
    if (!implementsPort) violations.push(`${file}: driven adapter implements no ${from.module} port`)
  }
  return violations
}

/** Unknown dependencies and cycles in a declared module graph. */
export function moduleGraphErrors(modules) {
  const errors = []
  const names = new Set(Object.keys(modules))
  const state = new Map()
  const visit = (name, trail) => {
    if (state.get(name) === "done") return
    if (state.get(name) === "active") {
      errors.push(`module dependency cycle: ${[...trail.slice(trail.indexOf(name)), name].join(" -> ")}`)
      return
    }
    state.set(name, "active")
    for (const dependency of modules[name] ?? []) {
      if (!names.has(dependency)) errors.push(`${name} depends on unknown module ${dependency}`)
      else visit(dependency, [...trail, name])
    }
    state.set(name, "done")
  }
  for (const name of names) visit(name, [])
  return errors
}

async function sourceFiles(directory) {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === "ENOENT") return []
    throw error
  }
  const files = []
  for (const entry of entries) {
    if (entry.name === "node_modules") continue
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await sourceFiles(target)))
    else if (SOURCE.test(entry.name) && !DECLARATION.test(entry.name)) files.push(target)
  }
  return files
}

/** Scan `plugins/<p>/{src,contract}` against the plugin config. */
export async function scanPlugin(repoRoot, config) {
  const violations = moduleGraphErrors(config.modules ?? {}).map((error) => `${config.plugin}: ${error}`)
  const pluginRoot = path.join(repoRoot, "plugins", config.plugin)
  const files = [
    ...(await sourceFiles(path.join(pluginRoot, "src"))),
    ...(await sourceFiles(path.join(pluginRoot, "contract"))),
  ]
  for (const absolute of files) {
    const file = path.relative(repoRoot, absolute).split(path.sep).join("/")
    violations.push(...violationsFor(config, file, await readFile(absolute, "utf8")))
  }
  const moduleDirs = await readdir(path.join(pluginRoot, "src", "modules"), { withFileTypes: true }).catch(() => [])
  for (const entry of moduleDirs)
    if (entry.isDirectory() && !Object.hasOwn(config.modules ?? {}, entry.name))
      violations.push(`plugins/${config.plugin}/src/modules/${entry.name}: module missing from the declared graph`)
  return { files: files.length, violations }
}
