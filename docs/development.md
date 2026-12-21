# 开发

## 环境与命令

- Node ≥26.13、pnpm 11。
- `pnpm install`；`pnpm run check`（`vp check && vp test run && vp pack`）提交前必跑。
- `pnpm test` / `pnpm test:watch`：Vitest，node 环境，不依赖浏览器。
- `pnpm run typecheck`（`vp check`，tsc + oxlint + 格式）、`pnpm run fmt`、`pnpm run build`（`vp pack`）、`pnpm run watch`。

## 构建产物

- Host：`lib/index.js`（ESM，target es2024），external `@deepseek-ai/*`；带 `lib/index.d.ts` 与 sourcemap。
- 客户端：`lib/client.js`，CJS 包装 `window.__ModuleLoader__.load({ id: "@thinke5/dsh-tool-lazy", ... })`，external 仅 `react` / `react-dom`；入口 `src/client/index.tsx`。
- 构建由 `vite.config.ts` 的 `pack` 配置定义（host / client 两个 entry）。

## 包元数据

- `package.json`：`dsh.bundle.patch = ./cordis.patch.yml`、`dsh.client.platform = web`、`dsh.client.inject` 声明客户端依赖（locale、settings、slots）。
- `cordis.patch.yml` 以 bundle patch 将插件行挂到 Host（插件名即包名）。
- `locale/*.json` 提供插件元数据的标题与描述。

## 目录

- `src/`：Host 代码（见 [architecture.md](architecture.md)）。
- `src/client/`：设置页。
- `tests/`：7 个测试文件共 76 个用例：`schema`、`policy`、`config`、`suggest`、`stats`、`runtime`、`clientLogic`。

## 约定

- 文档/注释/UI 文案以简体中文为主；`i18n.ts` 的 `zh` 与 `en` 必须同时补齐 key，`zh` 是类型来源。
- 不要直接 import `@deepseek-ai/*` 运行时包：`src/dsh.ts` 用结构化接口 + 能力探测，升级 Host 时应降级而非崩溃。
- 客户端只能使用纯函数/类型模块（`src/heat.ts`、`src/schema.ts`）；不要引入 Node 内置模块。
- 校验规则改动需同步 `src/schema.ts` 与 `src/client/model.ts` 的 `validateDraft`，并补 `tests/clientLogic.test.ts` 一致性用例。
- 拖拽使用原生 HTML5 DnD，无第三方依赖；新增交互需注意 `aria-label` 与双语。
- 设置页交互仅经过单测、构建与本地 mock 浏览器走查，未做真实 Host 挂载后的自动化；改动 UI 后应说明未实测范围。
- 数据文件：`$DSH_HOME/tool-lazy.json`、`$DSH_HOME/tool-lazy-stats.json`（环境变量可覆盖）。
- 更多使用与设计说明见根目录 [README.md](../README.md) 与 [AGENTS.md](../AGENTS.md)。
