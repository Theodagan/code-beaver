/** Preserve actual filesystem paths; encode URI syntax only in hyperlink targets. */
export function filePath(directory: string | undefined, file: string) {
  return file.startsWith("/") || !directory ? file : `${directory.replace(/\/$/, "")}/${file}`
}

/** Split a display path into its directory prefix and basename, so the two can be toned separately. */
export function splitDir(path: string): { dir: string; base: string } {
  const at = path.lastIndexOf("/")
  if (at < 0) return { dir: "", base: path }
  return { dir: path.slice(0, at + 1), base: path.slice(at + 1) }
}

export function fileHref(path: string, line?: number | string) {
  const range = /^(\d+)(?:[-–:](\d+))?$/.exec(String(line ?? "").trim())
  const fragment = range ? `#L${range[1]}${range[2] ? `-L${range[2]}` : ""}` : ""
  return `file://${path.split("/").map(encodeURIComponent).join("/")}${fragment}`
}
