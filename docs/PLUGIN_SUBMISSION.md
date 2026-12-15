# 发行、社区登记与 DSH 插件市场

[返回首页](../README.md) · [安装](INSTALLATION.md) · [架构](ARCHITECTURE.md)

## 当前发行与 DSH Market

`dsh-become-human-web@latest` 是 DSH Web 与 Desktop 共用的预构建插件。发行包、校验文件和安装范围见[发行页](https://github.com/liangTc/dsh-become-human/releases/latest)与[安装指南](INSTALLATION.md)。

DSH Market 使用 `awesome-dsh-plugin` 社区目录。向其 `data/plugins/` 提交中英文条目时，项目地址指向 `plugins/become-human-web` 子目录，预构建包使用 [latest 下载入口](https://github.com/liangTc/dsh-become-human/releases/latest/download/dsh-become-human-web.tgz)。目录通过 npm 包的 `repository` 关联下载信息，插件目录的 `screenshots.json` 提供市场截图。条目由该目录维护者审核并合并。[市场发布指南](https://dshmarket.com/zh/guides/publish-a-plugin/) · [目录贡献规范](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)

### 每次发布正式版

1. 运行 `npm run release:package`。对同一次打包生成的版本归档和 `dsh-become-human-web.tgz` 核对 SHA-256。两个包必须逐字节一致，校验文件分别引用各自的文件名。
2. 以同一份已核对的包发布 npm 的 `latest` 标签。在 GitHub 正式版同时上传版本归档、`dsh-become-human-web.tgz` 及各自的 `.sha256`，将该正式版设为 Latest。预发布不更新这些入口。
3. 复查 `npm view dsh-become-human-web@latest version`，从市场使用的 [tgz](https://github.com/liangTc/dsh-become-human/releases/latest/download/dsh-become-human-web.tgz) 和 [SHA-256](https://github.com/liangTc/dsh-become-human/releases/latest/download/dsh-become-human-web.tgz.sha256) 重新下载并核对。市场的 `tarball` 指向同一固定文件名，后续无需逐版修改条目。

## 历史发布记录（beta.5 至 beta.28）

本节记录时的公开安装包为 **`0.7.0-beta.5` 测试版本（Prerelease），尚未开发完成**。安装入口为 [固定版本 Release](https://github.com/liangTc/dsh-become-human/releases/tag/v0.7.0-beta.5)，其中提供 [组合包](https://github.com/liangTc/dsh-become-human/releases/download/v0.7.0-beta.5/dsh-become-human-web-0.7.0-beta.5.tgz) 与 [SHA-256 校验文件](https://github.com/liangTc/dsh-become-human/releases/download/v0.7.0-beta.5/dsh-become-human-web-0.7.0-beta.5.tgz.sha256)。npm 包尚未发布；介绍页和社区条目继续保留测试状态。此前 beta.4 保留为历史发行。

`main` 已推进至 **beta.28 开发源码**。核心收敛为事件选择、单线行动执行、结果反馈与成长；学习降为默认停用的独立行为包。新增行为扩展协议及 Web 安装、配置、启停、升级和恢复，并继续修复上下文、记忆归属与多余解释尾句。开发源码需要自行构建，尚无对应公开 Release，不能把 beta.5 下载说成包含这些能力。公开 beta.5 仍有首次创建 Human 的已知初始化问题；修复自 beta.6 起进入开发源码。有限真实对话、本地扩展生命周期和同机共享缓存的原生模型检查不代表长期自然交流、任意扩展或最终发行包干净安装通过。

**`0.7.0-beta.5` 测试包**新增任务看板、统计、人格偏移与记忆整理、可配置 MCP 和 DSH 会话授权，以及 DSH 原生 DeepSeek API Key 适配。已有维护者 Windows 环境的构建、安装与启动记录；发布预构建包不扩大验证范围。原生通道的全新安装、实际凭据复用、后台首次启动及真实请求整链验证列入 [待测试清单](TESTING_STATUS.md)，不作为已验收能力宣传。原生适配不包含 DeepSeek 账号登录通道。

## 历史 DSH Plugin Radar 社区登记

本次登记目标为社区维护的 [AdamPlatin123/dsh-plugin-radar](https://github.com/AdamPlatin123/dsh-plugin-radar)，不是 DSH 官方商店。以其当前 [PLUGINS.md](https://github.com/AdamPlatin123/dsh-plugin-radar/blob/main/PLUGINS.md) 与 [README](https://github.com/AdamPlatin123/dsh-plugin-radar#readme) 为准：

1. 给本仓库添加 `dsh-plugin` topic。
2. Fork 上游，为 `PLUGINS.md` 的 **🔌 单插件** 表格追加一行；本项目用途属于 **Agent 能力**。若上游调整分类，按提交时的现有结构放置。
3. 使用与仓库一致的登记名 `dsh-become-human`，写明 Release、安装方式、兼容环境和限制，向上游提交 PR。
4. 登记运行级先填“待测”；PR 合并后再更新收录状态。作者自测不替代 Radar 的独立运行级判定。

可提交的条目描述示例：

```markdown
| dsh-become-human | [liangTc/dsh-become-human](https://github.com/liangTc/dsh-become-human) | DSH Web 单会话自主 Agent：人格、记忆、主动交流与可扩展事件循环，Web 与一个 IM 共享；[beta.5 测试包及校验值](https://github.com/liangTc/dsh-become-human/releases/tag/v0.7.0-beta.5)；[beta.28 开发源码](https://github.com/liangTc/dsh-become-human/blob/main/CHANGELOG.md)：核心选择/执行/反馈/成长、可选学习包、扩展管理及交流修复（需自行构建，未发新版包）；beta.5 首次创建有已知问题，最终发行包干净安装待测；Windows / Node 24+ / DSH 0.2.0-rc.2，测试版未完成 | 待测 |
```

PR 说明应注明实测限于 Windows 与 DSH `0.2.0-rc.2` 的 `web` profile：已有安装升级、真实模型、部分微信流程和本地隔离回归。不要据此声称所有渠道、干净机器、多插件共存或多日稳定性已通过。提交或被社区收录均不构成官方兼容认证；上游合并前不写“已收录”。

本项目登记 PR 为 [#967](https://github.com/AdamPlatin123/dsh-plugin-radar/pull/967)。登记条目保留“待测”；后续源码与待测状态变更更新同一 PR，无需重复登记。是否已合并及是否有评审意见，以该 PR 的实时页面为准。

## Release 与源码的安装边界

- 普通用户下载固定版本 `.tgz` 与 `.sha256`，按 [安装指南](INSTALLATION.md#使用预构建包推荐) 校验，再执行 `dsh plugin --profile web add <本地包路径>`。
- Git 仓库与源码 ZIP 不含 `client.js`、IM bundle 和 runtime 等完整预构建产物，需要先构建，不能直接登记为可安装的 Git bundle。
- 当前社区登记只需仓库说明与可下载的发行包，无需为此新建 bundle 分支或发布 npm。
- 若将来加入消费 JSON 索引的插件市场，再单独按其规范准备安装来源与固定版本；不能把 Release 下载地址伪装成 npm registry。

## DSH 自定义市场机制（独立流程）

截至 **2026-10-21**，DSH 官方文档描述的是实验性的**自定义插件市场**：维护者发布 JSON 索引，用户在当前 profile 添加索引源。官方文档明确默认不内置索引源；本页没有找到可以声称为“官方统一收录入口”的提交地址。[官方市场指南](https://deepseek-harness.github.io/deepseek-harness/guide/plugin-market)

可选路线：

| 路线 | 需要准备 | 状态说明 |
| --- | --- | --- |
| GitHub Release 附件 | 预构建 `.tgz`、校验值、说明与许可 | 用户可本地 `dsh plugin --profile web add` |
| npm | 可用包名、维护权限、已发布精确版本 | 发布成功前不宣传 `add 包名` 可用 |
| 自建或第三方插件集 | npm 来源或 Git 固定 commit、可访问索引 | 自建索引不等于 DSH 官方收录 |
| 社区发现 | 公开仓库说明、截图、`dsh-plugin` topic | topic 有助发现，不代表市场审核通过 |

官方主仓库推荐插件仓库使用 `dsh-plugin` topic。[DeepSeek Harness 仓库](https://github.com/deepseek-ai/deepseek-harness)

## 仓库与发行元数据

目标仓库为 [liangTc/dsh-become-human](https://github.com/liangTc/dsh-become-human)，维护者为 [ltc（liangTc）](https://github.com/liangTc)。仓库及 package.json 的 repository、homepage、bugs 已按该地址配置。推送源码、发布安装包和部署市场索引是各自独立的步骤，以下发行信息仍需在实际发布时确认：

- `https://github.com/liangTc/dsh-become-human`：项目仓库地址。
- npm 使用 `dsh-become-human-web`，发布时核对 `repository.directory` 为 `plugins/become-human-web`。
- 核对 `package.json` 的公开元数据；原创代码署名保留 Become Human contributors，Git 提交使用维护者提供的身份。
- Release tag、精确包版本、实际发布日期及完整 40 位 commit SHA。
- 图标使用 `docs/assets/avatar-pixel-icon.png`。市场截图在 `plugins/become-human-web/screenshots.json` 中声明，发布前核对可见内容与安装版本。
- 安全问题的联系渠道；不要填写不存在的邮箱或暗示平台官方支持。

## GitHub 公开仓库清单

- [ ] 核对 `.gitignore`：不包含 `.dsh-verify`、运行 homes、凭据、数据库、备份、认证链接、私人测试日志和聊天截图。
- [ ] 核对已暂存及历史内容；`.gitignore` 不会自动清除已经提交的数据。
- [ ] Apache-2.0 许可证覆盖本项目原创部分，保留第三方原有许可证与 NOTICE。
- [ ] README 清楚说明 Windows / Node / DSH 版本和当前限制，链接安装、使用、配置与架构。
- [ ] 每张配图提供用途明确的说明；概念图不冒充运行截图。
- [ ] 源码构建不依赖开发者私有目录、测试目录或 npm 缓存路径。
- [ ] 内部 runtime 不作为独立面向普通用户的安装包宣传。
- [ ] 公开版排除 WhatsApp 及其 GPL 依赖链和 QQ 的未授权扫码连接器，QQ 手动配置保留。
- [ ] 渠道数写为“12 种聊天适配实现与 Office 连接器”，不写“全渠道均已实测”；单 IM 绑定与替换旧绑定的语义明确。
- [ ] 在干净机器完成首次安装验收后再标记稳定；本次整理不等于完成该验收。

## Release 建议内容

1. 在源码中统一版本，在仓库根执行 `npm install --prefix plugins/become-human-web` 和 `npm run build --prefix plugins/become-human-web`。
2. 用 `npm run release:package` 生成组合包，用 `npm run release:source` 导出干净源码，检查实际清单和许可证；以脚本输出路径为准。
3. 为 `.tgz` 生成 SHA-256；将安装包和校验文件作为 Release 附件。
4. Release 说明写清兼容 DSH 精确版本、需要手动配置的字段、升级步骤、已知问题及真实测试范围。
5. 核对认证链接、凭据、内部机器路径和私人聊天未进入附件。

GitHub tag 只标识源码。若市场使用 Git 来源，构建产物必须能由其安装路径提供，或明确满足该 DSH 版本的构建授权要求；不要默认 Git 安装会执行所有构建脚本。预构建 npm 包或 `.tgz` 通常更便于用户安装。[官方打包说明](https://deepseek-harness.github.io/deepseek-harness/develop/basic/publish)

## 为插件集准备条目

发布仓库并得到固定提交后，可运行 `npm run release:market -- https://github.com/liangTc/dsh-become-human 完整40位提交SHA`。生成器先检查该公开提交是否带有匹配版本的预构建 bundle；缺少 runtime、client 或 IM 产物的源码提交会被拒绝。成功后写入 `dist/market/index.json`，仍需将索引部署到可信 HTTPS 静态地址，再添加到 DSH 的自定义市场。该命令不会发布索引，也不表示官方收录。

市场可以引用 npm 包或固定 Git 提交。本仓库包位于 `plugins/become-human-web`，因此 Git 记录必须带该目录。下面是**待填写模板，不是可直接发布的 JSON**：

```text
name: dsh-become-human-web
title.zh: Become Human · 自主 Agent
title.en: Become Human
description.zh: 为 DSH Web 增加统一人格、记忆、学习与主动行为的单会话 Agent。
repository.url: https://github.com/liangTc/dsh-become-human
repository.directory: plugins/become-human-web
version: 目标安装包的精确版本（必须与该包 package.json 一致）
publishTimestamp: 实际发布时间的 Unix 秒
source.type: git
source.url: https://github.com/liangTc/dsh-become-human
source.commit: 该版本的完整 40 位 commit SHA
source.path: plugins/become-human-web
engines.dsh: 0.2.0-rc.2
```

若使用 npm 来源，只有成功公开发布后才将 `source` 改成 npm 类型。不要把 GitHub Release 下载地址填为 npm registry，也不要使用会漂移的分支名代替 commit。

字段结构以官方市场文档和索引校验器为准。DSH 主仓库提供参考生成器，可在其开发环境中从插件列表生成索引；本仓库不内置或伪造官方市场 manifest。提交到第三方插件集时，按该集维护者公开的准则操作，核对其是否支持带子目录的 Git bundle。

## beta.5 历史提交简介

> Become Human 是面向 DeepSeek Harness Web 的单会话自主 Agent 插件，围绕人格、记忆、学习、目标、定时任务与主动交流组织事件循环。Web 与一个本人绑定的 IM 渠道共享会话，独立运行模块负责调度、额度与审批。公开测试包 beta.5 增加任务看板、统计、人格偏移与记忆整理、MCP 自行接入、DSH 会话授权和原生 DeepSeek API Key 适配，完整新装与原生请求仍待测试。项目尚未开发完成，完整运行要求 Windows、Node.js 24+ 与 DSH 0.2.0-rc.2。

不建议写“官方插件”“已入插件市场”“全平台即装即用”“所有 IM 实测”“永不停机”或“拥有真实情感”。这些说法超出当前交付和验证范围。
