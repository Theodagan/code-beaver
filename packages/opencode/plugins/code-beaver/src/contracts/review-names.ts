import { createHash } from "node:crypto"

// Memorable review identifiers in the style of Claude Code worktree names. The vocabulary is
// deliberately unrelated to the review scope (never "uncommitted", "base", branch or file names).
const ADJECTIVES = [
  "amber",
  "brisk",
  "calm",
  "clever",
  "cosmic",
  "crisp",
  "dapper",
  "eager",
  "fuzzy",
  "gentle",
  "glossy",
  "golden",
  "hazy",
  "jolly",
  "keen",
  "lively",
  "lucky",
  "mellow",
  "nimble",
  "plucky",
  "quiet",
  "rustic",
  "silky",
  "snappy",
  "sunny",
  "swift",
  "tidy",
  "velvet",
  "witty",
  "zesty",
  "bouncy",
  "breezy",
  "cheery",
  "dusty",
  "frosty",
  "giddy",
  "humble",
  "misty",
  "peppy",
  "spry",
]
const MODIFIERS = [
  "dancing",
  "gliding",
  "humming",
  "leaping",
  "napping",
  "painting",
  "roaming",
  "singing",
  "sailing",
  "skating",
  "sketching",
  "soaring",
  "spinning",
  "wandering",
  "whistling",
  "juggling",
  "drifting",
  "tumbling",
  "twirling",
  "weaving",
]
const NOUNS = [
  "badger",
  "beaver",
  "bison",
  "comet",
  "cricket",
  "dolphin",
  "falcon",
  "ferret",
  "finch",
  "fox",
  "gecko",
  "heron",
  "ibis",
  "koala",
  "lemur",
  "lynx",
  "marmot",
  "newt",
  "otter",
  "owl",
  "panda",
  "penguin",
  "puffin",
  "quokka",
  "raven",
  "robin",
  "salmon",
  "sparrow",
  "tapir",
  "toucan",
  "walrus",
  "wombat",
  "yak",
  "zebra",
  "acorn",
  "biscuit",
  "bramble",
  "clover",
  "pebble",
  "willow",
]

const pick = <T>(list: readonly T[], n: number) => list[n % list.length]!

/**
 * A deterministic 2–3 word name for `seed` (hyphenated, lowercase) that is not in `taken`.
 * The same seed and taken set always give the same name, so a replayed publication keeps it.
 */
export function generateReviewName(seed: string, taken: Iterable<string> = []): string {
  const used = new Set([...taken].map((name) => name.trim().toLowerCase()))
  const digest = createHash("sha256").update(seed).digest()
  const a = digest.readUInt32BE(0)
  const b = digest.readUInt32BE(4)
  const c = digest.readUInt32BE(8)
  const threeWords = (digest[12]! & 1) === 1
  // Walk the candidate space deterministically until a free name appears.
  for (let step = 0; step < ADJECTIVES.length * NOUNS.length * MODIFIERS.length; step++) {
    const name = threeWords
      ? `${pick(ADJECTIVES, a + step)}-${pick(MODIFIERS, b + Math.floor(step / ADJECTIVES.length))}-${pick(NOUNS, c + step)}`
      : `${pick(ADJECTIVES, a + step)}-${pick(NOUNS, c + Math.floor(step / ADJECTIVES.length))}`
    if (!used.has(name)) return name
  }
  throw new Error("No unused review name is available")
}
