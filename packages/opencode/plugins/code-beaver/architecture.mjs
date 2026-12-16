// Code Beaver's architecture, as data for plugins/shared/kernel/guard.mjs.
// A new module edge or allowlist entry is a deliberate change here, not an
// import that happens to compile.

export const architecture = {
  plugin: "code-beaver",
  /** Module dependency graph (must stay acyclic). Cross-module imports go through `<module>/api.ts`. */
  modules: {
    findings: [],
    reviews: ["findings"],
    dispatch: ["findings", "reviews"],
    presentations: ["findings", "reviews"],
    patches: ["findings"],
    maintenance: ["findings", "reviews", "presentations"],
  },
  /** Shared `lib/` cores this plugin may use, and from which layers. */
  lib: {
    // The standalone deferred_issue_write host adapter uses the same writer;
    // it deliberately has no finding/session-service prerequisite.
    "lib/deferred-issue-write-io.mjs": ["driven", "hosts"],
  },
  /**
   * Legacy helpers still at the plugin root (kept for their transitive imports).
   * report.mjs is a pure report normalizer (no I/O), so the reviews application may call it.
   */
  root: {
    "report.mjs": ["application"],
    // Read-only Orca task listing for the dispatch tool's watch view (Orca transport).
    "orca-workers.mjs": ["driven"],
    // A typed marker error (no I/O) for preparation failures (owned artifacts, RPC errors).
    "prepare-error.mjs": ["application", "driven", "hosts"],
    "schema.mjs": ["hosts"],
  },
}
