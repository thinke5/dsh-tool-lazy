/**
 * dsh-tool-lazy browser entry.
 *
 * Registers the locale dictionaries and the settings section through the host
 * client services declared in `inject`. The React page itself lives in App.tsx.
 */
import type { ComponentType } from "react";
import { App } from "./App.js";
import { LOCALE_NS, bindTranslate, en, setActiveLocale, tr, zh } from "./i18n.js";
import { ensureStyle } from "./style.js";

export const name = "dsh-tool-lazy";
export const inject = ["slots", "locale"];

export interface Disposable {
  (): void;
  dispose?(): void;
}

export interface ClientLocale {
  register(namespace: string, dicts: Record<string, Record<string, string>>): unknown;
  bind?(namespace: string): (key: string, params?: Record<string, unknown>) => string;
  subscribe?(listener: () => void): () => void;
  getSnapshot?(): { active?: string };
}

export interface ClientSlots {
  inject(name: string, register: () => unknown): unknown;
  register(
    options: {
      name: string;
      id?: string;
      order?: number;
      label?: () => string;
      locale?: string;
    },
    component: ComponentType<Record<string, never>>,
  ): unknown;
}

export interface ClientContext {
  locale?: ClientLocale;
  slots: ClientSlots;
  effect(callback: () => void | (() => void), label?: string): unknown;
}

function disposableOf(value: unknown): (() => void) | undefined {
  if (typeof value === "function") return value as () => void;
  if (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { dispose?: unknown }).dispose === "function"
  ) {
    return () => {
      (value as { dispose(): void }).dispose();
    };
  }
  return undefined;
}

export function apply(ctx: ClientContext): void {
  ensureStyle();
  const locale = ctx.locale;
  if (locale !== undefined && typeof locale.register === "function") {
    ctx.effect(() => {
      if (typeof locale.bind === "function") bindTranslate(locale.bind(LOCALE_NS));
      return () => {
        bindTranslate(undefined);
        setActiveLocale("zh");
      };
    }, "tool-lazy: locale binding");
    ctx.effect(() => {
      try {
        const dispose = disposableOf(locale.register(LOCALE_NS, { zh, en }));
        return dispose ?? (() => {});
      } catch (error) {
        // A duplicate namespace/locale pair throws on hot reload. The page
        // still mounts and renders through the dictionaries already installed.
        console.error("tool-lazy: locale dictionaries not registered", error);
        return () => {};
      }
    }, "tool-lazy: locale dictionaries");
    const syncLocale = () => {
      const snapshot = typeof locale.getSnapshot === "function" ? locale.getSnapshot() : undefined;
      setActiveLocale(snapshot?.active);
    };
    if (typeof locale.subscribe === "function") {
      ctx.effect(() => locale.subscribe?.(syncLocale), "tool-lazy: locale sync");
    }
    syncLocale();
  }
  ctx.slots.inject("settings.section", () =>
    ctx.slots.register(
      {
        name: "settings.section",
        id: "tool-lazy",
        order: 26,
        label: () => tr("title"),
        locale: LOCALE_NS,
      },
      App as ComponentType<Record<string, never>>,
    ),
  );
}

export { tr };
