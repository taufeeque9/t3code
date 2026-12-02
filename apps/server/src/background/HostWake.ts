import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

// kIOPMSystemCapabilityGraphics: absent during a DarkWake.
const GRAPHICS_CAPABILITY = 0x2;

/**
 * False while macOS is in a DarkWake (Power Nap, network maintenance), which sleeps again within
 * seconds and freezes whatever started in it. True elsewhere, or when the state cannot be read.
 */
export const IsFullyAwake = Context.Reference<Effect.Effect<boolean>>(
  "t3/background/HostWake/IsFullyAwake",
  { defaultValue: () => Effect.succeed(true) },
);

export function isFullyAwakeFromIoreg(output: string): boolean {
  const match = /"System Capabilities" = (\d+)/.exec(output);
  return match === null || (Number(match[1]) & GRAPHICS_CAPABILITY) !== 0;
}

export const layer = Layer.effect(
  IsFullyAwake,
  Effect.gen(function* () {
    if ((yield* HostProcess.Platform) !== "darwin") return Effect.succeed(true);
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return spawner
      .string(
        ChildProcess.make("ioreg", ["-n", "IOPMrootDomain", "-r", "-d", "1"], {
          stdin: "ignore",
          stderr: "ignore",
        }),
      )
      .pipe(
        Effect.map(isFullyAwakeFromIoreg),
        Effect.timeout("2 seconds"),
        Effect.orElseSucceed(() => true),
      );
  }),
);
