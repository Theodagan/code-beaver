/** @jsxImportSource @opentui/solid */
import * as Solid from "solid-js"

export type BeaverSize = "full" | "head" | "title"
export const BEAVER_COLUMNS: Record<BeaverSize, number> = { full: 28, head: 20, title: 10 }
export const BEAVER_ROWS: Record<BeaverSize, number> = { full: 1, head: 1, title: 1 }
export const BEAVER_GLYPH = ["[o o]===="]
export const BEAVER_IMAGE = new URL("./beaver-eyes-tails.png", import.meta.url)

export function plain(env: Record<string, string | undefined> = process.env) {
  return env.NO_COLOR !== undefined && env.NO_COLOR !== ""
}

/** Generated friendly beaver with one paddle tail, cropped to one terminal row.
 *  Auto uses terminal images when available and OpenTUI's block fallback otherwise. */
export function Beaver(props: { size?: BeaverSize; color?: string }) {
  const [failed, setFailed] = Solid.createSignal(false)
  return (
    <box id="cb-beaver" width={BEAVER_COLUMNS[props.size ?? "full"]} height={1} flexShrink={0}>
      <Solid.Show when={!plain() && !failed()} fallback={
        <text fg={props.color} wrapMode="none" selectable={false}>{BEAVER_GLYPH[0]}</text>
      }>
        <image id="cb-beaver-image" source={BEAVER_IMAGE} width="100%" height={1} fit="cover" protocol="auto" onError={() => setFailed(true)} />
      </Solid.Show>
    </box>
  )
}
