import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { expect, test } from "bun:test"
import { createReportExportService, exportSlug } from "../src/modules/presentations/application/report-export-service"
import { createReportExporter } from "../src/modules/presentations/adapters/driven/report-exporter.adapter"
import type { CheckoutContext, CheckoutState, ReviewStore } from "../src/modules/findings/api"
import type { ReviewSnapshot } from "../src/contracts/review"

let runs = 0
const now = () => Date.UTC(2026, 10, 1)

/** Minimal store stub: only `get` is read by the export service. */
function stubStore(state: Pick<CheckoutState, "reviews"> & { settings?: CheckoutState["settings"] }): ReviewStore {
  return {
    get: async () => ({
      reviews: [],
      reviewRequests: [],
      settings: { reviewerId: "Sherlock" },
      findings: [],
      dispatches: [],
      patchAttempts: [],
      browserReviews: [],
      deferredRequests: [],
      artifacts: [],
      revision: 0,
      nextFindingNumber: 1,
      checkoutId: "cb",
      canonicalDirectory: "/work/checkout",
      ...state,
    }),
  } as unknown as ReviewStore
}

function publication(overrides: Partial<ReviewSnapshot>): ReviewSnapshot {
  return {
    id: `CB-R${++runs}`,
    checkoutId: "cb",
    sourceSessionId: "parent",
    scope: { mode: "uncommitted", base: "main", paths: [] },
    sourceFingerprint: "f",
    capturedPatch: "",
    changedFiles: [],
    createdAt: now(),
    expiresAt: Number.MAX_SAFE_INTEGER,
    summary: { counts: { High: 0, Medium: 0, Low: 0 }, findingIds: [] },
    ...overrides,
  }
}

const checkout: CheckoutContext = { checkoutId: "cb", canonicalDirectory: "" }

async function workdir() {
  const root = join(tmpdir(), `cbuxexport-${randomUUID()}`)
  await mkdir(root, { recursive: true })
  return root
}

const service = (storeState: Parameters<typeof stubStore>[0], root: string) =>
  createReportExportService({ store: stubStore(storeState), reports: createReportExporter() }, now)

test("the latest retained full report exports under docs/reports with the skill's filename", async () => {
  const root = await workdir()
  try {
    checkout.canonicalDirectory = root
    const run = service(
      {
        reviews: [
          publication({ id: "CB-R1", fullReport: "# Report body", headRef: "feature/main branch" }),
          publication({ id: "CB-R2", fullReport: "# Newer body", headRef: "8901234", createdAt: now() + 1000 }),
        ],
      },
      root,
    )
    const result = await run.export(checkout, {})
    expect(result.language).toBe("english")
    expect(result.reviewId).toBe("CB-R2")
    expect(result.path.endsWith(`docs/reports/2026-11-01-code-beaver-8901234-en.md`)).toBe(true)
    expect(await readFile(result.path, "utf8")).toBe("# Newer body")
  } finally {
    await rm(root, { recursive: true })
  }
})

test("collisions get a -2 suffix and never overwrite, and the export language comes from settings", async () => {
  const root = await workdir()
  try {
    checkout.canonicalDirectory = root
    await mkdir(join(root, "docs/reports"), { recursive: true })
    const existing = join(root, "docs/reports/2026-11-01-code-beaver-main-fr.md")
    await writeFile(existing, "#早就存在")
    const run = service(
      {
        reviews: [publication({ fullReport: "# Body", headRef: undefined, baseRef: "main" })],
        settings: { reviewerId: "Sherlock", reportLanguage: "french" },
      },
      root,
    )
    const result = await run.export(checkout, {})
    expect(result.language).toBe("french")
    expect(result.path.endsWith("2026-11-01-code-beaver-main-fr-2.md")).toBe(true)
    expect(await readFile(existing, "utf8")).toBe("#早就存在")
    expect((await stat(result.path)).isFile()).toBe(true)
  } finally {
    await rm(root, { recursive: true })
  }
})

test("a snapshot without stored report evidence builds the skill's structure in the asked language", async () => {
  const root = await workdir()
  try {
    checkout.canonicalDirectory = root
    const finding = {
      id: "CB-0901",
      severity: "High" as const,
      title: "Keep evidence",
      file: "src/a.ts",
      line: "1-2",
      context: "ctx text",
      problem: "prob text",
      violation: "rule text",
      proposedFix: "fix text",
      risks: ["risk one"],
    } as NonNullable<ReviewSnapshot["findings"]>[number]
    const run = service(
      {
        reviews: [
          publication({
            id: "CB-R9",
            fullReport: undefined,
            findings: [finding],
            testingAdvice: ["measure output"],
          }),
        ],
      },
      root,
    )
    const result = await run.export(checkout, { reviewId: "CB-R9" })
    const body = await readFile(result.path, "utf8")
    expect(body).toContain("# Code Review Findings")
    expect(body).toContain("- **Branch**: unknown")
    expect(body).toContain("### [High] Keep evidence")
    expect(body).toContain("- measure output")
    // The requested language builds the French structure.
    const french = await run.export(checkout, { reviewId: "CB-R9", language: "french" })
    const second = await readFile(french.path, "utf8")
    expect(second).toContain("# Constats de revue de code")
    expect(second).toContain("- **Langue** : Français")
    expect(second).toContain("### [Élevé] Keep evidence")
    expect(second).not.toBe(body)
  } finally {
    await rm(root, { recursive: true })
  }
})

test("exportDocument travels verbatim when no full report exists", async () => {
  const root = await workdir()
  try {
    checkout.canonicalDirectory = root
    const run = service(
      { reviews: [publication({ id: "CB-R5", fullReport: undefined, exportDocument: "# Digest" })] },
      root,
    )
    const result = await run.export(checkout, { reviewId: "CB-R5" })
    expect(result.path.endsWith("2026-11-01-code-beaver-uncommitted-en.md")).toBe(true)
    expect(await readFile(result.path, "utf8")).toBe("# Digest")
  } finally {
    await rm(root, { recursive: true })
  }
})

test("slug falls back to review when no ref or scope mode exists", () => {
  expect(exportSlug({ headRef: "refs/heads/a b", baseRef: "main", scope: { mode: "uncommitted" } })).toBe(
    "refs-heads-a-b",
  )
  expect(exportSlug({ baseRef: "origin/main", scope: { mode: "uncommitted" } })).toBe("origin-main")
  expect(exportSlug({ scope: { mode: "no-diff" } })).toBe("no-diff")
  expect(exportSlug({})).toBe("review")
})

const evidence = (id: string, title: string) =>
  ({
    id,
    severity: "Medium" as const,
    title,
    file: "src/b.ts",
    line: 7,
    context: `${id} context`,
    problem: `${id} problem`,
    violation: "",
    proposedFix: `${id} fix`,
  }) as NonNullable<ReviewSnapshot["findings"]>[number]

test("a rendered review export lists resolved findings with their current status from the checkout", async () => {
  const root = await workdir()
  try {
    checkout.canonicalDirectory = root
    const run = service(
      {
        reviews: [
          publication({
            id: "CB-R20",
            dissolvedAt: now(),
            summary: { counts: { High: 0, Medium: 2, Low: 0 }, findingIds: ["CB-1", "CB-2"] },
            findings: [evidence("CB-1", "Still open"), evidence("CB-2", "Was fixed")],
          }),
        ],
        findings: [
          { ...evidence("CB-1", "Still open"), state: "open" },
          {
            ...evidence("CB-2", "Was fixed"),
            state: "fixed",
            resolution: { kind: "reported", actor: "user", at: now() },
          },
        ],
      } as never,
      root,
    )
    const body = await readFile((await run.export(checkout, { reviewId: "CB-R20" })).path, "utf8")
    const [open, resolved] = body.split("## Resolved Findings")
    expect(open).toContain("Still open")
    expect(open).not.toContain("Was fixed")
    expect(resolved).toContain("Was fixed")
    expect(resolved).toContain("Status: Resolved · reported by user · 2026-11-01")
  } finally {
    await rm(root, { recursive: true })
  }
})

test("a multi-selection exports the chosen findings, any state, with their source review", async () => {
  const root = await workdir()
  try {
    checkout.canonicalDirectory = root
    const run = service(
      {
        reviews: [
          publication({
            id: "CB-R30",
            name: "Auth pass",
            headRef: "feature/auth",
            summary: { counts: { High: 0, Medium: 2, Low: 0 }, findingIds: ["CB-1", "CB-2"] },
          }),
        ],
        findings: [
          { ...evidence("CB-1", "First"), state: "fixed", lastFixedAt: now() },
          { ...evidence("CB-2", "Second"), state: "open" },
          { ...evidence("CB-3", "Unselected"), state: "fixed" },
        ],
        settings: { reviewerId: "Sherlock", reportLanguage: "french" },
      } as never,
      root,
    )
    const result = await run.exportFindings(checkout, { findingIds: ["CB-1", "CB-2"] })
    expect(result.path.endsWith("docs/reports/2026-11-01-code-beaver-findings-2-fr.md")).toBe(true)
    const body = await readFile(result.path, "utf8")
    expect(body).toContain("# Sélection de constats de revue de code")
    expect(body).toContain("**Branche** : feature/auth")
    expect(body).toContain("Statut: Résolu")
    expect(body).toContain("Statut: Ouvert")
    expect(body).toContain("Revue: Auth pass")
    expect(body).not.toContain("Unselected")
    await expect(run.exportFindings(checkout, { findingIds: ["CB-9"] })).rejects.toThrow("CB-9")
    await expect(run.exportFindings(checkout, { findingIds: [] })).rejects.toThrow("at least one")
  } finally {
    await rm(root, { recursive: true })
  }
})
