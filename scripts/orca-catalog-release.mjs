#!/usr/bin/env node
// Adds the tagged release of the Orca plugin to orca-catalog.json, the catalog Orca installs and
// updates `theodagan.code-beaver` from (`orca plugin catalog add Theodagan/code-beaver`).
//
// Run at the release tag, after the tag is pushed:  node scripts/orca-catalog-release.mjs
// It hashes HEAD the way Orca does (`orca plugin release-entry`), puts that release first, points
// the entry's source at the tag, validates the catalog, and leaves the file for you to commit.
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync, existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const CATALOG = path.join(ROOT, "orca-catalog.json")
const PLUGIN = "packages/orca"
const ID = "theodagan.code-beaver"
const OWNER_ID = 136432258 // github.com/Theodagan (numeric ids survive renames)
const REPOSITORY = "https://github.com/Theodagan/code-beaver.git"

const run = (file, args) => execFileSync(file, args, { cwd: ROOT, encoding: "utf8" })

const manifest = JSON.parse(readFileSync(path.join(ROOT, PLUGIN, "orca-plugin.json"), "utf8"))
const tag = `v${manifest.version}`
const head = run("git", ["rev-parse", "HEAD"]).trim()
const tagged = run("git", ["rev-parse", `${tag}^{commit}`]).trim()
if (head !== tagged) throw new Error(`HEAD ${head} is not the release tag ${tag} (${tagged}); check out the tag first`)
const remote = run("git", ["ls-remote", "--tags", "origin", tag]).trim()
if (!remote) throw new Error(`${tag} is not pushed; Orca fetches the release from GitHub`)

const { result } = JSON.parse(run("orca", ["plugin", "release-entry", PLUGIN, "--json"]))
if (result.entry.version !== manifest.version || result.entry.commit !== head)
  throw new Error(`release-entry describes ${result.entry.version}@${result.entry.commit}, expected ${manifest.version}@${head}`)

const catalog = existsSync(CATALOG)
  ? JSON.parse(readFileSync(CATALOG, "utf8"))
  : {
      $schema: "https://raw.githubusercontent.com/stablyai/orca/main/schemas/plugins/orca-catalog.v2.schema.json",
      catalogVersion: 2,
      name: "Code Beaver",
      owner: "Theodagan",
      plugins: [],
    }
let plugin = catalog.plugins.find((entry) => entry.id === ID)
if (!plugin) catalog.plugins.push((plugin = { id: ID, ownerId: OWNER_ID, releases: [] }))
plugin.source = { kind: "git", url: REPOSITORY, ref: `refs/tags/${tag}`, path: result.sourcePath ?? PLUGIN }
plugin.description = manifest.description
// Newest first; Orca installs the first release whose minimumOrca it meets.
plugin.releases = [
  { ...result.entry, license: manifest.license, repository: REPOSITORY.replace(/\.git$/, ""), updatedAt: new Date().toISOString() },
  ...plugin.releases.filter((release) => release.version !== manifest.version),
]
writeFileSync(CATALOG, `${JSON.stringify(catalog, null, 2)}\n`)
console.log(run("orca", ["plugin", "validate", CATALOG]).trim().split("\n")[0])
console.log(`orca-catalog.json: ${ID} ${manifest.version} (${head.slice(0, 7)}) first of ${plugin.releases.length}`)
