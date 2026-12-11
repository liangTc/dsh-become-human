# Become Human

**以独立人格为核心，拥有记忆与自主行动能力，能通过插件拓展自己的 Personal Agent。**

`0.7.2` 面向 Windows DSH Web 和 Desktop，两端共用这个安装包。[发行说明](https://github.com/liangTc/dsh-become-human/releases/tag/v0.7.2)

## 能力

- 持久的人物、关系、记忆与主会话，Web 与已配对手机共享上下文。
- 根据事件与目标选择行动、协商或等待，多个意图分别推进，后续计划可以修订。
- 插件提供工具、行为、事件、定时活动和页面；MCP 与 Skills 按配置接入。
- 发现能力缺口后说明需求与范围，保留原始需求并按主人反馈修订；批准后由宿主模型开发、测试，通过合同和回执核验后安装。首版限无外部运行时依赖的新 Human v1 插件，新增工具继续遵守授权。

## 安装

源码开发版另含「个人工作助手」预设，可观察已授权的 DSH 会话和指定目录中的文件变动。Linux 和 macOS Web 可按[源码安装步骤](docs/INSTALLATION.md#posix-source)试用。

支持 Windows DSH Web `0.2.0-rc.2` 与 Windows DSH Desktop `0.2.2-rc.3 / rc.5`。Web 验证使用 Node.js 24+ 与 pnpm `11.28.5` JavaScript CLI，Desktop 使用应用自带运行环境。

下载 `dsh-become-human-web-0.7.2.tgz` 并核对同版 SHA-256，再通过宿主安装。[安装包与校验文件](https://github.com/liangTc/dsh-become-human/releases/tag/v0.7.2)

- **Desktop**：插件 → 添加插件 → 填入 tgz 路径 → 安装并启用 → 重启。
- **Web** 使用固定版本的 pnpm 和 DSH，在 `web` profile 添加组合包并启动宿主。[命令示例](docs/INSTALLATION.md#使用预构建包推荐)

打开 **Human → 选择模型 → 设置人物与额度 → 创建并启动**。自主活动和人格偏移默认关闭，按需开启。模型先在宿主配置，凭据通过引用解析；首次设置不接收明文密钥。

组合包包含管理界面和专用后台，不能把内部 runtime 单独装进日常 DSH profile。Web 和 Desktop 各自保存 Human 数据。升级前备份并停止对应宿主，失败时用完整备份恢复；详见[安装与升级](docs/INSTALLATION.md)。

## 运行与边界

连续运行在宿主重开后恢复；临时运行故障先快速重试，随后低频等待。用户暂停、维护停止与保护条件继续生效；未知外部写入等待核对，不自动重放。宿主必须运行，此功能不会自动注册系统服务。

插件开发费用由宿主计量，不计入 Human 自主额度。实际代码执行沿用宿主权限；安装审批不自动授权新增工具。模型调用、配置的搜索与 IM 服务会接收完成调用所需内容。

自主发现缺口、人格变化效果与跨日运行分别验收，结果以[测试记录](docs/TESTING_STATUS.md)及对应发行包验收报告为准。0.7.2 的平台验收范围为 Windows。开发分支的 Linux、macOS Web 和 Apple Silicon Desktop 原生验收见[平台测试记录](docs/TESTING_STATUS.md)。

[使用指南](docs/USAGE.md) · [配置说明](docs/CONFIGURATION.md) · [插件生命周期](docs/PLUGIN_LIFECYCLE.md) · [核心设计](docs/CORE_DESIGN.md)

## 开发与许可

从完整源码根目录执行 `npm ci --prefix plugins/become-human-web`、`npm run build`、`npm run verify:stable`、`npm run release:package`。完成实际宿主和跨日验收后运行 `npm run verify:readiness` 检查发布条件。已安装目录不作为源码开发目录。

原创代码采用 [Apache-2.0](LICENSE)。感谢 DeepSeek Harness、dsh-im 与 Humanizer；第三方归属与许可见 [NOTICE](NOTICE)、[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 [IM 依赖许可](im/licenses/INDEX.md)。本项目由社区独立维护。
