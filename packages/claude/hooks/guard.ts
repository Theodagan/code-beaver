// What a reviewer subagent may run. It reads source and talks to Code Beaver; nothing else.

export const REVIEWER = 'code-beaver:reviewer'

/** Tools that change nothing (the last one hands the answer back). `Bash` is judged by `refuseCommand`. */
export const READING_TOOLS: readonly string[] = ['Read', 'Glob', 'Grep', 'SubagentHandback']

/** `code-beaver` subcommands a reviewer needs. No `call`, `resolve`, `stop` or `daemon`. */
const SUBCOMMANDS: readonly (readonly string[])[] = [
  ['review', 'brief'],
  ['review', 'source'],
  ['review', 'publish'],
  ['finding'],
  ['findings'],
  ['assess'],
  ['help'],
  ['version'],
]

const SEARCHERS: readonly string[] = ['ls', 'grep']

/**
 * The words of one shell command, or null when the line could do more than run
 * that one command: any operator, redirection, substitution or expansion.
 */
function words(line: string): string[] | null {
  const out: string[] = []
  let word: string | null = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (c === ' ' || c === '\t') {
      if (word !== null) out.push(word)
      word = null
    } else if (c === "'") {
      const end = line.indexOf("'", i + 1)
      if (end < 0) return null
      word = (word ?? '') + line.slice(i + 1, end)
      i = end
    } else if (c === '"') {
      const end = line.indexOf('"', i + 1)
      const inside = line.slice(i + 1, end)
      if (end < 0 || /[$`\\!]/.test(inside)) return null
      word = (word ?? '') + inside
      i = end
    } else if (c === '\\') {
      // Only the daemon's own quoting of an apostrophe: '\''
      if (line[i + 1] !== "'") return null
      word = (word ?? '') + "'"
      i++
    } else if (/[;&|<>()$`{}*?#!\n\r]/.test(c)) {
      return null
    } else {
      word = (word ?? '') + c
    }
  }
  if (word !== null) out.push(word)
  return out
}

/**
 * A quoted heredoc (`<<'END'`) feeding the command's input: the first line without
 * it, or null when anything follows the closing delimiter.
 */
function withoutHeredoc(command: string): string | null {
  const newline = command.indexOf('\n')
  if (newline < 0) return command
  const head = command.slice(0, newline)
  const opening = /\s*<<\s*'([A-Za-z_][A-Za-z0-9_]*)'\s*$/.exec(head)
  if (!opening) return null
  const body = command.slice(newline + 1).replace(/\n+$/, '').split('\n')
  if (body.indexOf(opening[1]!) !== body.length - 1) return null
  return head.slice(0, opening.index)
}

/** Why a reviewer may not run `command`, or null when it may. */
export function refuseCommand(command: string, binaries: readonly string[]): string | null {
  const refusal =
    'Code Beaver reviews are read-only: run one `code-beaver` review, finding or assess command ' +
    "(publish with `<<'EOF'` on standard input), or `grep` / `ls`, with no pipes, redirections or chaining."
  const trimmed = command.trim()
  const line = withoutHeredoc(trimmed)
  if (line === null) return refusal
  const argv = words(line)
  if (!argv || argv.length === 0) return refusal
  const [program, ...rest] = argv as [string, ...string[]]
  if (SEARCHERS.includes(program)) return line === trimmed ? null : refusal
  if (!binaries.includes(program)) return refusal
  const allowed = SUBCOMMANDS.find(parts => parts.every((part, i) => rest[i] === part))
  if (!allowed) return refusal
  if (line !== trimmed && !(allowed[0] === 'review' && allowed[1] === 'publish')) return refusal
  return null
}
