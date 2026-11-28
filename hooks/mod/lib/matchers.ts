// Hook matchers the features share. A matcher is a string or a regular expression, never an array: newer Claude Code
// releases no longer type array matchers, and a regex means the same on the pinned and the newest release.

/** Every way a turn ends: `turn.complete`'s `reason`. */
export const TURN_ENDS = /^(answer|aborted|error|refusal)$/
