# 配置与统计

数据分两层保存：

- **共享方案与通用设置**：`DSH_HOME`（默认 `~/.dsh`）下的 `tool-lazy.json`，所有 profile 共用。用 `DSH_TOOL_LAZY_CONFIG` 可指定完整路径。不兼容旧文件里的 `config.presets`。
- **Agent 预设绑定（按 profile 生效）**：当前 profile 目录下的原生 `cordis.patch.yml`（默认 `~/.dsh/profiles/<profile>/cordis.patch.yml`，取自 `DSH_PROFILE_DIR` 或 `DSH_HOME` + `DSH_PROFILE`），写在 `id: dsh-tool-lazy` 条目的 `config.presets` 中。选择方案时立即写入，保留文件中的注释、其他插件配置和 `!!js` 表达式。

**设置页意外显示为空时，先检查路径、权限和 JSON。** 展示时读取失败会降级为空配置。保存时会重新读取原文件，无法读取或解析时拒绝覆盖。

插件通过配置文件旁的 `.lock` 文件串行化同一路径的写入。锁由系统在进程退出时释放，文件会保留，请勿在运行中删除。多个进程基于同一版本保存共享方案时，只有一个能成功，其他进程需重新加载并合并修改。手动编辑文件或旧版插件不受此锁保护。

## 配置示例

下面是 `tool-lazy.json` 的完整示例。将 `cua_run_code` 换成宿主实际的工具名。修改已有配置时保留当前 `revision`，推荐通过 [HTTP 接口](http-api.md) 保存。

```json
{
  "revision": 0,
  "config": {
    "version": 1,
    "schemes": [
      {
        "id": "daily",
        "title": "日常开发",
        "groups": [
          {
            "id": "desktop",
            "title": "桌面操作",
            "description": "需要查看屏幕或操作桌面应用时使用",
            "loading": "ondemand",
            "toolNames": ["cua_run_code"]
          }
        ]
      }
    ],
    "settings": { "keepAfterCompaction": 2 }
  }
}
```

当前 profile 的 `cordis.patch.yml` 中对应的预设绑定如下（通过设置页选择后自动写入，无需手工编辑）：

```yaml
- id: dsh-tool-lazy
  name: "@thinke5/dsh-tool-lazy"
  config:
    presets:
      my-preset:
        schemeId: daily
```

若绑定的方案已被删除，`tool-lazy` 运行时将该预设按未绑定处理（使用全部工具）；重新保存一个存在的方案即可恢复。

同一方案中，每个工具只能属于一个组。每组至少有一个工具，`disabledTools` 只能列出本组成员。`loading` 可选 `always`、`ondemand`、`off`；读取时无法识别的值按 `ondemand` 处理。

## 容易混淆的设置

- `promptSections` 控制组关闭、尚未打开、成员全部禁用或相关插件停用导致组内没有已注册工具时撤回哪些系统提示段。省略时自动匹配（`cua_run_code` 或 `cua` 对应 `computer-use:dsh-cua`）；`[]` 表示不撤回；指定名称列表则替代自动匹配。多个组共用同一段时，只要一个组仍生效，就保留该段。
- `settings.keepAfterCompaction` 省略时保留所有已打开的按需组，`0` 全部关闭。正整数表示保留最近使用的组数，按组内工具的最后调用时间排序，而不是按开组时间。
- `settings.incrementalSdk` 默认开启；显式设为 `false` 可关闭。保存后只影响新会话的 SDK 声明组织方式，不改变分组权限。
- `settings.generation` 同时填写 `provider` 和 `model` 才能覆盖宿主默认模型。`reasoningEffort` 可选，取值由服务商决定。

## 统计口径

「自动」优先显示 `dsh-context` 的非空统计，否则显示本地统计，两者不相加。本地只记录启用插件后的成功调用，不计 `run_code` 外层调用，也不回补历史。7 天和 30 天都按本地自然日计算，包含今天。
