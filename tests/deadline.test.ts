import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { pausableDeadline } from "../src/deadline.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const reason = () => new Error("out of time");

test("a deadline aborts with its reason once its time is up", () => {
  const deadline = pausableDeadline(100, reason);
  vi.advanceTimersByTime(99);
  expect(deadline.signal.aborted).toBe(false);
  vi.advanceTimersByTime(1);
  expect(deadline.signal.reason).toEqual(new Error("out of time"));
});

test("a paused deadline keeps what was left, and runs it out once resumed", () => {
  const deadline = pausableDeadline(100, reason);
  vi.advanceTimersByTime(60);
  deadline.pause();
  vi.advanceTimersByTime(1000);
  expect(deadline.signal.aborted).toBe(false);
  deadline.resume();
  vi.advanceTimersByTime(39);
  expect(deadline.signal.aborted).toBe(false);
  vi.advanceTimersByTime(1);
  expect(deadline.signal.aborted).toBe(true);
});

test("pauses nest: the clock runs again only when every pause has resumed", () => {
  const deadline = pausableDeadline(100, reason);
  deadline.pause();
  deadline.pause();
  deadline.resume();
  vi.advanceTimersByTime(500);
  expect(deadline.signal.aborted).toBe(false);
  deadline.resume();
  vi.advanceTimersByTime(100);
  expect(deadline.signal.aborted).toBe(true);
});

test("a resume with no pause to end starts no second clock", () => {
  const deadline = pausableDeadline(100, reason);
  deadline.resume();
  deadline.pause();
  vi.advanceTimersByTime(500);
  expect(deadline.signal.aborted).toBe(false);
});

test("a stopped deadline never aborts, even once resumed", () => {
  const deadline = pausableDeadline(100, reason);
  deadline.pause();
  deadline.stop();
  deadline.resume();
  vi.advanceTimersByTime(500);
  expect(deadline.signal.aborted).toBe(false);
});
