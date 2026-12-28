# HTTP 接口

同源前缀 `/api/tool-lazy`，由 DSH 鉴权。请求和响应使用 JSON。失败响应为 `{ ok: false, error: { code, message } }`，冲突版本和校验问题在响应顶层。

## 修改配置

1. `GET /snapshot` 取得 `revision`、`config`（共享方案）和 `presetBindings`（当前 profile 绑定）。查预设工具用 `presetTools`，校验工具名用 `knownTools`；`tools` 仅含全局工具。排查会话状态看 `diagnostics` 中的 `hidden` 和 `opened`。
2. `POST /save` 发送 `{ revision, config }`，只保存共享方案与通用设置（`config.presets` 会被忽略），不改动任何 profile 的绑定。成功返回 `{ ok: true, revision, config, applied }`；生效时还返回 `configEffective`。

`/save` 和 `/binding` 的 `ok: true` 表示已写入磁盘。若 `applied: false`，运行时刷新失败，请保留返回的新版本或绑定，重启 DSH 以应用修改，不要用旧版本重试。旧版响应无 `applied` 时按成功处理。

- `500 binding-read-failed`：保存前读取当前 profile 绑定失败，未写入共享配置。修复绑定文件后可以用原版本重试。
- `409 conflict`：重新取快照，将改动合并到最新配置。不要只替换版本号重试，否则会覆盖别人的修改。
- `422 invalid-config`：按 `issues` 中的 `path` 和 `message` 修正配置。
- `400 bad-request`：检查 JSON 和必填字段。`500 write-failed`：检查配置路径和写入权限。

## 即时保存当前 profile 的预设绑定

`POST /binding` 发送 `{ presetId, schemeId, expectedSchemeId? }`：`schemeId` 为字符串时绑定到已保存的方案，为 `null` 或空字符串时解除绑定。`expectedSchemeId` 可选，用于防止覆盖其他窗口刚做的修改（传当前已知的方案 ID 或 `null`）。

- 成功返回 `{ ok: true, presetId, schemeId, presetBindings, applied }`，写入当前 profile 的 `cordis.patch.yml`，不改变全局 `revision`。
- `409 binding-conflict`：绑定已被其他操作修改，响应带 `currentSchemeId` 和最新 `presetBindings`，刷新后重试。
- `422 scheme-not-found`：目标方案尚未保存或已被删除；请先保存方案。
- `500 binding-write-failed`：profile 的 `cordis.patch.yml` 解析失败或写入失败（原文件不会被破坏）。
- `500 config-read-failed`：无法读取共享方案，未写入绑定。

## 生成建议与读取统计

`POST /suggest` 发送 `{ mode, locale, tools: [{ name, description }], existing? }`。`mode` 为 `scheme` 时可用 `existing` 传入当前方案，为 `group` 时只生成组名和描述。`locale` 取 `zh` 或 `en`。建议在响应的 `result` 中，不会自动保存。

工具列表只取前 250 项，每项描述最多 240 个字符。`503` 表示缺少模型服务或模型配置，`504` 表示生成超时（默认 90 秒）。

`GET /heat?range=7d` 只返回本地统计，`entries` 中每项含 `name`、`n`、`sessions`、`last`。`range` 支持 `7d`、`30d`、`all`，缺省或无效时按 `7d` 处理。设置页另行查询 `dsh-context`，因此显示值可能不同。
