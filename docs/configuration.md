# 配置与数据模型

## 存储位置

- 配置：`$DSH_HOME/tool-lazy.json`，`DSH_HOME` 未设时为 `~/.dsh/tool-lazy.json`；可用 `DSH_TOOL_LAZY_CONFIG` 指定完整路径。
- 本地统计：`$DSH_HOME/tool-lazy-stats.json`，可用 `DSH_TOOL_LAZY_STATS` 覆盖。
- 两个文件都使用临时文件 + rename 原子写入；配置文件内容为 `{ revision, config }`，`revision` 每次成功保存加 1。
- 同一进程内的配置存储实例按绝对路径串行保存，不提供跨进程锁。保存成功后直接应用已归一化的配置。
- 本地热度按本地时区自然日聚合，7 天和 30 天均包含今天，从首日零点开始。统计查询合并内存记录，不强制写盘。

## 配置结构（schema.ts）

```json
{
  "version": 1,
  "schemes": [
    {
      "id": "s-xxxx",
      "title": "方案名",
      "description": "可选方案描述",
      "groups": [
        {
          "id": "g-xxxx",
          "title": "分组名",
          "description": "必填分组描述",
          "loading": "always | ondemand | off",
          "toolNames": ["tool_a", "tool_b"],
          "disabledTools": ["tool_b"],
          "promptSections": ["computer-use:dsh-cua"]
        }
      ]
    }
  ],
  "presets": {
    "preset-id": { "schemeId": "s-xxxx" }
  },
  "settings": {
    "generation": { "provider": "deepseek", "model": "deepseek-chat", "reasoningEffort": "可选" },
    "keepAfterCompaction": 2
  }
}
```

- `PresetBinding` 只有 `schemeId?`（可为 null/省略表示不绑定）；**没有** `disabledTools`。
- `ToolGroup.disabledTools` 可省略；只能包含 `toolNames` 中存在的工具。
- `ToolGroup.promptSections` 可省略：该分组不可见时一并撤回的系统提示段名。省略时按分组内工具名套用内置默认映射（`DEFAULT_PROMPT_SECTIONS`，当前为 `cua_run_code`/`cua` → `computer-use:dsh-cua`）；显式 `[]` 表示不撤回任何段落。
- `settings.generation` 用于 AI 整理的模型覆盖，未配置时用 Host默认模型。
- `settings.keepAfterCompaction`：压缩后保留最近使用的已打开组数量；省略时全部保留。
- 标题最长 80、描述最长 500、工具名最长 200；超长会被归一化截断。

## 归一化（normalizeConfig）

- 任意非法输入回退为空配置，不抛错；文件损坏/不可读时读取为空但不覆盖，直到下一次保存。
- 缺失或重复的分组/方案 id 会重新生成；空标题补默认名（`Scheme N` / `Group N`），重复标题追加序号。
- 未知 `loading`（不是 `always` / `off` / `ondemand`）回退为 `ondemand`。
- 工具名去空格、去重、去空；旧配置残留的 `presets[].disabledTools` 与未知字段被忽略。
- 预设 id 去空格；空 id 丢弃。

## 校验规则（validateConfig）

Host 与客户端 `validateDraft` 保持同一规则（客户端路径格式略有不同）。校验问题通过 422 返回并逐条显示：

- 方案 id 重复、方案标题为空或重复；
- 分组 id 重复、分组标题为空或重复；
- 分组描述为空（`group description is required`）；
- 分组没有任何工具（`group has no tools`）；
- 同一工具出现在多个分组；
- 工具不在已知工具列表（`unknown tool "..."`）；
- 组内禁用的工具不属于该分组；
- 预设绑定的方案不存在。

已知工具来自全局工具目录、各预设工具目录（`presets.acquireScope` 租约 + `tools.schemas`）、宿主在限制前的工具全集（`tools.names(scope)` 的 `known` / `restrictable`，包含 `exit_plan_mode` 这类按需披露的工具）以及运行时观察到的工具；无法取得已知工具集时跳过未知工具检查。宿主未提供该探测能力时自动退化，不影响原有来源。

## 错误码（保存）

| 场景                     | HTTP | code                            |
| ------------------------ | ---- | ------------------------------- |
| 请求体不是 JSON / 缺字段 | 400  | `bad-request`                   |
| revision 不匹配          | 409  | `conflict`（带当前 revision）   |
| 配置校验失败             | 422  | `invalid-config`（带 `issues`） |
| 写入失败                 | 500  | `write-failed`                  |
