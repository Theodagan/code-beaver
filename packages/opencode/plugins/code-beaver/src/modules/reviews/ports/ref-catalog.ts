import type { GitRef } from "../../../contracts/review"

/** Read-only listing of the checkout's branches and tags, for the base picker. */
export interface RefCatalog {
  /** Local branches, remote-tracking branches and tags; the remote default (`HEAD`) is flagged. */
  list(directory: string): Promise<GitRef[]>
}
