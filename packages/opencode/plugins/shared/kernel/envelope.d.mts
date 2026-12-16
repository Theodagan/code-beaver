export interface Ok<T> {
  readonly status: "ok"
  readonly data: T
}
export interface Refused {
  readonly status: "refused"
  readonly code: string
  readonly message: string
}
export interface Unavailable {
  readonly status: "unavailable"
  readonly reason: string
}
export type Envelope<T> = Ok<T> | Refused | Unavailable

export declare function ok<T>(data: T): Ok<T>
export declare function refused(code: string, message?: string): Refused
export declare function unavailable(reason?: string): Unavailable
export declare function isEnvelope(value: unknown): value is Envelope<unknown>
export declare function isOk<T>(value: Envelope<T> | unknown): value is Ok<T>
export declare function isRefused(value: unknown): value is Refused
export declare function isUnavailable(value: unknown): value is Unavailable
