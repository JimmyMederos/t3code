import {
  type ModelCapabilities,
  ProviderDriverKind,
  type ServerProviderAuth,
  type ServerProviderModel,
} from "@t3tools/contracts";
import type { GraptSettings } from "../settings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { createModelCapabilities } from "@t3tools/shared/model";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ChildProcess, type ChildProcessSpawner } from "effect/process";
import type * as EffectAcpSchema from "effect-acp/compat";

import { findModelConfigOption } from "@t3tools/provider-acp/server/runtimeModel";
import {
  acpProviderOptionDescriptors,
  flattenSelectChoices,
} from "@t3tools/provider-acp/server/sessionConfig";
import {
  AUTH_PROBE_TIMEOUT_MS,
  buildServerProvider,
  COMPACT_SLASH_COMMAND,
  isCommandMissingCause,
  parseCliVersionResult,
  type ProviderProbeResult,
  providerModelsFromSettings,
  providerProbeEnvironment,
  resolveProviderProbeTimeoutMs,
  type ServerProviderDraft,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import { GRAPT_SUPPORTED_RUNTIME_MODES, makeGraptAcpRuntime } from "./acpSupport.ts";

const GRAPT_DRIVER_KIND = ProviderDriverKind.make("grapt");
const GRAPT_PRESENTATION = {
  displayName: "Grapt",
  showInteractionModeToggle: true,
  supportedRuntimeModes: GRAPT_SUPPORTED_RUNTIME_MODES,
} as const;
const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({ optionDescriptors: [] });
const VERSION_PROBE_TIMEOUT_MS = 10_000;
const CATALOG_PROBE_TIMEOUT_MS = 25_000;
const PROBE_SESSION_DELETE_TIMEOUT = "5 seconds";
const MAX_EFFORT_PROBE_MODELS = 32;

const GraptAuthConnection = Schema.Struct({
  id: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
});
const GraptAuthStatusOutput = Schema.Struct({
  status: Schema.String,
  connections: Schema.optional(Schema.Array(GraptAuthConnection)),
});
const decodeGraptAuthStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(GraptAuthStatusOutput),
);

function descriptorCapabilities(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
): ModelCapabilities {
  const nonModeOptions = (configOptions ?? []).filter((option) => option.category !== "mode");
  const optionDescriptors = acpProviderOptionDescriptors({
    configOptions: nonModeOptions,
    modeState: undefined,
  });
  return createModelCapabilities({ optionDescriptors });
}

export function graptProviderLabelsFromStatusOutput(
  output: { readonly stdout: string; readonly code: number } | undefined,
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  if (output === undefined) return labels;
  const parsed = decodeGraptAuthStatus(output.stdout.trim());
  if (Option.isNone(parsed)) return labels;
  for (const connection of parsed.value.connections ?? []) {
    const provider = connection.provider?.trim();
    const label = connection.label?.trim();
    if (provider && label) {
      labels.set(provider, label);
    }
  }
  return labels;
}

export function graptAuthFromStatusOutput(
  output: { readonly stdout: string; readonly code: number } | undefined,
): ServerProviderAuth {
  if (output === undefined) {
    return { status: "unknown" };
  }
  const parsed = decodeGraptAuthStatus(output.stdout.trim());
  if (Option.isNone(parsed)) {
    return output.code === 0 ? { status: "authenticated" } : { status: "unknown" };
  }
  const { status, connections = [] } = parsed.value;
  if (status === "signed_in") {
    const healthy = connections.filter((connection) => connection.status === "ok");
    const active = healthy.length > 0 ? healthy : connections;
    const names = Array.from(
      new Set(
        active
          .map((connection) => connection.label ?? connection.provider ?? connection.id)
          .filter((value): value is string => typeof value === "string" && value.trim().length > 0),
      ),
    );
    return {
      status: "authenticated",
      ...(names.length > 0 ? { label: names.slice(0, 3).join(", ") } : {}),
    };
  }
  if (status === "signed_out") {
    return { status: "unauthenticated" };
  }
  return { status: "unknown" };
}

function splitGraptModelDisplay(
  slug: string,
  rawName: string,
  providerLabels?: ReadonlyMap<string, string>,
): { readonly name: string; readonly subProvider?: string } {
  const slash = slug.indexOf("/");
  if (slash <= 0) {
    return { name: rawName.trim() || slug };
  }
  const providerId = slug.slice(0, slash);
  const subProvider = providerLabels?.get(providerId) ?? providerId;
  const prefix = `${providerId}/`;
  const trimmedName = rawName.trim();
  const displayName = trimmedName.startsWith(prefix)
    ? trimmedName.slice(prefix.length).trim()
    : trimmedName;
  return {
    name: displayName || slug.slice(slash + 1) || slug,
    subProvider,
  };
}

export function graptModelsFromConfigOptions(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
  perModelConfigOptions?: ReadonlyMap<string, ReadonlyArray<EffectAcpSchema.SessionConfigOption>>,
  providerLabels?: ReadonlyMap<string, string>,
): ReadonlyArray<ServerProviderModel> | undefined {
  const modelOption = findModelConfigOption(configOptions);
  if (modelOption === undefined) return undefined;
  const choices = flattenSelectChoices(modelOption.options);
  if (choices.length === 0) return undefined;

  const fallbackCapabilities = descriptorCapabilities(configOptions);
  const fallbackDescriptors = fallbackCapabilities.optionDescriptors ?? [];
  const currentValue = modelOption.currentValue;
  const seen = new Set<string>();
  const models: Array<ServerProviderModel> = [];

  for (const choice of choices) {
    const slug = choice.value.trim();
    if (slug.length === 0 || seen.has(slug)) continue;
    seen.add(slug);
    const modelOptions = perModelConfigOptions?.get(slug);
    const capabilities =
      modelOptions !== undefined
        ? descriptorCapabilities(modelOptions)
        : slug === currentValue
          ? fallbackCapabilities
          : createModelCapabilities({
              optionDescriptors: fallbackDescriptors.filter(
                (descriptor) => descriptor.role !== "reasoning",
              ),
            });
    const { name, subProvider } = splitGraptModelDisplay(slug, choice.name, providerLabels);
    models.push({
      slug,
      name,
      ...(subProvider ? { subProvider } : {}),
      isCustom: false,
      capabilities,
    });
  }

  // Place Grapt's active default model first so T3 pre-selects it cleanly.
  models.sort((left, right) => {
    if (left.slug === currentValue && right.slug !== currentValue) return -1;
    if (right.slug === currentValue && left.slug !== currentValue) return 1;
    return 0;
  });

  return models.length > 0 ? models : undefined;
}

const graptModels = (settings: GraptSettings, listed: ReadonlyArray<ServerProviderModel> = []) =>
  providerModelsFromSettings(listed, settings.customModels, EMPTY_CAPABILITIES);

const snapshot = (
  settings: GraptSettings,
  checkedAt: string,
  probe: ProviderProbeResult,
  listed?: ReadonlyArray<ServerProviderModel>,
) =>
  buildServerProvider({
    driver: GRAPT_DRIVER_KIND,
    presentation: GRAPT_PRESENTATION,
    enabled: settings.enabled,
    checkedAt,
    models: graptModels(settings, listed),
    slashCommands: [COMPACT_SLASH_COMMAND],
    probe,
  });

export const buildInitialGraptProviderSnapshot = Effect.fn(
  "GraptProvider.buildInitialGraptProviderSnapshot",
)(function* (settings: GraptSettings): Effect.fn.Return<ServerProviderDraft> {
  const now = yield* DateTime.now;
  return snapshot(settings, DateTime.formatIso(now), {
    installed: settings.enabled,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
    message: settings.enabled
      ? "Checking Grapt CLI availability..."
      : "Grapt is disabled in T3 Code settings.",
  });
});

const runGraptCli = Effect.fn("GraptProvider.runGraptCli")(function* (
  settings: GraptSettings,
  args: ReadonlyArray<string>,
  environment: NodeJS.ProcessEnv,
) {
  const command = settings.binaryPath || "grapt";
  const spawnCommand = yield* resolveSpawnCommand(command, args, { env: environment });
  return yield* spawnAndCollect(
    command,
    ChildProcess.make(spawnCommand.command, spawnCommand.args, {
      env: environment,
      shell: spawnCommand.shell,
    }),
  );
});

const probeGraptCatalog = Effect.fn("GraptProvider.probeGraptCatalog")(function* (
  settings: GraptSettings,
  environment: NodeJS.ProcessEnv,
  providerLabels: ReadonlyMap<string, string>,
) {
  const cwd = yield* HostProcess.WorkingDirectory;
  const runtime = yield* makeGraptAcpRuntime({
    settings,
    environment,
    cwd,
    clientInfo: { name: "t3-code-provider-probe", version: "0.0.0" },
  });
  yield* runtime.initialize();
  const started = yield* runtime.newSession({ mcpServers: [] });
  return yield* Effect.gen(function* () {
    const initialOptions = yield* runtime.getConfigOptions;
    const modelOption = findModelConfigOption(initialOptions);
    const perModel = new Map<string, ReadonlyArray<EffectAcpSchema.SessionConfigOption>>();
    if (modelOption !== undefined) {
      perModel.set(modelOption.currentValue, initialOptions);
      const others = flattenSelectChoices(modelOption.options)
        .map((choice) => choice.value.trim())
        .filter((slug) => slug.length > 0 && slug !== modelOption.currentValue)
        .slice(0, MAX_EFFORT_PROBE_MODELS);
      for (const slug of others) {
        const updated = yield* runtime.setConfigOption(modelOption.id, slug).pipe(
          Effect.map((response) => response.configOptions),
          Effect.orElseSucceed(() => undefined),
        );
        if (updated !== undefined) {
          perModel.set(slug, updated);
        }
      }
    }
    return graptModelsFromConfigOptions(initialOptions, perModel, providerLabels);
  }).pipe(
    Effect.ensuring(
      runtime
        .deleteSession(started.sessionId)
        .pipe(Effect.timeoutOption(PROBE_SESSION_DELETE_TIMEOUT), Effect.ignore),
    ),
  );
}, Effect.scoped);

export const checkGraptProviderStatus = Effect.fn("checkGraptProviderStatus")(function* (
  settings: GraptSettings,
  environment: NodeJS.ProcessEnv,
): Effect.fn.Return<
  ServerProviderDraft,
  never,
  ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom
> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!settings.enabled) {
    return snapshot(settings, checkedAt, {
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: "Grapt is disabled in T3 Code settings.",
    });
  }

  const probeEnvironment = providerProbeEnvironment(environment);
  const versionResult = yield* runGraptCli(settings, ["--version"], probeEnvironment).pipe(
    Effect.timeoutOption(
      resolveProviderProbeTimeoutMs("grapt", VERSION_PROBE_TIMEOUT_MS, environment),
    ),
    Effect.result,
  );
  if (Result.isFailure(versionResult) || Option.isNone(versionResult.success)) {
    const missing = Result.isFailure(versionResult) && isCommandMissingCause(versionResult.failure);
    return snapshot(settings, checkedAt, {
      installed: !missing,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      message: missing
        ? "Grapt CLI (`grapt`) is not installed or not on PATH."
        : "Failed to run `grapt --version`.",
    });
  }
  const versionOutput = versionResult.success.value;
  const version = parseCliVersionResult(versionOutput);
  if (versionOutput.code !== 0) {
    return snapshot(settings, checkedAt, {
      installed: true,
      version,
      status: "error",
      auth: { status: "unknown" },
      message: "Grapt CLI is installed but failed to run.",
    });
  }

  const authResult = yield* runGraptCli(
    settings,
    ["auth", "status", "--json"],
    probeEnvironment,
  ).pipe(
    Effect.timeoutOption(
      resolveProviderProbeTimeoutMs("grapt", AUTH_PROBE_TIMEOUT_MS, environment),
    ),
    Effect.result,
  );
  const authOutput = Result.isSuccess(authResult)
    ? Option.getOrUndefined(authResult.success)
    : undefined;
  const auth = graptAuthFromStatusOutput(authOutput);
  if (auth.status === "unauthenticated") {
    return snapshot(settings, checkedAt, {
      installed: true,
      version,
      status: "error",
      auth,
      message: "Grapt CLI is installed but not signed in. Run `grapt login`.",
    });
  }

  const providerLabels = graptProviderLabelsFromStatusOutput(authOutput);
  const listed =
    auth.status === "authenticated"
      ? yield* probeGraptCatalog(settings, probeEnvironment, providerLabels).pipe(
          Effect.timeoutOption(
            resolveProviderProbeTimeoutMs("grapt", CATALOG_PROBE_TIMEOUT_MS, environment),
          ),
          Effect.map(Option.getOrUndefined),
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;

  return snapshot(
    settings,
    checkedAt,
    {
      installed: true,
      version,
      status: auth.status === "authenticated" ? "ready" : "warning",
      auth,
      ...(auth.status === "authenticated"
        ? {}
        : { message: "Could not confirm Grapt sign-in. Run `grapt auth status` to check." }),
    },
    listed,
  );
});
