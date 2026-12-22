# HTTP 接口

同源前缀 `/api/tool-lazy`，由 DSH 鉴权。请求和响应使用 JSON。失败响应为 `{ ok: false, error: { code, message } }`，冲突版本和校验问题在响应顶层。

## 修改配置

1. `GET /snapshot` 取得 `revision` 和 `config`。查预设工具用 `presetTools`，校验工具名用 `knownTools`；`tools` 仅含全局工具。排查会话状态看 `diagnostics` 中的 `hidden` 和 `opened`。
2. `POST /save` 发送 `{ revision, config }`，其中 `config` 是[完整配置](configuration.md)，不是局部补丁。成功后立即生效，后续编辑以返回的 `revision` 和 `config` 为准。

- `409 conflict`：重新取快照，将改动合并到最新配置。不要只替换版本号重试，否则会覆盖别人的修改。
- `422 invalid-config`：按 `issues` 中的 `path` 和 `message` 修正配置。
- `400 bad-request`：检查 JSON 和必填字段。`500 write-failed`：检查配置路径和写入权限。

## 生成建议与读取统计

`POST /suggest` 发送 `{ mode, locale, tools: [{ name, description }], existing? }`。`mode` 为 `scheme` 时可用 `existing` 传入当前方案，为 `group` 时只生成组名和描述。`locale` 取 `zh` 或 `en`。建议在响应的 `result` 中，不会自动保存。

工具列表只取前 250 项，每项描述最多 240 个字符。`503` 表示缺少模型服务或模型配置，`504` 表示生成超时（默认 90 秒）。

`GET /heat?range=7d` 只返回本地统计，`entries` 中每项含 `name`、`n`、`sessions`、`last`。`range` 支持 `7d`、`30d`、`all`，缺省或无效时按 `7d` 处理。设置页另行查询 `dsh-context`，因此显示值可能不同。
