# HTTP API

所有路由挂在同源 `/api/tool-lazy` 下，通过 DSH `connection.fetch.register` 注册（由 Host 负责鉴权）。响应统一 `content-type: application/json; charset=utf-8`，`cache-control: no-store`。

## `GET /api/tool-lazy/snapshot`

返回设置页所需快照：

```json
{
  "ok": true,
  "revision": 3,
  "config": {/* ToolLazyConfig */},
  "presets": [{ "id": "p1", "title": "Default" }],
  "tools": [{ "name": "read_file", "description": "..." }],
  "presetTools": { "p1": [{ "name": "read_file" }] },
  "knownTools": ["read_file", "..."],
  "settings": {/* config.settings */},
  "generation": { "default": { "provider": "...", "model": "..." } },
  "stats": { "source": "local | none" },
  "diagnostics": [{ "sessionId": "...", "presetId": "p1", "hidden": [], "opened": [] }],
  "schema": { "version": 1, "loading": ["always", "ondemand", "off"] }
}
```

- 每个预设的工具目录通过 `agentPresets.acquireScope(presetId)` 租约读取 `tools.schemas`，并把运行时观察到的隐藏工具补进目录。
- `presets` 只包含可观测到的预设 id（按字母序）。

## `POST /api/tool-lazy/save`

请求体 `{ revision, config }`；成功返回 `{ ok: true, revision, config }`。

- `revision` 与磁盘不一致返回 409 `conflict`，带当前 `revision`。
- 配置不合法返回 422 `invalid-config`，带 `issues: [{ path, message }]`。
- 成功后调用 `runtime.refresh()` 与 `reload` 回调，让新配置立即生效。

## `POST /api/tool-lazy/suggest`

请求体：

```json
{
  "mode": "scheme | group",
  "locale": "zh | en",
  "tools": [{ "name": "...", "description": "..." }],
  "existing": { "title": "...", "description": "...", "groups": [] }
}
```

- `mode = scheme`：返回 `{ title, description?, groups: [{ title, description?, toolNames }] }`；`existing` 可选，表示当前方案内容。
- `mode = group`：按工具生成分组名与描述，返回 `{ title, description? }`。
- 无 LLM 503 `no-llm`；无可用模型 503 `no-model`；超时 504 `suggest/aborted`；模型调用或解析问题 502 `suggest/tool-call` / `suggest/invalid-json` / `bad-suggestion`；其他 500 `suggest/failed`。
- 每次请求最多传 250 个工具，单个描述截断到 240 字符；默认 90 秒超时。

## `GET /api/tool-lazy/heat?range=7d|30d|all`

返回本地统计 `{ ok: true, range, source: "local", entries: [{ name, n, sessions, last }] }`；`range` 非法时回退 `7d`。未启用本地统计存储时返回空数组。

## 客户端可选调用 `POST /api/dsh-context/overview`

设置页热度来源选择 `dsh-context` 或 `auto` 时，浏览器直接请求该路由读取工具 tally（`part: "tally", tally: "tools", scope.range`）。不可用时 `auto` 回退本地，`dsh-context` 显示不可用提示；`auto` 在 dsh-context 有数据时优先使用它。
