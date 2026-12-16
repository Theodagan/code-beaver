import type {
  CheckoutSettings,
  FindingDispositionInput,
  FixChoice,
  FixDirective,
  ReviewFinding,
} from "../../../contracts/review"
import { reviewState, type CheckoutContext } from "../domain/checkout-state.ts"
import { transitionFinding } from "../domain/review-state.ts"
import { deadline } from "../../../contracts/review-policy.ts"
import { mergeSettings } from "../../../contracts/settings"
import type { ReviewStore } from "../ports/review-store.ts"

export interface ActionContext {
  actor: string
  at: number
}

export interface FindingsPorts {
  store: ReviewStore
  /** Plugin options from opencode.json that provide defaults for checkout settings. */
  pluginOptions?: Partial<CheckoutSettings>
}

export function createFindingsService({ store, pluginOptions }: FindingsPorts, now: () => number = Date.now) {
  return {
    async reportResolved(
      checkout: CheckoutContext,
      input: {
        expectedCheckoutId: string
        expectedEpoch: number
        actionID: string
        findings: { findingId: string; expectedVersion: number }[]
      },
      actor: string,
      historyNote?: string,
    ) {
      if (input.expectedCheckoutId !== checkout.checkoutId) throw new Error("Branch changed; resolution rejected")
      if (!actor.trim() || !input.actionID.trim() || !input.findings.length)
        throw new Error("Actor, action ID and findings are required")
      const results: { findingId: string; resolved: boolean; error?: string }[] = []
      const note = historyNote?.trim() || "Implementer-reported resolution; not reviewer-checked"
      for (const item of input.findings) {
        try {
          await store.mutate(checkout, undefined, (state) => {
            if ((state.epoch ?? 0) !== input.expectedEpoch) throw new Error("Checkout was reset")
            const receipt = `${actor}:${input.actionID}:${item.findingId}`
            if (state.resolutionReceipts?.some((saved) => saved.id === receipt)) {
              const current = requireFinding(state.findings, item.findingId)
              if (current.state !== "fixed")
                throw new Error(
                  `Resolution previously reported; current disposition is ${current.state}. No newer decision was overwritten`,
                )
              return
            }
            const finding = requireFinding(state.findings, item.findingId)
            if (finding.version !== item.expectedVersion) throw new Error("Finding changed; refresh before resolving")
            if (!["open", "fixed"].includes(finding.state))
              throw new Error("Ignored/deferred findings require user triage")
            const at = now()
            finding.state = "fixed"
            finding.lastFixedAt = at
            finding.resolution = { kind: "reported", actor, at }
            finding.history.push({
              state: "fixed",
              actor,
              at,
              reason: note,
            })
            finding.version += 1
            ;(state.resolutionReceipts ??= []).push({ id: receipt, findingId: finding.id, at })
          })
          results.push({ findingId: item.findingId, resolved: true })
        } catch (cause) {
          results.push({
            findingId: item.findingId,
            resolved: false,
            error: cause instanceof Error ? cause.message : String(cause),
          })
        }
      }
      return { results }
    },
    async get(checkout: CheckoutContext) {
      const state = reviewState(await store.get(checkout))
      return { ...state, settings: mergeSettings(state.settings, pluginOptions) }
    },

    async updateSettings(
      checkout: CheckoutContext,
      expectedRevision: number,
      options: Partial<CheckoutSettings> & { base: string },
    ) {
      const { base, display, reportLanguage, dispatchModelProviders } = options
      const durations = {
        findingRetentionDays: options.findingRetentionDays,
        reviewDissolveDays: options.reviewDissolveDays,
      }
      if (display && Object.values(display).some((value) => typeof value !== "boolean"))
        throw new Error("Display preferences must be booleans")
      if (reportLanguage && !["english", "french"].includes(reportLanguage))
        throw new Error("Report language must be english or french")
      if (options.explainerOutputs && (!options.explainerOutputs.length || options.explainerOutputs.some((format) => !["html", "excalidraw", "markdown"].includes(format))))
        throw new Error("Explainer outputs must include html, excalidraw and/or markdown")
      for (const days of Object.values(durations ?? {})) if (days !== undefined) deadline(now(), days)
      const { state } = await store.mutate(checkout, expectedRevision, (current) => {
        // Agent roles are optional; setting to undefined (an empty picker choice) falls back
        // to the dynamic resolver, so clearing removes the stored id.
        for (const key of ["reviewerId", "planAgent", "taskAgent", "fixNowAgent"] as const)
          if (key in options) {
            if (options[key]) current.settings[key] = options[key]
            else delete current.settings[key]
          }
        if (base.trim()) current.settings.base = base.trim()
        else delete current.settings.base
        if (display) current.settings.display = { ...current.settings.display, ...display }
        if (options.explainerOutputs) current.settings.explainerOutputs = [...new Set(options.explainerOutputs)]
        if ("reportLanguage" in options) {
          if (reportLanguage) current.settings.reportLanguage = reportLanguage
          else delete current.settings.reportLanguage
        }
        if (durations?.findingRetentionDays !== undefined)
          current.settings.findingRetentionDays = durations.findingRetentionDays
        if (durations?.reviewDissolveDays !== undefined)
          current.settings.reviewDissolveDays = durations.reviewDissolveDays
        if (dispatchModelProviders !== undefined)
          if (dispatchModelProviders.length) current.settings.dispatchModelProviders = [...dispatchModelProviders]
          else delete current.settings.dispatchModelProviders
      })
      return { revision: state.revision, settings: mergeSettings(state.settings, pluginOptions) }
    },

    async setDirective(
      checkout: CheckoutContext,
      findingId: string,
      expectedRevision: number,
      directive: Omit<FixDirective, "updatedAt">,
      expectedEpoch?: number,
    ) {
      const { state, result } = await store.mutate(checkout, expectedRevision, (current) => {
        if (expectedEpoch !== undefined && expectedEpoch !== (current.epoch ?? 0))
          throw new Error("Checkout was reset; refresh before saving instructions")
        const finding = requireFinding(current.findings, findingId)
        if (finding.state !== "open") throw new Error("Only open findings accept fix instructions")
        if (directive.kind === "proposed" && directive.text !== finding.proposedFix && directive.text.trim())
          throw new Error("Proposed instructions must equal the original advice; otherwise use custom")
        // Saving new steering text selects it; clearing it falls back to the report's recommendation.
        if (!directive.text.trim() || directive.kind === "proposed") {
          if (finding.directive || finding.fixChoice !== "recommended") {
            delete finding.directive
            finding.fixChoice = "recommended"
            finding.version += 1
          }
          return finding
        }
        // Re-saving unchanged text keeps an explicit "recommended" choice.
        if (finding.directive?.kind === directive.kind && finding.directive.text === directive.text) return finding
        finding.directive = { ...directive, updatedAt: now() }
        finding.fixChoice = "steering"
        finding.version += 1
        return finding
      })
      return { revision: state.revision, finding: result }
    },

    async disposition(
      checkout: CheckoutContext,
      expectedRevision: number,
      input: Omit<FindingDispositionInput, "checkoutId">,
      context: ActionContext,
    ) {
      if (context.actor !== "user") throw new Error("Only the user may change a finding disposition")
      const { state, result } = await store.mutate(checkout, expectedRevision, (current) => {
        const finding = requireFinding(current.findings, input.findingId)
        if (finding.version !== input.expectedVersion)
          throw new Error("Finding changed; refresh before updating its state")
        if (input.state === "open" && finding.state !== "ignored")
          throw new Error("Only an ignored finding can be restored")
        transitionFinding(finding, {
          state: input.state,
          actor: context.actor,
          reason: input.reason,
          at: context.at,
        })
        return finding
      })
      return { revision: state.revision, finding: result }
    },

    /** Chooses which fix a dispatch sends. Steering text stays in the verbatim directive store. */
    async setFixChoice(
      checkout: CheckoutContext,
      input: { findingId: string; choice: FixChoice; expectedVersion: number },
    ) {
      if (input.choice !== "recommended" && input.choice !== "steering")
        throw new Error("Fix choice must be recommended or steering")
      const { state, result } = await store.mutate(checkout, undefined, (current) => {
        const finding = requireFinding(current.findings, input.findingId)
        if (finding.version !== input.expectedVersion)
          throw new Error("Finding changed; refresh before choosing its fix")
        if (finding.state !== "open") throw new Error("Only open findings accept a fix choice")
        if (finding.fixChoice !== input.choice) {
          finding.fixChoice = input.choice
          finding.version += 1
        }
        return finding
      })
      return { revision: state.revision, finding: result }
    },

    purge(checkout: CheckoutContext, confirmed: boolean) {
      return store.purge(checkout, confirmed)
    },
  }
}

function requireFinding(findings: readonly ReviewFinding[], findingId: string): ReviewFinding {
  const finding = findings.find((item) => item.id === findingId)
  if (!finding) throw new Error("Finding expired or unavailable")
  return finding
}
