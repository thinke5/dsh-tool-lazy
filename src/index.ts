/**
 * dsh-tool-lazy host entry.
 *
 * Loads durable configuration, starts the per-agent runtime, registers the
 * open_tool_group discovery tool and mounts the settings HTTP API.
 */
import { ConfigStore } from "./config.js";
import { PresetBindingStore } from "./profileConfig.js";
import { withPresetBindings } from "./schema.js";
import {
  toolNameUniverseOf,
  type AgentPresetsLike,
  type ContextLike,
  type ToolRuntimeLike,
} from "./dsh.js";
import { ToolLazyRuntime } from "./runtime.js";
import { registerRoutes, API_PREFIX } from "./routes.js";
import { LocalStatsStore } from "./stats.js";
import { emptyConfig, type ToolLazyConfig } from "./schema.js";

export const name = "dsh-tool-lazy";

export const inject = ["agentPresets", "agents", "tools", "systemPrompt"];

export function apply(ctx: unknown): void {
  const context = ctx as ContextLike;
  const presetsSource = (): AgentPresetsLike | undefined =>
    context.get("agentPresets") as AgentPresetsLike | undefined;
  const toolsSource = (): ToolRuntimeLike | undefined =>
    context.get("tools") as ToolRuntimeLike | undefined;
  if (presetsSource() === undefined || toolsSource() === undefined) {
    throw new Error("dsh-tool-lazy requires agentPresets, agents, tools, and systemPrompt");
  }
  const store = new ConfigStore();
  const bindingStore = new PresetBindingStore();
  const stats = new LocalStatsStore();
  let currentConfig: ToolLazyConfig = emptyConfig();
  let savedDuringStartup = false;

  const runtime = new ToolLazyRuntime({
    ctx: context,
    presets: presetsSource,
    tools: toolsSource,
    config: () => currentConfig,
    stats,
    onNotice: (message) => {
      const logger = context.get("logger") as
        | { warn?(format: unknown, ...rest: unknown[]): void }
        | undefined;
      logger?.warn?.("dsh-tool-lazy: %s", message);
    },
  });

  const disposeTimer = (): (() => void) => {
    const handle = { disposed: false };
    const run = async (): Promise<void> => {
      const stored = await store.read();
      let bindings: Record<string, { schemeId?: string | null }> = {};
      try {
        bindings = await bindingStore.read();
      } catch (error) {
        const logger = context.get("logger") as
          | { warn?(format: unknown, ...rest: unknown[]): void }
          | undefined;
        logger?.warn?.(
          "dsh-tool-lazy: preset binding read failed: %s",
          error instanceof Error ? error.message : String(error),
        );
      }
      if (handle.disposed) return;
      if (!savedDuringStartup) currentConfig = withPresetBindings(stored.config, bindings);
      runtime.start();
      runtime.refresh();
      const tools = toolsSource();
      if (tools !== undefined) {
        // Record the current tool roster for validation and observed catalogs.
        const seen = collectGlobalTools(tools);
        runtime.observeSchemas("__global__", seen);
        const names = toolNameUniverseOf(tools, undefined);
        if (names.length > 0) {
          runtime.observeSchemas(
            "__global__",
            names.map((name) => ({ name })),
          );
        }
      }
    };
    void run().catch((error: unknown) => {
      const logger = context.get("logger") as
        | { warn?(format: unknown, ...rest: unknown[]): void }
        | undefined;
      logger?.warn?.(
        "dsh-tool-lazy: initial load failed: %s",
        error instanceof Error ? error.message : String(error),
      );
    });
    return () => {
      handle.disposed = true;
    };
  };

  const disposeLoad = disposeTimer();
  const disposeDiscovery = runtime.registerDiscoveryTool();
  const disposeRoutes = registerRoutes({
    ctx: context,
    store,
    bindingStore,
    stats,
    tools: toolsSource,
    presets: presetsSource,
    runtime,
    reload: (config) => {
      currentConfig = config;
      savedDuringStartup = true;
    },
  });

  const effect = context.effect?.bind(context);
  const teardown = () => {
    disposeDiscovery();
    disposeRoutes();
    runtime.dispose();
    disposeLoad();
    void stats.flush();
  };
  if (effect !== undefined) effect(() => teardown, "dsh-tool-lazy: lifecycle");
  const on = context.on?.bind(context);
  if (on !== undefined) {
    on("dispose", () => {
      teardown();
    });
  }
  // Keep the prefix visible to static checks that assert route mounting.
  void API_PREFIX;
}

function collectGlobalTools(tools: ToolRuntimeLike): Array<{ name: string; description?: string }> {
  const out = new Map<string, { name: string; description?: string }>();
  try {
    const raw =
      typeof tools.definitions === "function"
        ? tools.definitions(undefined)
        : tools.getAll(undefined);
    for (const definition of raw) {
      out.set(definition.name, {
        name: definition.name,
        ...(definition.description === undefined ? {} : { description: definition.description }),
      });
    }
  } catch {
    // ignore
  }
  return [...out.values()];
}
