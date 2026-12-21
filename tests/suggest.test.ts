import { describe, expect, it } from "vite-plus/test";
import {
  SuggestError,
  applyGeneratedGroups,
  extractJson,
  generateGroupInfo,
  generateSchemeSuggestion,
  parseGroupInfo,
  parseSchemeSuggestion,
  resolveGenerationSelection,
  type GenerateOptions,
  type LlmLike,
} from "../src/suggest.js";

const tools = [
  { name: "read_file", description: "Read a file" },
  { name: "write_file", description: "Write a file" },
  { name: "shell", description: "Run a command" },
];

function fakeLlm(outputs: string[], toolCall = false): LlmLike {
  return {
    async *stream() {
      if (toolCall) {
        yield { type: "block-start", blockType: "tool-call" };
        yield { type: "finish", reason: { kind: "stop" } };
        return;
      }
      yield { type: "text-delta", index: 0, text: outputs[0] ?? "" };
      yield { type: "finish", reason: { kind: "stop" } };
    },
  };
}

function options(llm: LlmLike, timeoutMs?: number): GenerateOptions {
  return { llm, selection: { provider: "p", model: "m" }, timeoutMs };
}

describe("extractJson", () => {
  it("parses plain, fenced, and embedded JSON", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(extractJson('Here you go: {"a":3} thanks')).toEqual({ a: 3 });
  });

  it("throws a SuggestError for invalid JSON", () => {
    expect(() => extractJson("no json here")).toThrow(SuggestError);
  });
});

describe("parseSchemeSuggestion", () => {
  it("keeps known tools once and drops unknown or duplicate names", () => {
    const parsed = parseSchemeSuggestion(
      {
        title: "Agent tools",
        description: "desc",
        groups: [
          {
            title: "Files",
            description: "file ops",
            toolNames: ["read_file", "write_file", "read_file", "unknown"],
          },
          { title: "Empty", toolNames: [] },
          { title: "Shell", tools: ["shell"] },
        ],
      },
      tools,
    );
    expect(parsed.groups).toEqual([
      { title: "Files", description: "file ops", toolNames: ["read_file", "write_file"] },
      { title: "Shell", toolNames: ["shell"] },
    ]);
  });

  it("throws when no usable group is returned", () => {
    expect(() =>
      parseSchemeSuggestion({ groups: [{ title: "X", toolNames: ["unknown"] }] }, tools),
    ).toThrow(SuggestError);
    expect(() => parseSchemeSuggestion(null, tools)).toThrow(SuggestError);
  });
});

describe("generateSchemeSuggestion", () => {
  it("parses a model response into groups", async () => {
    const llm = fakeLlm([
      JSON.stringify({
        title: "My scheme",
        groups: [{ title: "Files", toolNames: ["read_file", "write_file"] }],
      }),
    ]);
    const result = await generateSchemeSuggestion(options(llm), tools);
    expect(result.title).toBe("My scheme");
    expect(result.groups[0].toolNames).toEqual(["read_file", "write_file"]);
  });

  it("errors on tool call responses, empty tools, and incomplete streams", async () => {
    await expect(generateSchemeSuggestion(options(fakeLlm([], true)), tools)).rejects.toMatchObject(
      { code: "suggest/tool-call" },
    );
    await expect(generateSchemeSuggestion(options(fakeLlm(["{}"])), [])).rejects.toMatchObject({
      code: "suggest/no-tools",
    });
    const incomplete: LlmLike = {
      async *stream() {
        yield { type: "text-delta", index: 0, text: "{}" };
      },
    };
    await expect(generateSchemeSuggestion(options(incomplete), tools)).rejects.toMatchObject({
      code: "suggest/incomplete",
    });
  });

  it("maps finish errors to SuggestError", async () => {
    const failing: LlmLike = {
      async *stream() {
        yield { type: "finish", reason: { kind: "error", failure: { message: "rate limited" } } };
      },
    };
    await expect(generateSchemeSuggestion(options(failing), tools)).rejects.toThrow("rate limited");
  });
});

describe("generateGroupInfo", () => {
  it("parses title and description", async () => {
    const llm = fakeLlm([JSON.stringify({ title: "文件操作", description: "读写文件。" })]);
    const info = await generateGroupInfo(options(llm, 5000), tools);
    expect(info).toEqual({ title: "文件操作", description: "读写文件。" });
  });

  it("rejects empty fields", () => {
    expect(() => parseGroupInfo({ title: "", description: "x" })).toThrow(SuggestError);
    expect(() => parseGroupInfo(null)).toThrow(SuggestError);
  });
});

describe("helpers", () => {
  it("prefers explicit generation settings over the default", () => {
    const fallback = { currentSelection: () => ({ provider: "d", model: "dm" }) };
    expect(
      resolveGenerationSelection({ provider: "p", model: "m", reasoningEffort: "high" }, fallback),
    ).toEqual({ provider: "p", model: "m", reasoningEffort: "high" });
    expect(resolveGenerationSelection({}, fallback)).toEqual({ provider: "d", model: "dm" });
    expect(resolveGenerationSelection(undefined, undefined)).toBeUndefined();
  });

  it("maps generated groups to ids with ondemand loading", () => {
    let n = 0;
    const groups = applyGeneratedGroups(
      {
        title: "T",
        groups: [{ title: "G", toolNames: ["a"] }],
      },
      () => `id-${n++}`,
    );
    expect(groups).toEqual([{ id: "id-0", title: "G", loading: "ondemand", toolNames: ["a"] }]);
  });
});
