<p align="center">
  <img src="docs/assets/banner-pixel.png" alt="Become Human 像素风横幅" width="100%">
</p>

# Become Human

**以独立人格为核心，拥有记忆与自主行动能力，能通过插件拓展自己的 Personal Agent。**

Human 运行在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 中。它从人物设定出发，结合与你相处的经历、反馈和目标，决定下一步做什么；遇到能力缺口时，可以提出开发请求，在你批准后获得新能力。

[English](README.en.md) · [安装指南](docs/INSTALLATION.md) · [使用指南](docs/USAGE.md) · [升级计划](docs/UPGRADE_PLAN.md) · [未完成项](docs/UPGRADE_BACKLOG.md) · [测试记录](docs/TESTING_STATUS.md)

在 DSH 保存模型配置后，Human 会同步提供商、模型目录和凭据状态。可在 **Human → 设置 → 模型与对话** 查看[同步状态](docs/USAGE.md#跟随-dsh-模型配置)。

## 核心能力

- **持续人格**：保留身份、关系、记忆与兴趣。可选的人格变化有依据，可以查看和撤回。
- **自主行动**：根据事件与目标选择行动、协商或等待；支持工作观察、主动交流和任务推进。
- **插件扩展**：接入工具、行为、事件、定时活动与页面，也可结合 MCP 和 Skills 扩展工作方式。
- **同一个伙伴**：Web 与已配对手机延续同一主会话，行动、结果和用量可追踪。

## 如何拓展自己

Human 按以下流程拓展能力：

**提出能力缺口 → 说明需求与范围 → 主人批准 → 宿主模型开发与测试 → 宿主核验并安装**

插件由宿主安装和管理，新增工具继续遵守授权。首版支持无外部运行时依赖的新 Human v1 插件，并支持连续运行恢复、多意图管理和后续计划修订。[设计与边界](docs/CORE_DESIGN.md)

一个日志插件已完成从提出能力缺口、主人批准到真实模型开发、测试、宿主安装、调用与重启的验收。[测试记录](docs/TESTING_STATUS.md)

> **最新版** 支持 Windows Desktop 0.3.0-rc.2，改进对话中断恢复和时间线导出，精简任务与设置页。[发行说明](https://github.com/liangTc/dsh-become-human/releases/latest)

## 开始使用

**Desktop** 支持 DSH `0.2.2-rc.3` 和 `0.2.2-rc.5`，Windows 还支持 `0.3.0-rc.2`。下载最新安装包，在「插件 → 添加插件」填入 tgz 绝对路径，再启用并重启。[预构建包](https://github.com/liangTc/dsh-become-human/releases/latest/download/dsh-become-human-web.tgz)

**Web** 使用 DSH `0.2.0-rc.2` 和 Node.js 24+。在宿主配置模型后执行以下命令。Windows 请用 [PowerShell 安装步骤](docs/INSTALLATION.md#从-npm-安装)。

```sh
human_version=$(npm view dsh-become-human-web@latest version --registry=https://registry.npmjs.org/) &&
npx --yes --registry=https://registry.npmjs.org/ --package=pnpm@11.28.5 --package=@deepseek-ai/dsh@0.2.0-rc.2 -- dsh plugin --profile web add "dsh-become-human-web@${human_version:?}" --registry=https://registry.npmjs.org/
npx --yes --registry=https://registry.npmjs.org/ --package=pnpm@11.28.5 --package=@deepseek-ai/dsh@0.2.0-rc.2 -- dsh web --no-open
```

打开 **Human → 选择模型 → 设置人物与额度 → 创建并启动**。自主活动和人格偏移默认关闭，按需开启。升级前按[安装指南](docs/INSTALLATION.md)备份并停止对应服务；源码需自行构建。

Human 依赖宿主运行，模型调用会产生费用。数据主要保存在本机，配置的模型、搜索和 IM 服务会接收调用所需内容。

## 开发与许可

第一次写 Human 插件，可以从[清单统计工具](docs/examples/human-checklist-tool/README.md)开始。打包安装后，粘贴两行文本就能核对执行回执。希望由 Human 自己实现能力时，参见[开发申请、验收与安装](docs/PLUGIN_DEVELOPMENT.md)。[在线插件开发手册](https://liangtc.github.io/dsh-become-human/)提供完整教程和三个可下载的示例包。离线阅读可在源码根目录运行 `npm run docs:build`，再打开 `dist/handbook/index.html`。

[插件生命周期](docs/PLUGIN_LIFECYCLE.md) · [行为接口](docs/BEHAVIOR_API.md) · [页面接口](docs/EXTENSION_PAGES.md) · [贡献指南](CONTRIBUTING.md) · [问题反馈](https://github.com/liangTc/dsh-become-human/issues)

原创代码与文档采用 [Apache-2.0](LICENSE)。感谢 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)、[dsh-im](https://github.com/xmanrui/dsh-im) 和 [Humanizer](https://github.com/blader/humanizer)；第三方归属见 [NOTICE](NOTICE) 与[许可说明](THIRD_PARTY_NOTICES.md)。
