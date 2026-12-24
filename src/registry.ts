/**
 * Tools registry compatibility layer for the DSH Tools service.
 *
 * tools.restrict() only hides inherited (global / preset) registrations. Tools
 * registered in an Agent's own scope (for example subagent or schedule tools)
 * remain visible and callable. To honor the requirement that every tool can be
 * disabled or grouped, this module installs a small, reversible wrapper on the
 * ToolsService prototype's getAll plus selected PTC roots:
 *   - getAll(scope) filters definitions according to a per-agent hidden set;
 *   - PTC root bindings()/renderSdk() filter the same set.
 * A guard installed on each agent.ctx denies direct execution of hidden tools.
 *
 * Installation is shared through a process-global store so a plugin hot reload
 * does not stack wrappers; a restore count releases the wrapper cleanly.
 */
import type { ToolDefinitionLike, ToolRootLike, ToolRuntimeLike } from "./dsh.js";

export interface RegistryPolicyHooks {
  /** Hidden tool names for this scope/agent, or undefined to leave it alone. */
  hiddenFor(scope: unknown): ReadonlySet<string> | undefined;
  /** Whether filters must not run for this scope (e.g. a config probe). */
  exempt?(scope: unknown): boolean;
}

interface SharedStore {
  refs: number;
  originalGetAll?: (this: ToolRuntimeLike, scope?: unknown) => readonly ToolDefinitionLike[];
  patchedServices: WeakSet<object>;
  patchedRoots: WeakSet<object>;
  rawBindings: WeakMap<object, NonNullable<ToolRootLike["bindings"]>>;
  rawRenderers: WeakMap<object, NonNullable<ToolRootLike["renderSdk"]>>;
  hooksByOwner: Map<object, RegistryPolicyHooks>;
  patchedProto?: ToolRuntimeLike;
}

const STORE_KEY = Symbol.for("dsh-tool-lazy.registry-compat");

function sharedStore(): SharedStore {
  const host = globalThis as unknown as Record<symbol, SharedStore | undefined>;
  const existing = host[STORE_KEY];
  if (existing !== undefined) return existing;
  return (host[STORE_KEY] = {
    refs: 0,
    patchedServices: new WeakSet(),
    patchedRoots: new WeakSet(),
    rawBindings: new WeakMap(),
    rawRenderers: new WeakMap(),
    hooksByOwner: new Map(),
  });
}

function activeHooks(): RegistryPolicyHooks | undefined {
  const store = sharedStore();
  let hooks: RegistryPolicyHooks | undefined;
  for (const candidate of store.hooksByOwner.values()) hooks = candidate;
  return hooks;
}

function asObject(value: unknown): object | undefined {
  return (value !== null && typeof value === "object") || typeof value === "function"
    ? (value as object)
    : undefined;
}

/**
 * Wrap ToolsService.prototype.getAll once. Each installed owner registers its
 * own hooks; removing one leaves the others in place.
 */
export function installToolsCompat(
  tools: ToolRuntimeLike,
  hooks: RegistryPolicyHooks,
  owner: object,
): () => void {
  const store = sharedStore();
  const service = asObject(tools);
  if (service === undefined) return () => undefined;
  const prototype = Object.getPrototypeOf(service) as ToolRuntimeLike | null;
  if (prototype === null || typeof prototype.getAll !== "function") return () => undefined;
  const proto = prototype as ToolRuntimeLike & { __dshToolLazyPatched?: boolean };
  if (proto.__dshToolLazyPatched !== true) {
    const original = Reflect.get(proto, "getAll") as ToolRuntimeLike["getAll"];
    store.originalGetAll = original;
    store.patchedServices.add(proto);
    store.patchedProto = proto;
    Object.defineProperty(proto, "__dshToolLazyPatched", { value: true, configurable: true });
    proto.getAll = function patchedGetAll(
      this: ToolRuntimeLike,
      scope?: unknown,
    ): readonly ToolDefinitionLike[] {
      const all = original.call(this, scope);
      const active = activeHooks();
      if (active === undefined) return all;
      if (active.exempt?.(scope) === true) return all;
      const hidden = active.hiddenFor(scope);
      if (hidden === undefined || hidden.size === 0) return all;
      return all.filter((definition) => !hidden.has(definition.name));
    };
  }
  store.hooksByOwner.set(owner, hooks);
  store.refs += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    store.hooksByOwner.delete(owner);
    store.refs -= 1;
  };
}

/** Read raw definitions bypassing the declaration filter (for catalogs). */
export function readRawDefinitions(
  tools: ToolRuntimeLike | undefined,
  scope: unknown,
): readonly ToolDefinitionLike[] {
  if (tools === undefined) return [];
  try {
    const root = selectRootOf(tools, scope);
    if (root !== undefined) {
      patchRoot(root);
      const store = sharedStore();
      const rawBindings = store.rawBindings.get(root);
      if (rawBindings !== undefined)
        return rawBindings.call(root, scope) as readonly ToolDefinitionLike[];
    }
    const store = sharedStore();
    if (store.originalGetAll !== undefined) return store.originalGetAll.call(tools, scope);
    if (typeof tools.getAll === "function") return tools.getAll(scope);
  } catch {
    // ignore
  }
  return [];
}

function selectRootOf(tools: ToolRuntimeLike, scope: unknown): ToolRootLike | undefined {
  for (const key of ["selectBaseRoot", "selectRoot"]) {
    const method = tools[key];
    if (typeof method !== "function") continue;
    try {
      const root = method.call(tools, scope) as ToolRootLike | undefined;
      if (root !== null && typeof root === "object") return root;
    } catch {
      // ignore
    }
  }
  return undefined;
}

/** Wrap a PTC root so bindings() and renderSdk() follow the policy. */
export function patchRoot(root: ToolRootLike): void {
  const store = sharedStore();
  const key = asObject(root);
  if (key === undefined || store.patchedRoots.has(key)) return;
  if (typeof root.bindings !== "function") return;
  const rawBindings = Reflect.get(root, "bindings") as NonNullable<ToolRootLike["bindings"]>;
  const rawRender =
    typeof root.renderSdk === "function"
      ? (Reflect.get(root, "renderSdk") as NonNullable<ToolRootLike["renderSdk"]>)
      : undefined;
  store.rawBindings.set(key, rawBindings);
  if (rawRender !== undefined) store.rawRenderers.set(key, rawRender);
  store.patchedRoots.add(key);
  root.bindings = function compatBindings(
    this: unknown,
    scope?: unknown,
    toolStep?: unknown,
  ): readonly ToolDefinitionLike[] {
    const all = rawBindings.call(this, scope, toolStep);
    const active = activeHooks();
    if (active === undefined || active.exempt?.(scope) === true) return all;
    const hidden = active.hiddenFor(scope);
    return hidden === undefined || hidden.size === 0
      ? all
      : all.filter((definition) => !hidden.has(definition.name));
  };
  if (rawRender !== undefined) {
    root.renderSdk = function compatRenderSdk(this: unknown, toolStep: unknown): string {
      const step = asRecord(toolStep);
      const agent = step?.agent;
      const active = activeHooks();
      if (active === undefined || active.exempt?.(agent) === true)
        return rawRender.call(this, toolStep);
      const hidden = active.hiddenFor(agent);
      if (hidden === undefined || hidden.size === 0) return rawRender.call(this, toolStep);
      const all = rawBindings.call(this, agent, toolStep);
      const visible = all.filter((definition) => !hidden.has(definition.name));
      const proxy = Object.create(this as object) as ToolRootLike;
      proxy.bindings = () => visible;
      return rawRender.call(proxy, toolStep);
    };
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
