import { readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

export type AgentInstructionFiles = Record<string, string[]>

/** Explicitly configured private files extend native agent prompts without copying the public definition. */
export async function loadAgentInstructions(files: AgentInstructionFiles = {}, directory: string) {
  return Object.fromEntries(
    await Promise.all(
      Object.entries(files).map(async ([id, paths]) => {
        if (!Array.isArray(paths) || paths.some((file) => typeof file !== "string" || !file.trim()))
          throw new Error(`agentInstructions.${id} must be an array of file paths`)
        const texts = await Promise.all(
          paths.map(async (file) => {
            const expanded = file.startsWith("~/") ? path.join(os.homedir(), file.slice(2)) : file
            return readFile(path.resolve(directory, expanded), "utf8")
          }),
        )
        return [id, texts.join("\n\n")]
      }),
    ),
  ) as Record<string, string>
}

export function applyAgentInstructions(
  context: { agent: string; system: { text: string }[] },
  instructions: Record<string, string>,
) {
  const text = instructions[context.agent]
  if (text) context.system.push({ text })
}

/**
 * The plugin's own instruction for every agent (finding resolution), added once per request. Skipped
 * when the request already carries it, e.g. from an `instructions` entry an earlier installer wrote.
 */
export function applySharedInstruction(context: { system: { text: string }[] }, text: string) {
  const heading = text.split("\n", 1)[0]!.trim()
  if (!text.trim() || context.system.some((part) => part.text.includes(heading))) return
  context.system.push({ text })
}
