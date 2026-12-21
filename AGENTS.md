# AGENTS.md

给在此仓库工作的 AI/协作者的简短说明。面向使用的说明见 [README.md](./README.md)，技术细节在 [docs/](./docs/)：

- [docs/architecture.md](./docs/architecture.md)：策略、运行时、目录注入、会话恢复与兼容层
- [docs/configuration.md](./docs/configuration.md)：配置结构、归一化与校验
- [docs/http-api.md](./docs/http-api.md)：HTTP 路由与错误码
- [docs/settings-page.md](./docs/settings-page.md)：设置页布局、交互与样式
- [docs/development.md](./docs/development.md)：构建、测试与约定

## 项目

- DSH 0.3 插件 `@thinke5/dsh-tool-lazy`（内部标识与日志前缀仍为 `dsh-tool-lazy`）：把工具编成可复用分组方案（scheme），绑定到 Preset，按 `always / ondemand / off` 加载；含 Host 运行时与 Web 设置页。
- 产物：`lib/index.js`（Host，ESM，external `@deepseek-ai/*`）、`lib/client.js`（浏览器，CJS `window.__ModuleLoader__.load` 包装，external 仅 `react` / `react-dom`）。

## 常用命令

- `pnpm install`；开发需 Node ≥26.13、pnpm 11。
- `pnpm run check`：格式/类型/lint → 单测 → 构建，提交前必跑。
- `pnpm test` / `pnpm test:watch`；`pnpm run fmt`（`vp fmt`）；`pnpm run build`（`vp pack`）。

## 目录

- `src/schema.ts` 数据模型与 `validateConfig`（Host 校验的唯一真源）；`src/config.ts` 原子读写 + revision。
- `src/policy.ts`、`src/runtime.ts`、`src/catalog.ts`、`src/registry.ts`：加载策略、guard 拦截、`tool_list` 注册、Host 能力探测。
- `src/suggest.ts` AI 建议；`src/stats.ts` + `src/heat.ts` 本地计数与 dsh-context 合并。
- `src/routes.ts` HTTP `/api/tool-lazy/*`；`src/index.ts` 插件入口。
- `src/client/model.ts` 纯函数草稿逻辑（须与 Host 校验保持一致）；`App.tsx` 页面；`api.ts` / `i18n.ts` / `styles.css`。
- `tests/*.test.ts`：Vitest，node 环境，不依赖浏览器。

## 约定与坑

- 简体中文用于文档/注释/UI 文案；`i18n.ts` 的 `zh` 与 `en` 必须同时补齐 key，`zh` 是类型来源。
- 不要直接 import `@deepseek-ai/*` 运行时包：`src/dsh.ts` 用结构化接口 + 能力探测，升级 Host 时降级而不崩。
- 客户端只能用 `src/heat.ts`、`src/schema.ts`（纯类型/纯函数）；不要引入 Node 内置模块。
- 校验规则改动需同步 `src/schema.ts` 与 `src/client/model.ts` 的 `validateDraft`，并补 `tests/clientLogic.test.ts` 一致性用例。
- 拖拽用原生 HTML5 DnD（`application/x-tool-lazy` MIME），无第三方依赖；新交互注意 `aria-label` 与双语。
- 设置页交互仅经过单测与构建验证，未做真实浏览器自动化；改动 UI 后应说明未实测范围。
- 数据文件：`$DSH_HOME/tool-lazy.json`、`$DSH_HOME/tool-lazy-stats.json`（环境变量可覆盖）。
