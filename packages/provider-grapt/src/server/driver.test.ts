import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpSchema from "effect-acp/compat";

import { graptClient } from "../client.ts";
import { GraptSettings } from "../settings.ts";
import {
  buildInitialGraptProviderSnapshot,
  checkGraptProviderStatus,
  graptAuthFromStatusOutput,
  graptModelsFromConfigOptions,
} from "./status.ts";

const decodeGraptSettings = Schema.decodeEffect(GraptSettings);

const noopSpawnerLayer = Layer.succeed(
  ChildProcessSpawner.ChildProcessSpawner,
  ChildProcessSpawner.make(() => Effect.die("unexpected process spawn")),
);

const stubRandomLayer = Layer.succeed(SecureRandom.SecureRandom, {
  nextBytes: (len: number) => Effect.succeed(new Uint8Array(len)),
} as unknown as SecureRandom.SecureRandom["Service"]);

describe("provider-grapt", () => {
  it("exposes the official two-tone pink gradient chevron icon", () => {
    expect(graptClient.driverKind).toBe("grapt");
    expect(graptClient.label).toBe("Grapt");
    expect(graptClient.icon?.viewBox).toBe("-40 -395 750 790");
    expect(graptClient.icon?.fill).toEqual({ light: "#FF2494", dark: "#FF2494" });
    expect(graptClient.icon?.paths).toHaveLength(2);
    expect(graptClient.icon?.paths[0]?.gradient?.stops[0]?.color).toBe("#8F0E72");
    expect(graptClient.icon?.paths[1]?.gradient?.stops[0]?.color).toBe("#FF2494");
  });

  it("parses grapt auth status --json outputs", () => {
    expect(
      graptAuthFromStatusOutput({
        code: 0,
        stdout: JSON.stringify({
          status: "signed_in",
          connections: [
            { id: "conn_1", label: "OpenAI", provider: "openai", status: "ok" },
            { id: "conn_2", label: "Anthropic", provider: "anthropic", status: "expired" },
          ],
        }),
      }),
    ).toEqual({ status: "authenticated", label: "OpenAI" });

    expect(
      graptAuthFromStatusOutput({
        code: 1,
        stdout: JSON.stringify({ status: "signed_out", connections: [] }),
      }),
    ).toEqual({ status: "unauthenticated" });

    expect(graptAuthFromStatusOutput(undefined)).toEqual({ status: "unknown" });
  });

  it("projects ACP configOptions into T3 models with subProvider, reasoning effort, and agent options", () => {
    const modelOption: EffectAcpSchema.SessionConfigOption = {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: "openai/gpt-5.4",
      options: [
        { value: "anthropic/claude-opus-4", name: "anthropic/Claude Opus 4" },
        { value: "openai/gpt-5.4", name: "openai/GPT-5.4" },
      ],
    };
    const effortOption: EffectAcpSchema.SessionConfigOption = {
      id: "effort",
      name: "Effort",
      category: "thought_level",
      type: "select",
      currentValue: "high",
      options: [
        { value: "default", name: "Default" },
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
      ],
    };
    const modeOption: EffectAcpSchema.SessionConfigOption = {
      id: "mode",
      name: "Session Mode",
      category: "mode",
      type: "select",
      currentValue: "implement",
      options: [
        { value: "plan", name: "Plan" },
        { value: "implement", name: "Implement" },
      ],
    };
    const agentOption: EffectAcpSchema.SessionConfigOption = {
      id: "agent",
      name: "Agent",
      type: "select",
      currentValue: "default",
      options: [
        { value: "default", name: "default" },
        { value: "build", name: "build" },
      ],
    };

    const gpt5Options: ReadonlyArray<EffectAcpSchema.SessionConfigOption> = [
      modelOption,
      effortOption,
      modeOption,
      agentOption,
    ];
    const claudeOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> = [
      { ...modelOption, currentValue: "anthropic/claude-opus-4" },
      modeOption,
      agentOption,
    ];

    const models = graptModelsFromConfigOptions(
      gpt5Options,
      new Map([
        ["openai/gpt-5.4", gpt5Options],
        ["anthropic/claude-opus-4", claudeOptions],
      ]),
      new Map([
        ["openai", "OpenAI"],
        ["anthropic", "Anthropic"],
      ]),
    );
    expect(models).toBeDefined();
    expect(models!.map((m) => [m.slug, m.name, m.subProvider])).toEqual([
      ["openai/gpt-5.4", "GPT-5.4", "OpenAI"],
      ["anthropic/claude-opus-4", "Claude Opus 4", "Anthropic"],
    ]);
    const gpt5 = models![0]!;
    const claude = models![1]!;
    expect((gpt5.capabilities?.optionDescriptors ?? []).map((d) => [d.id, d.role])).toEqual([
      ["effort", "reasoning"],
      ["agent", undefined],
    ]);
    expect((claude.capabilities?.optionDescriptors ?? []).map((d) => d.id)).toEqual(["agent"]);
  });

  it.effect("reports initial and disabled snapshots without spawning a process", () =>
    Effect.gen(function* () {
      const settings = yield* decodeGraptSettings({ enabled: false });
      const initial = yield* buildInitialGraptProviderSnapshot(settings);
      expect(initial.displayName).toBe("Grapt");
      expect(initial.showInteractionModeToggle).toBe(true);

      const draft = yield* checkGraptProviderStatus(settings, {});
      expect(draft.enabled).toBe(false);
      expect(draft.installed).toBe(false);
      expect(draft.status).toBe("disabled");
    }).pipe(Effect.provide(Layer.merge(noopSpawnerLayer, stubRandomLayer))),
  );
});
