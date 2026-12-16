import { lstat, mkdir, readdir, readlink, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const agentsDirectory = fileURLToPath(
  new URL("../agents/", import.meta.url),
);

/** Install native definitions without touching config or replacing an existing agent. */
export async function installAgents(
  target,
  { dryRun = false, source = agentsDirectory } = {},
) {
  const files = (await readdir(source))
    .filter((file) => /^(Sherlock|debug|hound)\.md$/.test(file))
    .sort();
  const plan = [];
  for (const file of files) {
    const from = path.resolve(source, file);
    const to = path.resolve(target, file);
    const existing = await lstat(to).catch((error) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (existing) {
      if (
        existing.isSymbolicLink() &&
        path.resolve(path.dirname(to), await readlink(to)) === from
      ) {
        plan.push({ file, status: "installed" });
        continue;
      }
      throw new Error(
        `Refusing to replace ${to}; move it yourself or choose another --target directory`,
      );
    }
    plan.push({ file, status: "link", from, to });
  }
  // Preflight every destination before making any change.
  if (!dryRun) {
    await mkdir(target, { recursive: true });
    for (const entry of plan)
      if (entry.status === "link") await symlink(entry.from, entry.to);
  }
  return plan;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    const args = process.argv.slice(2);
    let target = path.join(
      process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"),
      "opencode",
      "agents",
    );
    let dryRun = false;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--dry-run") dryRun = true;
      else if (
        args[i] === "--target" &&
        args[i + 1] &&
        !args[i + 1].startsWith("--")
      )
        target = args[++i];
      else
        throw new Error(
          "Usage: node scripts/install-agents.mjs [--target <agents-directory>] [--dry-run]",
        );
    }
    for (const entry of await installAgents(target, { dryRun }))
      console.log(`${entry.status}: ${entry.file}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
