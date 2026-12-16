// The TUI fixtures describe reviews published on 2026-10-25 (ui-fixtures-v2.tsx, S1_REVIEW_AT).
// Reviews dissolve after 15 days, so the suite runs on the fixtures' own day: the clock starts
// 2 hours after that publication and keeps ticking (wait loops based on Date.now() still end).
const RealDate = Date
const offset = RealDate.now() - new RealDate(2026, 9, 25, 16, 2).getTime()

class ShiftedDate extends RealDate {
  constructor(...args: ConstructorParameters<typeof RealDate> | []) {
    if (args.length === 0) super(RealDate.now() - offset)
    else super(...(args as ConstructorParameters<typeof RealDate>))
  }
  static override now() {
    return RealDate.now() - offset
  }
}

globalThis.Date = ShiftedDate as DateConstructor
