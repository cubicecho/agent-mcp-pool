/**
 * A call's time limit that stops while something outside the call is waited on.
 *
 * The SDK's own `timeout` on a request cannot be paused, so a call that asks a person something
 * spends its whole allowance on the person reading the question. A call that wants the other
 * reading runs on one of these instead, with the SDK's timer pushed out of the way.
 */

/** The longest delay `setTimeout` keeps; past it, a timer fires at once. */
export const LONGEST_TIMER_MS = 2_147_483_647;

/** A time limit that can be stopped and started again, with the time it had left. */
export interface PausableDeadline {
  /** Aborts once the time is up, with the reason the deadline was made with. */
  signal: AbortSignal;
  /** Stops the clock. Pauses nest: the clock runs again once every pause has resumed. */
  pause(): void;
  /** Ends one pause, and starts the clock again with what was left when none remain. */
  resume(): void;
  /** Stops the clock for good, so its timer does not outlive the call. */
  stop(): void;
}

/**
 * Starts a time limit that can stop while a question waits.
 *
 * @param limitMs How long the clock may run, its pauses left out.
 * @param reason What `signal` aborts with when the time is up.
 * @returns The deadline, running.
 */
export function pausableDeadline(limitMs: number, reason: () => Error): PausableDeadline {
  const expired = new AbortController();
  let leftMs = limitMs;
  let startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pauses = 0;
  let stopped = false;
  const run = () => {
    startedAt = Date.now();
    timer = setTimeout(() => expired.abort(reason()), Math.max(0, leftMs));
  };
  run();
  return {
    signal: expired.signal,
    pause: () => {
      pauses += 1;
      if (pauses !== 1) return;
      clearTimeout(timer);
      leftMs -= Date.now() - startedAt;
    },
    resume: () => {
      // A resume with no pause to end would start a second timer beside the first.
      if (pauses === 0) return;
      pauses -= 1;
      if (pauses === 0 && !stopped && !expired.signal.aborted) run();
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
