# 0.7.0 发行与验收

本页保留 `0.7.0` 的验收标准及实际边界。本次先发布正式版本，Web 与 Desktop 的 24 小时跨日观察继续运行，完整稳定性门禁尚未通过。发布决定不改变测试结果，公开安装包以 GitHub Release 为准。

## 支持范围

- Windows DSH Web `0.2.0-rc.2`，Node.js 24+，pnpm `11.28.5` JavaScript CLI。
- Windows DSH Desktop `0.2.2-rc.3`、`0.2.2-rc.5`，使用应用自带运行环境。
- 一个组合包提供持久人格与记忆、主会话、工具与插件、多意图和目标规划。自主行动、人格偏移与新增工具沿用各自开关和授权。
- 获批插件开发限新的、无外部运行时依赖的 Human v1 插件。审批保留主人原始需求及反馈版本；等待修订时不能批准，已批准内容不能被悄悄替换。
- 宿主使用审批绑定的验证器，先检查安装包结构和真实 Human 注册、清理合同，再核验模型业务测试及安装回执。通用合同检查不等于业务语义正确；本次验收还会独立调用已安装工具核对结果。

Web 和 Desktop 分别验收，不能用一个入口的通过代替另一个。既有微信绑定不在验收中迁移或重绑。其它 IM 平台、Linux/macOS、任意第三方插件与系统开机服务不扩大为本次承诺。

## 发布门槛

| 项目 | 通过条件 |
| --- | --- |
| 发行物 | 主包、内部运行时、锁文件版本一致；包清单、许可和公开导出检查通过；记录 tgz SHA-256。 |
| 自动回归 | 恢复、多意图、目标修订、能力请求及既有发布回归全部通过；实际进程崩溃检查验证未知写入不重放、已发表回复不重复。 |
| Web 安装升级 | 由真实 DSH CLI 安装最终 tgz；全新数据目录与 beta.45 升级各通过，重启保留人物、会话、记忆、权限和插件，暂停及连续运行意图符合原设置。 |
| Desktop 安装升级 | 在支持的实际 Desktop 运行环境完成同样检查；打开新功能页面，验证审批、重启状态及可见错误。模拟 Desktop 上下文不等于此项通过。 |
| 自主扩展 | 真实业务需求进入 Human，由模型提出能力缺口；测试主人审核批准后，真实宿主模型完成开发、最终包测试、安装、调用及重启。管理 API 预填提案不计为自主发现。 |
| 故障恢复 | 临时故障不会因为固定次数耗尽永久停止；恢复不覆盖用户暂停、维护停止或保护条件，错误明确可见，未知外部写不重放。 |
| 跨日运行 | 同一候选包在独立 Web 和 Desktop 环境各连续观察至少 24 小时，覆盖一个真实安静时段、次日恢复、消息与计划推进、一次中断后的恢复；记录实际经过时间、请求数、资源趋势及失败。模拟推进时钟与短测单独记录。 |
| 可追溯结果 | 每项保存版本、包哈希、环境、执行时间、预期/实际及原始证据位置；待测、失败、环境阻塞不能合并成通过。最终发布使用验收的同一份 tgz。 |

24 小时是本次最低稳定性观察窗口，不代表任意负载、任意模型都已验证。长期人格变化质量、七天真实反馈与供应商账单核对继续独立记录，不用角色化表达或经过天数证明人格进化。

## 本地候选与安装

源码根目录执行：

```powershell
npm ci --prefix plugins/become-human-web
npm run build
npm run verify:stable
npm run release:package
npm run release:source
```

构建输出为 `dist/packages/dsh-become-human-web-0.7.0.tgz`，同目录保存 `.sha256` 与 `release-manifest.json`。构建 manifest 中的 `candidate` 和 `published:false` 保留构建时状态；公开发布状态以 GitHub Release 为准。发布沿用已验收的同一份 tgz，不因文档或发布状态变化重打包。

**2026-12-14 起使用显式对照包。** 上文版本号仅对应历史验收。将候选和上一正式版的路径、各自已核对的 SHA-256 以及本轮证据目录传给门禁。旧包必须是更低版本的正式包，安装记录中必须能核对两次实际安装及顺序。

```powershell
npm run verify:readiness -- --tgz $candidate --sha256 $candidateHash --old $previous --old-sha256 $previousHash --evidence $evidenceDir
```

门禁仅读取证据目录的 `evidence-index.json` 明确列出的证据，核对安装包哈希、源码指纹、实际宿主版本、真实模型结果、界面检查和 24 小时运行记录，输出 `dist/release-readiness.json`。缺项或失败返回非零退出码。准备过程中可在上述命令末尾增加 `--allow-pending` 生成进度报告；此参数不改变 `ready` 判定，也不放宽发布条件。

在独立测试 DSH_HOME 中，用该包的绝对路径安装；不要把示例中的占位路径直接执行。Desktop 在「插件 → 添加插件」选择同一个包。Web 的安装和启动均固定宿主与包管理器，不修改全局工具：

```powershell
npx --yes --registry=https://registry.npmjs.org/ --package=pnpm@11.28.5 --package=@deepseek-ai/dsh@0.2.0-rc.2 -- dsh plugin --profile web add <absolute-tgz-path> --registry=https://registry.npmjs.org/
npx --yes --registry=https://registry.npmjs.org/ --package=pnpm@11.28.5 --package=@deepseek-ai/dsh@0.2.0-rc.2 -- dsh web --no-open
```

本轮环境的全局 `@pnpm/exe 11.23.0` 在升级写入完成后两次以 Windows `0xC0000005` 退出，DSH 正确判为失败；不能据此重放未知操作或把已写入文件视为成功。固定 `pnpm 11.28.5` 的 JavaScript CLI 后，新装和升级分别验证。其它 pnpm 版本没有因此被一概判为不兼容。完整的备份、停止和恢复说明见[安装与升级](INSTALLATION.md)。

升级失败时先停止对应宿主并保留故障证据，再使用升级前完整备份和原 beta.45 包恢复。不能把装回旧代码等同于数据回滚，也不能重发未知状态的外部写入。

## 发布操作

常规流程在所有门槛通过后发布同一 tgz、校验文件、公开源码和发行说明。本次决定在跨日观察结束前先发布 `0.7.0`，发行说明明确保留这项未完成验收；不将门禁报告改成通过。公开发布不升级本机生产安装，也不停止后台观察。

[测试记录](TESTING_STATUS.md) · [核心设计](CORE_DESIGN.md) · [插件接口](PLUGIN_LIFECYCLE.md)
