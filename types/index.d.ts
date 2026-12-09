/** One rate-limit window. */
export type Window = {
  /** Percent of the window used, rounded. */
  used: number
  /** When the window resets, epoch seconds; null when unknown. */
  resetsAt: number | null
}

/** The plan's limits; a window never reported is null. */
export type Limits = {
  fiveHour: Window | null
  sevenDay: Window | null
}

/** The live context window, as Claude Code measures it. */
export type ContextFill = {
  /**
   * Input tokens the last response was answered over; null until the first
   * response of the live window (a fresh or just compacted session).
   */
  tokens: number | null
  /**
   * The window compaction starts at, in tokens: the model's context window,
   * or the smaller one set with /autocompact.
   */
  window: number
}

/** The model and effort the status line command printed. */
export type Status = {
  /** Its display name ("Opus 5.5"). */
  model: string
  /** The level the next request will carry; null on a model without one. */
  effort: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'statusbar': {
      limits: Limits | null
      context: ContextFill | null
      status: Status | null
      /**
       * What the effort label's animation shows now: for `xhigh` the letter
       * the glint is on (-1 past the word), for `max` the rainbow's shift.
       */
      frame: number
      /** Counts the wall-clock minutes, to redraw the reset countdowns. */
      minute: number
      /**
       * Set once the session's state is filled in (limits, context). The state
       * starts over with a session (/resume, /clear), where no session.start
       * fires: false then, and the footer fills it in again.
       */
      seeded: boolean
      /**
       * How many columns the hint line under the prompt draws after the
       * permission mode's label (its separator counted): the right column
       * takes what the line leaves.
       */
      hint: number
      /**
       * The session's permission mode (`auto`, `plan`...), as of its last
       * prompt or turn's end; null before the first.
       */
      mode: string | null
      /**
       * The session's title and folder, as the status line last printed
       * them; null before it ran.
       */
      place: { title: string | null; folder: string | null } | null
      /**
       * How wide the footer's right column last drew, in columns: the title
       * and the folder take what it leaves.
       */
      right: number
    }
  }
}
