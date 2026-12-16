import type { CodeHistoryResult } from "../../../contracts/review"
export type { CodeHistoryResult } from "../../../contracts/review"
export interface CodeHistory {
  version?(directory: string, file: string, signal?: AbortSignal): Promise<string>
  read(
    directory: string,
    file: string,
    line: number | string,
    head?: string,
    signal?: AbortSignal,
  ): Promise<CodeHistoryResult>
}
