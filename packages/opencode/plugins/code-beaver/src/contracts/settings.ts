import type { CheckoutSettings } from "./review"

/** Checkout overrides take precedence; defaults are never persisted into the checkout. */
export function mergeSettings(checkout: CheckoutSettings, defaults: Partial<CheckoutSettings> = {}): CheckoutSettings {
  const defined = (value: Partial<CheckoutSettings>) =>
    Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined))
  const keys: (keyof CheckoutSettings)[] = [
    "findingRetentionDays",
    "reviewDissolveDays",
    "reviewerId",
    "planAgent",
    "taskAgent",
    "fixNowAgent",
    "base",
    "display",
    "reportLanguage",
    "dispatchModelProviders",
    "explainerOutputs",
  ]
  const allowedDefaults = Object.fromEntries(
    keys.filter((key) => defaults[key] !== undefined).map((key) => [key, defaults[key]]),
  )
  const merged: CheckoutSettings = { ...allowedDefaults, ...defined(checkout) }
  if (defaults.display || checkout.display)
    merged.display = {
      ...defaults.display,
      ...Object.fromEntries(Object.entries(checkout.display ?? {}).filter(([, value]) => value !== undefined)),
    }
  return structuredClone(merged)
}
