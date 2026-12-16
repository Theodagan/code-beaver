import { describe, expect, test } from "bun:test"
import { changeFiles, changeTreeRows, leadSentence, treeCut, wrapWords } from "../src/ui/state/report-layout"

describe("report layout", () => {
  test("the lead is the first sentence; no sentence break keeps the whole text as the lead", () => {
    expect(leadSentence("One thing broke. Two more were fine.")).toEqual({
      lead: "One thing broke.",
      rest: "Two more were fine.",
    })
    expect(leadSentence("Two **risky** paths.")).toEqual({ lead: "Two **risky** paths.", rest: "" })
    expect(leadSentence(`${"x".repeat(300)}. Rest.`).lead).toBe("")
  })

  test("wraps by words within the width and splits words longer than a line", () => {
    expect(wrapWords("aaa bbb ccc", 7)).toEqual(["aaa bbb", "ccc"])
    expect(wrapWords("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"])
    expect(wrapWords("a\nb", 10)).toEqual(["a", "b"])
  })

  test("splits a change's file list and reads deleted / new tags", () => {
    expect(changeFiles("`screens/a.ts`; screens/b.ts (deleted), c.ts (new)")).toEqual([
      { path: "screens/a.ts" },
      { path: "screens/b.ts", tag: "deleted" },
      { path: "c.ts", tag: "new" },
    ])
  })

  test("a tree with compacted folders, each purpose once under its files, and a note for a split change", () => {
    const { rows, files } = changeTreeRows(
      [
        { file: "src/ui/screens/board.ts; src/ui/screens/dashboard.ts", purpose: "Tabs become Features." },
        { file: "src/ui/screens/specs.ts (deleted); src/ui/surfaces/panel.ts", purpose: "Reuse the panel." },
      ],
      60,
    )
    expect(files).toBe(4)
    expect(rows.map((row) => `${row.prefix}${row.text}${row.tag ? ` ${row.tag}` : ""}`)).toEqual([
      "src/ui/",
      "├─ screens/",
      "│  ├─ board.ts",
      "│  ├─ dashboard.ts",
      "│  │    Tabs become Features.",
      "│  └─ specs.ts deleted",
      "│       Reuse the panel.",
      "└─ surfaces/",
      "   └─ panel.ts",
      "        ≡ same change as specs.ts",
    ])
  })

  test("a collapsed tree never stops inside a purpose", () => {
    const { rows } = changeTreeRows(
      [
        { file: "a.ts", purpose: "word ".repeat(40) },
        { file: "b.ts", purpose: "x" },
      ],
      20,
    )
    expect(rows[1].kind).toBe("purpose")
    expect(treeCut(rows, 2)).toBe(rows.findIndex((row) => row.text === "b.ts"))
    expect(treeCut(rows, 100)).toBe(rows.length)
  })
})
