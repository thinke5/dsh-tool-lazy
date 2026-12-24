# 配置与统计

数据目录取 `DSH_HOME`，默认 `~/.dsh`。用 `DSH_TOOL_LAZY_CONFIG` 和 `DSH_TOOL_LAZY_STATS` 可分别指定配置文件 `tool-lazy.json` 和统计文件 `tool-lazy-stats.json` 的完整路径。

**设置页意外显示为空时，先检查路径、权限和 JSON，再保存。** 读取失败会返回空配置，保存会覆盖原文件。多个进程不要同时写同一份配置，版本检查不能代替跨进程锁。

## 配置示例

下面是新配置文件的完整示例。将 `my-preset` 和 `cua_run_code` 换成宿主实际的预设 ID 和工具名。修改已有配置时保留当前 `revision`，推荐通过 [HTTP 接口](http-api.md) 保存。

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
    "presets": { "my-preset": { "schemeId": "daily" } },
    "settings": { "keepAfterCompaction": 2 }
  }
}
```

同一方案中，每个工具只能属于一个组。每组至少有一个工具，`disabledTools` 只能列出本组成员。`loading` 可选 `always`、`ondemand`、`off`；读取时无法识别的值按 `ondemand` 处理。

## 容易混淆的设置

- `promptSections` 控制组关闭、尚未打开、成员全部禁用或相关插件停用导致组内没有已注册工具时撤回哪些系统提示段。省略时自动匹配（`cua_run_code` 或 `cua` 对应 `computer-use:dsh-cua`）；`[]` 表示不撤回；指定名称列表则替代自动匹配。多个组共用同一段时，只要一个组仍生效，就保留该段。
- `settings.keepAfterCompaction` 省略时保留所有已打开的按需组，`0` 全部关闭。正整数表示保留最近使用的组数，按组内工具的最后调用时间排序，而不是按开组时间。
- `settings.generation` 同时填写 `provider` 和 `model` 才能覆盖宿主默认模型。`reasoningEffort` 可选，取值由服务商决定。

## 统计口径

「自动」优先显示 `dsh-context` 的非空统计，否则显示本地统计，两者不相加。本地只记录启用插件后的成功调用，不计 `run_code` 外层调用，也不回补历史。7 天和 30 天都按本地自然日计算，包含今天。
