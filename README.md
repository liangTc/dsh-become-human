<p align="center">
  <img src="docs/assets/banner-pixel.png" alt="Become Human 像素风横幅" width="100%">
</p>

# Become Human

**以独立人格为核心，拥有记忆与自主行动能力，能通过插件拓展自己的 Personal Agent。**

Human 运行在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 中。它从人物设定出发，结合与你相处的经历、反馈和目标，决定下一步做什么；遇到能力缺口时，可以提出开发请求，在你批准后获得新能力。

[English](README.en.md) · [安装指南](docs/INSTALLATION.md) · [使用指南](docs/USAGE.md) · [测试记录](docs/TESTING_STATUS.md)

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

> **0.7.2** 遇到模型空回复时会在当轮补答一次。新建会话默认使用数字伙伴 Human，日常聊天只加载一份表达指南。[发行说明](https://github.com/liangTc/dsh-become-human/releases/tag/v0.7.2)

## 开始使用

开发分支内置「个人工作助手」。可在首次设置时选择，并在工作观察中指定允许的 DSH 会话及本地工作目录。Linux 和 macOS Web 的源码安装步骤见[安装指南](docs/INSTALLATION.md#posix-source)。

Windows DSH Desktop `0.2.2-rc.3 / rc.5`：下载 [0.7.2 组合包](https://github.com/liangTc/dsh-become-human/releases/download/v0.7.2/dsh-become-human-web-0.7.2.tgz)，在「插件 → 添加插件」中填入文件绝对路径，启用并重启。

Windows DSH Web `0.2.0-rc.2`，Node.js 24+，先在宿主配好模型。安装与启动固定使用已验证的 pnpm `11.28.5` JavaScript CLI，无需修改全局 pnpm：

```powershell
npx --yes --registry=https://registry.npmjs.org/ --package=pnpm@11.28.5 --package=@deepseek-ai/dsh@0.2.0-rc.2 -- dsh plugin --profile web add https://github.com/liangTc/dsh-become-human/releases/download/v0.7.2/dsh-become-human-web-0.7.2.tgz --registry=https://registry.npmjs.org/
npx --yes --registry=https://registry.npmjs.org/ --package=pnpm@11.28.5 --package=@deepseek-ai/dsh@0.2.0-rc.2 -- dsh web --no-open
```

打开 **Human → 选择模型 → 设置人物与额度 → 创建并启动**。自主活动和人格偏移默认关闭，按需开启。升级前按[安装指南](docs/INSTALLATION.md)备份并停止对应服务；源码需自行构建。

Human 依赖宿主运行，模型调用会产生费用。数据主要保存在本机，配置的模型、搜索和 IM 服务会接收调用所需内容。

## 开发与许可

[插件生命周期](docs/PLUGIN_LIFECYCLE.md) · [行为接口](docs/BEHAVIOR_API.md) · [页面接口](docs/EXTENSION_PAGES.md) · [贡献指南](CONTRIBUTING.md) · [问题反馈](https://github.com/liangTc/dsh-become-human/issues)

原创代码与文档采用 [Apache-2.0](LICENSE)。感谢 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)、[dsh-im](https://github.com/xmanrui/dsh-im) 和 [Humanizer](https://github.com/blader/humanizer)；第三方归属见 [NOTICE](NOTICE) 与[许可说明](THIRD_PARTY_NOTICES.md)。
