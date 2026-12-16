/** Plugin-owned temporary artifact trees, marked so only their owner may remove them. */
export interface OwnedArtifacts {
  create(checkoutId: string, requestId: string): Promise<string>
  /** Writes a new file (never overwriting) inside an owned root; returns its path. */
  writeFile(root: string, name: string, content: string): Promise<string>
  /** Removes an exact, marked root; a missing root is not an error. */
  remove(root: string, checkoutId: string, requestId: string): Promise<void>
}
