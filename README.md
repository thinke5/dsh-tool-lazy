# @thinke5/dsh-tool-lazy

让 DeepSeek Harness（DSH 0.3/0.4）只向模型展示常用工具，需要时再按组加载其他工具。

|                                                                                 工具懒加载概览                                                                                  |                                                                                    插件设置                                                                                     |                                                                                 编辑分组方案                                                                                  |
| :-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------: |
| [![工具懒加载概览](https://raw.githubusercontent.com/thinke5/dsh-tool-lazy/main/docs/images/main.jpg)](https://github.com/thinke5/dsh-tool-lazy/blob/main/docs/images/main.jpg) | [![插件设置](https://raw.githubusercontent.com/thinke5/dsh-tool-lazy/main/docs/images/setting.jpg)](https://github.com/thinke5/dsh-tool-lazy/blob/main/docs/images/setting.jpg) | [![编辑分组方案](https://raw.githubusercontent.com/thinke5/dsh-tool-lazy/main/docs/images/edit.jpg)](https://github.com/thinke5/dsh-tool-lazy/blob/main/docs/images/edit.jpg) |

## 安装

在已安装 DSH CLI 的环境中，将插件安装到指定 profile：

```bash
dsh plugin --profile <profile> add @thinke5/dsh-tool-lazy
```

Web：

```bash
dsh plugin --profile web add @thinke5/dsh-tool-lazy
```

桌面端：

```bash
dsh plugin --profile desktop add @thinke5/dsh-tool-lazy
```

## 配置第一个按需组

1. 打开「设置 → 工具懒加载」，新建方案。例如，把浏览器工具放入「网页操作」组，描述填「需要打开网页、点击或截图时使用」，加载方式选「按需」。模型会根据组名和描述决定何时打开它。
2. 点「完成编辑」返回页面草稿，再点**「保存」**保存方案。方案在所有 profile 间共享；修改共享方案会影响所有绑定它的 profile。
3. 在左侧「Agent 预设」中为当前 profile 选择方案。选择会**立即保存**到当前 profile 的原生配置（`<DSH_HOME>/profiles/<profile>/cordis.patch.yml` 中 `dsh-tool-lazy` 插件的 `config.presets`），不需要点「保存」，也不会提交方案草稿。不同 profile 的同一个预设可以使用不同方案；取消选择只影响当前 profile。
4. 在该预设的会话中，模型会看到按需组目录。调用 `open_tool_group({ group: "网页操作" })` 后，组内当前可用的工具即可在本次会话中使用；压缩后按保留设置，部分已打开组可能被关闭。

**升级说明：** 预设与方案的绑定不再保存在全局 `~/.dsh/tool-lazy.json` 中，也不兼容旧文件里的 `presets` 字段。升级后请在每个 profile 的设置页重新为预设选择方案。删除某方案并保存后，其他 profile 指向该方案的绑定自动视为未绑定（不会跨 profile 改写对方文件）。

相关插件关闭后，设置页会把暂不可用的工具合并提示。可以展开详情，按全部、单个分组或单个工具清理；每次清理都需二次确认，且只修改当前草稿。清理会保留空分组和其他工具，保存后生效。

**移出分组不等于禁用。** 未分组的工具始终常驻，删除分组也会让其中的工具恢复常驻。要停用整组，选「关闭」；只停用一个工具，在组内禁用它。跨组移动会清除原禁用状态。`run_code` 和 `open_tool_group` 不受这些限制。

## 工具声明增量加载

新会话默认开启「工具声明增量加载」。如需使用原生整段更新，在「设置 → 工具懒加载 → 全局设置」（方案下方）关闭开关并保存。已有会话沿用原模式。

打开按需组后，插件把该组的 `run_code` 声明放在独立提示段中，通常无需重发基础 SDK。分组内容改变时按组更新，普通工具权限、调用方式和压缩保留设置不变。界面仍可能显示提示更新；此功能减少重复声明，不保证提高缓存命中率。

遇到不支持的宿主、声明格式变化或绑定不一致时，会话回退到原生 SDK。基础说明本身变化或上下文压缩时仍可能重发基础段。

## AI 自动分组

已有分组时，AI 只整理组内工具；空方案才使用全部已知工具。AI 使用已保存的模型设置，换模型后请先保存。

- **替换**会重建分组，统一设为按需，并重置组内禁用和提示段设置。
- **追加**只接收尚未分组的工具。如果建议中的工具都已分组，追加不会改变方案。

参阅 [配置与统计](docs/configuration.md)、[HTTP 接口](docs/http-api.md)、[运行时约束](docs/architecture.md) 和 [升级说明](CHANGELOG.md)。
