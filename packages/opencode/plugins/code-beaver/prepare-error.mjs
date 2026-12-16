/** A known viewer-preparation failure whose message is safe to show the user as is. */
export class PrepareError extends Error {
  constructor(message) {
    super(message)
    this.name = "PrepareError"
  }
}
