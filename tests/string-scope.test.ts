import { afterAll, beforeAll, expect, test } from "vitest";
import { makePool } from "../src/testing/index.ts";
import { echoRow } from "./helpers.ts";

/**
 * A string is an `Iterable<string>` of its letters, so one id passed bare was a scope of servers
 * that do not exist: no tools, and nothing said why.
 */

const pool = makePool();
const refused = 'pass ["echo-1"], not "echo-1"';

beforeAll(async () => {
  await pool.sync([echoRow()]);
});

afterAll(async () => {
  await pool.shutdown();
});

test("the methods that answer at once throw for a string scope", () => {
  const servers = "echo-1";
  expect(() => pool.tools({ servers })).toThrow(refused);
  expect(() => pool.catalog(servers)).toThrow(refused);
  expect(() => pool.alwaysLoaded(servers)).toThrow(refused);
  expect(() => pool.search("echo", { servers })).toThrow(refused);
  expect(() => pool.describe("echo__echo", { servers })).toThrow(refused);
  expect(() => pool.describe("no__such", { servers })).toThrow(refused);
  expect(() => pool.toolSafety("echo__echo", { servers })).toThrow(refused);
  expect(() => pool.toolSafety("no__such", { servers })).toThrow(refused);
  expect(() => pool.readsOnly("echo__echo", { servers })).toThrow(refused);
});

test("the methods that ask a server reject for a string scope", async () => {
  const servers = "echo-1";
  await expect(pool.call("echo__echo", { text: "hi" }, servers)).rejects.toThrow(refused);
  await expect(pool.call("echo__echo", { text: "hi" }, { servers })).rejects.toThrow(refused);
  await expect(pool.prompts({ servers })).rejects.toThrow(refused);
  await expect(pool.resources({ servers })).rejects.toThrow(refused);
  await expect(pool.expandPrompt("echo-1", "p", {}, { servers })).rejects.toThrow(refused);
  await expect(pool.readResource("echo-1", "r://x", { servers })).rejects.toThrow(refused);
});

test("the same id in an array still reaches the server", async () => {
  expect(pool.tools({ servers: ["echo-1"] }).length).toBeGreaterThan(0);
  expect(await pool.call("echo__echo", { text: "hi" }, ["echo-1"])).toContain("hi");
});
