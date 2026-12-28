import { createHash } from "node:crypto";
import type { SessionEventLike } from "./dsh.js";
import type { EffectivePolicy } from "./policy.js";

const SDK = "tools:sdk";
const PREFIX = "tools:sdk:lazy:";
const MODE = PREFIX + "v1";
const OWNED = /^tools:sdk:lazy:(?:v1|[0-9a-f]{24})$/;
const HEADING = "Available `run_code` tool `";

interface Section {
  name: string;
  order: number;
  text: string;
  interpolate?: boolean;
  retire?: boolean;
  complete?: boolean;
}

function groupKey(scheme: string, group: string): string {
  const key = createHash("sha256")
    .update(JSON.stringify([scheme, group]))
    .digest("hex");
  return PREFIX + key.slice(0, 24);
}

/** 仅移动完整声明块；不从工具描述或 JSON Schema 重新生成类型。 */
export function splitSdk(
  text: string,
  bindings: readonly string[],
  policy: EffectivePolicy,
  opened: ReadonlySet<string>,
): Map<string, string> | undefined {
  const owners = new Map<string, string>();
  for (const group of policy.groups) {
    if (group.loading !== "ondemand" || !opened.has(group.id)) continue;
    if (!policy.schemeId) return;
    const key = groupKey(policy.schemeId, group.id);
    for (const name of group.toolNames) {
      if (owners.has(name)) return;
      owners.set(name, key);
    }
  }
  const [header, ...blocks] = text.split("\n\n" + HEADING);
  if (
    !header.startsWith("## Writing code for run_code\n") ||
    !header.endsWith("\n```") ||
    !header.includes("declare function inspect(") ||
    header.includes(HEADING)
  )
    return;
  const expected = new Set(bindings);
  if (expected.size !== bindings.length || expected.size !== blocks.length) return;
  const parts = new Map<string, string[]>([[SDK, [header]]]);
  for (const block of blocks) {
    const name = /^([^`\n]+)`:\n/.exec(block)?.[1];
    if (!name || !expected.delete(name) || block.includes(HEADING)) return;
    const binding = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)
      ? "." + name
      : `[${JSON.stringify(name)}]`;
    const code = block.split("\n```ts\n");
    if (
      code.length !== 2 ||
      !code[1].startsWith("tools" + binding + ": (args: ") ||
      !code[1].includes(") => Promise<") ||
      !code[1].endsWith(">\n```") ||
      code[1].indexOf("\n```") !== code[1].length - 4
    )
      return;
    const key = owners.get(name) ?? SDK;
    const chunks = parts.get(key) ?? [];
    chunks.push(HEADING + block);
    parts.set(key, chunks);
  }
  return new Map([...parts].map(([name, chunks]) => [name, chunks.join("\n\n")]));
}

/** 仅记录宿主已提交的段名。预览、重试、取消的组装都不算已发送。 */
export class IncrementalSdk {
  private readonly committed = new Map<string, number>();
  private locked = false;

  constructor(private enabled: boolean) {}

  consume(event: SessionEventLike): void {
    if (event.type !== "system/message") return;
    const { message } = (event.data ?? {}) as {
      message?: { source?: { reset?: boolean; sections?: unknown } };
    };
    const source = message?.source;
    if (!Array.isArray(source?.sections)) {
      this.committed.clear();
      this.disable();
      return;
    }
    if (source.reset) this.committed.clear();
    for (const item of source.sections) {
      if (typeof item?.name !== "string" || !OWNED.test(item.name)) continue;
      if (item.state === "retired") this.committed.delete(item.name);
      else if (item.state === "active" && Number.isFinite(item.order))
        this.committed.set(item.name, item.order);
    }
    // 只有已提交的版本标记能让旧会话恢复增量模式。
    if (!this.locked) this.enabled = this.committed.has(MODE);
  }

  disable(): void {
    this.locked = true;
    this.enabled = false;
  }

  assemble(
    sections: Section[],
    policy: EffectivePolicy,
    opened: ReadonlySet<string>,
    bindings: () => string[] | undefined,
    warn?: (message: string) => void,
  ): Section[] {
    if (!this.enabled && !this.committed.size) return sections;
    const sdk = sections.find((s) => s.name === SDK);
    const collision = sections.some((s) => s.name.startsWith(PREFIX));
    const complete = sections.some((s) => s.complete);
    const active = new Set<string>();
    let result = sections;
    if (this.enabled) {
      const names = bindings();
      const parts =
        !complete &&
        !collision &&
        sdk &&
        !sdk.retire &&
        sdk.interpolate === false &&
        typeof sdk.text === "string" &&
        Number.isFinite(sdk.order) &&
        names &&
        splitSdk(sdk.text, names, policy, opened);
      if (parts && sdk) {
        result = sections.map((s) => (s === sdk ? { ...sdk, text: parts.get(SDK)! } : s));
        // 版本段同时说明增量声明的语义；无需另存会话配置或改写基础 SDK。
        parts.set(MODE, "Additional run_code SDK sections extend the available bindings.");
        for (const [name, text] of parts) {
          if (name === SDK) continue;
          active.add(name);
          result.push({ name, text, order: sdk.order, interpolate: false });
        }
      } else {
        this.disable();
        warn?.("增量 SDK 无法确认声明或宿主兼容性，本会话已回退原生模式。");
      }
    }
    for (const [name, order] of this.committed) {
      if (active.has(name) || sections.some((s) => s.name === name)) continue;
      if (result === sections) result = [...sections];
      result.push({
        name,
        order,
        retire: true,
        interpolate: false,
        text: `The earlier instructions from ${name} no longer apply.`,
      });
    }
    return result;
  }
}
