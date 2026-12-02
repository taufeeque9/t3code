import { expect, it } from "@effect/vitest";

import { isFullyAwakeFromIoreg } from "./HostWake.ts";

it.each([
  { capabilities: 15, awake: true },
  { capabilities: 9, awake: false },
])("System Capabilities $capabilities reads as awake: $awake", ({ capabilities, awake }) => {
  expect(isFullyAwakeFromIoreg(`  "System Capabilities" = ${capabilities}\n`)).toBe(awake);
});

it("reads as awake when ioreg prints no capabilities", () => {
  expect(isFullyAwakeFromIoreg("")).toBe(true);
});
