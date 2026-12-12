# 节拍观察

这个 Human v1 插件为测试人物安排一次 60 秒后的节拍。到期事件提供「记录节拍」行为，执行后返回「已记录一次节拍。」。示例包括一个声明式页面，使用 Node.js 24+，无需安装第三方依赖。

## 测试与打包

在本示例目录执行以下命令。

```sh
npm test
npm pack --ignore-scripts --dry-run
npm pack --ignore-scripts
```

测试通过时显示 `pass 2`。测试用一个本地事件直接执行行为并核对回执，也检查了定时器引用、无关事件过滤和停用清理。最后一条命令生成 `dsh-human-pulse-example-0.1.0.tgz`。

## 安装并观察一次节拍

1. 在测试人物中打开 **Human → 插件 → 安装与管理**，选择本地 tgz，勾选信任，点击「安装并应用」。安装后核对包名 `dsh-human-pulse-example`，确认「节拍观察」已启用，打开同名页面。
2. 开启自主活动，运行 Human，确保当前处于允许活动的时段且有可用额度。60 秒是首次到期时间；实际处理取决于宿主的检查周期。
3. 在日志中查看定时触发、事件及后续任务。Human 选中「记录节拍」并执行后，任务结果会显示「已记录一次节拍。」。Human 也可以等待；执行该行为本身无需调用模型，选择行为时可能产生模型用量。

同一人物会记住一次性计划是否完成。重新测试完整流程时可使用新测试人物，或为一个独立的新计划更换定时 ID。在插件详情中停用可撤销注册，再从插件管理中卸载。

## 修改示例

| 文件 | 修改位置 |
| --- | --- |
| `index.mjs` | 注册事件、定时计划和行为。修改 `execute` 返回的 `summary`，再同步测试中的预期文字。 |
| `test/pulse.test.mjs` | 本地注册、行为调用和停用的断言。 |
| `package.json` | 包名、版本和页面声明。自行命名时同步修改代码里的 `owner`。 |
| `cordis.patch.yml` | 节点的 `name` 对应包名，节点的 `id` 对应页面声明的 `nodeId`。 |

仓库中的 `scripts/verify-plugin-lifecycle.mjs` 另用真实 Human 注册表和隔离数据库推进时间、认领事件、执行本示例并清理。先在仓库根目录运行 `npm ci --prefix plugins/become-human-web`，再运行 `node --import ./scripts/test-dependencies.mjs scripts/verify-plugin-lifecycle.mjs`。[在线开发手册](https://liangtc.github.io/dsh-become-human/)
