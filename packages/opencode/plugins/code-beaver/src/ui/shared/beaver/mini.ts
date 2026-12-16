// Legacy one-row beaver status glyphs; the sidebar no longer renders mascot artwork.

export type MiniState = "idle" | "working" | "failed" | "clean"

/** `•ᴥ•` at rest; blinks its eye while working (the gnaw); `×ᴥ×` failed; `^ᴥ^` clean. */
const FACES: Record<MiniState, readonly string[]> = {
  idle: ["•ᴥ•"],
  working: ["•ᴥ•", "•ᴥ◦"],
  failed: ["×ᴥ×"],
  clean: ["^ᴥ^"],
}

export function miniBeaver(state: MiniState, frame = 0): string {
  const faces = FACES[state]
  return faces[Math.abs(frame) % faces.length]
}

/** Milliseconds per gnaw step, the same pace as the pixel beaver. */
export const MINI_STEP_MS = 650
