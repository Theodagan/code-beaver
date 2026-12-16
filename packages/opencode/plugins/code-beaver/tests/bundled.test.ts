// The skills this package ships are registered from their SKILL.md files; a person's own skill
// with the same id wins.
import { describe, expect, test } from "bun:test"
import { addBundledSkills, bundledSkills, parseSkill } from "../src/hosts/opencode/bundled.ts"

describe("bundled skills", () => {
  test("every shipped skill parses with a name, a description and a body", () => {
    const skills = bundledSkills()
    expect(skills.map((s) => s.id).sort()).toEqual(
      expect.arrayContaining([
        "code-beaver-context",
        "code-beaver-detailed",
        "code-beaver-diff",
        "code-beaver-export-findings",
        "code-beaver-findings",
        "code-beaver-report",
        "code-beaver-review",
        "code-beaver-explain",
        "stormy-brainstorm",
      ]),
    )
    expect(skills).toHaveLength(12)
    for (const skill of skills) {
      expect(skill.description?.length ?? 0).toBeGreaterThan(10)
      expect(skill.content.startsWith("---")).toBe(false)
      expect(skill.path.endsWith("/SKILL.md")).toBe(true)
    }
  })
  test("folded and quoted YAML descriptions retain their native meaning", () => {
    const skill = parseSkill(
      "/x/folded/SKILL.md",
      "---\nname: folded\ndescription: >-\n  A meaningful description\n  continued on another line.\n---\nbody",
    )
    expect(skill.description).toBe("A meaningful description continued on another line.")
    expect(
      parseSkill("/x/quoted/SKILL.md", '---\nname: quoted\ndescription: "Text: with a colon"\n---\nbody').description,
    ).toBe("Text: with a colon")
  })
  test("an existing skill of the same id is kept", () => {
    const added: string[] = []
    const ids = addBundledSkills(
      {
        get: (id) => (id === "code-beaver-review" ? { id } : undefined),
        add: (skill) => void added.push((skill as { id: string }).id),
      },
      [
        parseSkill("/x/code-beaver-review/SKILL.md", "---\nname: code-beaver-review\ndescription: d\n---\nbody"),
        parseSkill("/x/other/SKILL.md", "no front matter"),
      ],
    )
    expect(ids).toEqual(["other"])
    expect(added).toEqual(["other"])
  })
})
