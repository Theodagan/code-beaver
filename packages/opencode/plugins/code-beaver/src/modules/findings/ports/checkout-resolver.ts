import type { CheckoutContext } from "../domain/checkout-state.ts"

/** Resolves a directory to its canonical checkout identity (Git top level when there is one). */
export interface CheckoutResolver {
  resolve(directory: string): Promise<CheckoutContext>
}
