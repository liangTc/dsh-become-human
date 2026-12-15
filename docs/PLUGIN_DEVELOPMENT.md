# 让 Human 开发并安装插件

当一项任务确实缺少能力时，Human 可以提出开发请求。主人批准后，DSH 创建独立工作会话，使用宿主模型编写、打包和测试代码。宿主核对产物后安装到当前 Human。这个入口适合新的、无外部运行时依赖的 Human v1 插件。已经有本地源码、需要添加页面或接入公开资料来源时，可使用[手写插件注册合同](PLUGIN_LIFECYCLE.md)。

## 先把业务要求写成可验收的例子

假设你希望 Human 统计**你贴进聊天的日志文本**。可以这样描述需求：

> 每行行首若为 `INFO`、`WARN` 或 `ERROR` 加空格，就给该级别加一。忽略其他行。返回三个计数，缺少的级别填零。只处理我给的文本。

| 输入 | 应当发生什么 |
| --- | --- |
| `{"text":"WARN slow\nERROR retry\nTRACE detail"}` | 返回 `{"INFO":0,"WARN":1,"ERROR":1}` |
| `{"text":""}` | 返回三个零 |
| `{"text":"INFO ok","path":"some.log"}` | 参数校验拒绝多余的 `path` 字段 |

在 **插件 → 能力开发 → 查看需求与授权** 核对原始需求、预期结果、开发范围、包名和工作目录。上述任务只需读取输入文本，如果提案打算扫描整个日志目录，可以写明原因并点 **要求修订后再批准**。Human 回应反馈并产生新版本后，再勾选同意并点 **批准开发并安装**。模型用量记在这个 DSH 工作会话；新增写工具的实际操作仍需逐笔批准。

## 核对安装后的实际输出

从 0.7.4 起，Human 允许只处理输入数据的插件在提案里附带一个 `sample`。批准前核对局部工具名、输入和完整预期输出。下例对应上面的日志统计。两个 JSON 字段都是字符串。

```json
{
  "sample": {
    "capability": "count-log",
    "inputJson": "{\"text\":\"WARN slow\\nERROR retry\\nTRACE detail\"}",
    "expectedJson": "{\"INFO\":0,\"WARN\":1,\"ERROR\":1}"
  }
}
```

样例只放合成数据。每个 JSON 字段上限 4096 字节。工具须声明为本地、只读、允许安全重试，作用域仅限提供的输入，例如 `effect: 'read'`、`backend: 'local'`、`scope: 'provided-input-only'`、`retrySafe: true`。不要附加访问凭据、路径、真实工作内容或外部请求。插件按受信任的本机代码运行，样例检查无法隔离任意代码。

安装器先核对包和注册归属，再用已注册的工具调用样例，重启独立后台后再次核验。比较完整 JSON 的值，允许对象键顺序不同。若输出还含有摘要，应把摘要一同写进预期结果。样例不会进入日常任务历史，也不会解锁自主执行权限。仅在插件自测中断言成功不能取代这一步。

缺少可执行的只读样例时显示“已安装，待业务验证”。有真实写入的功能请通过隔离测试或预览检查。验证未通过时安装器尝试恢复原包和原配置。恢复失败会保留恢复资料并阻止继续修改，详情可在插件安装记录中查看。重启后丢失能力与首次注册失败分别记在“重启再测”和“能力注册”阶段。

## 开发会话要交付哪些文件

在审批页显示的工作目录中开发。宿主会预先放好三份文件，各项标识随任务变化。

| 文件 | 由谁提供，用在哪里 |
| --- | --- |
| `.human-development.json` | 宿主保存本版规格。包名、初始版本、任务 ID 和批准摘要均取自这里。根据 `requirementBasis` 和 `ownerFeedback` 核对具体业务约束。 |
| `.human-plugin-reference.md` | 0.7.3 宿主提供的注册示例。示例里的批准信息是文字占位符，须按任务消息填写。 |
| `.human-verify.mjs` | 宿主固定的验证器。使用开发消息给出的完整命令执行。 |
| `package.json`、`cordis.patch.yml`、`index.mjs` | 作者编写的可安装插件。运行期使用的同包辅助模块也要列入 `files`。 |
| `test/plugin.test.mjs` | 作者编写的 `node:test` 业务测试，留在开发目录，在最终归档上运行。 |
| `plugin.tgz` | 作者交给宿主的 npm 归档。宿主接受的压缩包上限为 5 MiB。 |

### 清单和注册

在 0.7.3 中，原样复制参考文件里的 `development` 字符串会导致包校验失败。请直接复制开发任务消息给出的 `{"taskId":"…","approvalDigest":"…"}` 对象，两项都使用本次批准的实际值。使用带作用域的包名（如 `@team/log-count`）时，给节点单独起名（如 `human-extension.log-count`），在 YAML 的 `name` 中保留完整包名并加引号。

- 清单使用规格中的包名和版本 `0.1.0`，设置 `type: "module"`、一个 ESM `main` 入口、`dsh.human.plugin.version: 1`。把规格中真实的 `taskId` 和 `approvalDigest` 放入 **对象** `dsh.human.development`。最小 `files` 为 `["index.mjs","cordis.patch.yml"]`。
- `dsh.bundle.patch` 指向包内补丁。补丁顶层只有一个 `insert`，其中只有一个节点，节点 `name` 与包名一致，`id` 使用 `human-extension.` 前缀。带作用域的 YAML 包名应加引号，例如 `name: "@team/log-count"`。
- 入口使用具名导出 `apply` 和 `inject = ['humanPlugins']`。在 `ctx.effect` 中用清单的包名注册，从 effect 返回调用句柄 `dispose()` 的清理函数。能力的输入合同和 `execute` 都在 `capabilities[i].descriptor` 中。每层对象 schema 显式指定 `additionalProperties: false`。
- 自动开发验证器使用真实的能力、行为与事件注册表，也能登记这些事件的定时活动和同步钩子。专用页面、来源提供方和学习工作流走各自的扩展入口。[页面接口](EXTENSION_PAGES.md) · [来源插件示例](examples/human-public-source-plugin/README.md)
- 插件运行期可导入 Node 内建模块及归档内的模块。此开发入口不接受外部依赖，包括 peer、dev、optional 和捆绑依赖，也不支持 `package.exports`、默认导出、额外注入或 `Config` 导出。

### 打包和写测试

在任务目录运行：

```sh
npm pack --dry-run --ignore-scripts
npm pack --ignore-scripts --cache .npm-cache
```

把第二条命令生成的 tgz 更名为 `plugin.tgz`。用 `tar -tf plugin.tgz` 核对至少有 `package/package.json`、清单指定的 main 和补丁。若运行入口还会延迟加载 `lib/parser.mjs`，清单也要包含它。运行测试时实际走一次解析分支，检查包里是否缺少依赖文件。

如果本任务的 `.human-plugin-reference.md` 写明支持 `human:plugin`，在 `test/plugin.test.mjs` 里直接导入最终归档的入口。验证命令会解包并处理相对导入，测试不需要自己解析 tar。下面的示例适用于上文的日志统计需求。

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from 'human:plugin'

test('从安装包读取并执行已注册能力', async () => {
  let cleanup, descriptor, disposed = false
  await apply({
    effect(fn) { cleanup = fn() },
    humanPlugins: {
      contractVersion: 1,
      register(owner, plugin) {
        descriptor = plugin.capabilities.find(c => c.id === 'count-log').descriptor
        return { dispose() { disposed = true } }
      }
    }
  })
  try {
    assert.deepEqual(await descriptor.execute({ text: 'WARN slow\nERROR retry' }),
      { INFO: 0, WARN: 1, ERROR: 1 })
  } finally {
    await cleanup()
  }
  assert.equal(disposed, true)
})
```

这个导入仅在宿主验证命令加载指定测试入口时可用。插件代码和其他模块不能使用。旧版任务按生成时的说明，在临时目录解包并加载清单指定的入口。

业务测试应使用固定预期值。例如对上面的日志需求，捕获注册描述符后，用 `assert.deepEqual(await descriptor.execute({text: 'WARN slow\nERROR retry\nTRACE detail'}), {INFO: 0, WARN: 1, ERROR: 1})` 检查输出字段和值。传入空串再测一次。直接调用 `execute` 会跳过宿主输入校验，非法输入用例还应通过宿主工具入口验证，并确认业务函数没有执行。

如果验收要求主人在 Web 上看到数字，应在提案中约定回执怎样展示。在对话里要求 Human 调用工具，然后从 **任务 → 任务看板** 打开这次调用。回执会把通用结果中的 `summary` 显示为「摘要」，自定义的英文字段可能只保存在原始结果里。输出格式可以自行设计时，可同时返回机器可读字段和一句摘要。例如，一个码点计数工具可以对 `A😀` 返回 `{"length":2,"summary":"共 2 个码点"}`。测试核对整个对象，界面验收时核对这句摘要。如果主人已明确规定结果恰好是上例中的 `INFO`、`WARN`、`ERROR` 三个字段，就保持三个字段。需要另外展示摘要时，在审批前约定合适的输出或申请修订。

### 哪些检查通过后才会安装

| 阶段 | 可观察的结果 |
| --- | --- |
| 注册合同 | 验证器解出归档，用补丁里的配置调用 `apply`，核对注册归属。卸载后资源数量回到基线，再挂载、卸载一次。 |
| 业务测试 | 固定验证器运行 `test/plugin.test.mjs`，子进程限时 60 秒。`.human-test.tap` 应显示至少一个通过的测试、零失败；具体业务是否正确取决于断言覆盖了哪些输入。 |
| 回执 | 在原开发会话用 `pwsh` 或 `bash` 以前台方式执行任务消息给出的完整验证命令，工作目录选本任务目录。工具结果会输出一行 `HUMAN_PLUGIN_VERIFIED`。宿主只认最近一次完整验证命令及其匹配的工具结果，并复核规格、验证器、归档、测试文件和 TAP 日志的摘要。若再次验证失败或结果未返回，之前的通过记录不再用于安装。 |
| 安装 | 开发轮次结束后，管理端暂存这份已核对的归档，以固定请求 ID 提交安装。**能力开发** 显示 **已安装** 后，在 **插件** 中核对注册项，再通过真实工具入口运行一组独立的业务样本。 |

## 已安装插件的修复范围

开发候选只在独立验收环境试验已有插件的版本升级。测试会对照旧包和新包的摘要、权限及实际输出，再模拟中断和恢复。当前 Web 和模型都不能自行替换已经安装的插件。新建提案的批准只适用于所列新插件。

## 遇到失败，从哪里继续

| 看到的情况 | 处理方法 |
| --- | --- |
| 开发会话出现 `DEVELOPMENT_PACKAGE_PATCH_INVALID` 或 `DEVELOPMENT_PLUGIN_OWNER_MISMATCH` | 对照已批准的包名核对清单、补丁节点和 `register` 的第一个参数。核对解包后的文件，改完再打包。 |
| `DEVELOPMENT_PACKAGE_ENTRY_MISSING` 或注册时导入失败 | 查看 tgz 中的实际路径和大小写，核对 `main`、补丁及其相对导入。包外导入也会被拒绝。 |
| `DEVELOPMENT_TEST_CASE_FAILED` | 在原开发会话查看 `.human-test.tap` 里的首个 `not ok`。对照已批准的需求，检查实现和测试的预期值。不能按实际输出直接改预期。 |
| `DEVELOPMENT_TEST_EVIDENCE_INVALID` | 检查是否没有测试、全部跳过或缺少完整的 TAP 统计。旧验证器也用这个代码表示断言失败。 |
| `DEVELOPMENT_TEST_FAILED` 或 `DEVELOPMENT_VERIFICATION_FAILED` | 命令已执行，未成功结束。在原会话里查进程、注册和测试输出。 |
| `DEVELOPMENT_HOST_TEST_RECEIPT_REQUIRED` | 没有可核对的最近一次成功回执。先确认原会话是否结束、命令及目录是否匹配。当前台验证通过后，在原申请上再次核验。 |
| 工具看似执行成功，界面仍显示 **需要核验** | 检查是否在原开发会话运行了**原样命令**。追加管道、重定向、后台执行、修改命令或把回执粘到聊天里都不能形成受信回执。确认输出未被截断后，点 **核对当前结果**。 |
| `DEVELOPMENT_SAMPLE_MISMATCH` | 实际返回和批准样例不同。检查全部字段、类型和数组顺序，并查看恢复状态。 |
| `DEVELOPMENT_SAMPLE_UNSAFE` | 工具声明不满足只读条件，未运行样例。不要用降低权限检查来通过验证。 |
| `DEVELOPMENT_SAMPLE_NOT_REGISTERED` | 核对包名、工具局部名和注册清理逻辑。 |
| `DEVELOPMENT_ARTIFACT_CHANGED` | 测试后包、测试或输出发生变化。保留宿主提供的验证器和规格，从最终源码重新打包，再运行同一验证命令。 |
| 开发会话因供应商限流、超时、取消或中断而结束 | 核对卡片中的开发会话 ID，先处理宿主模型或该会话的问题。已有开发会话且尚未提交安装时，可以在原会话补正，再点 **核对当前结果**。 |
| `DEVELOPMENT_EXISTING_PACKAGE_REQUIRES_REVIEW` 或 **结果待确认** | 前者表示同名插件已经安装，应回到插件管理核对已有版本；后者先查原开发会话和宿主安装作业记录。系统保留原请求，不会自动另开会话或覆盖安装。 |

维护者可在已构建的源码根目录运行 `node --import ./scripts/test-dependencies.mjs scripts/verify-plugin-development.mjs` 复测注册、归档、回执、恢复和安装交接。审批修订与原始需求绑定由 `scripts/verify-development-requirements.mjs` 覆盖。两套测试使用隔离夹具；真实模型验收的版本、样本和结论见[测试记录](TESTING_STATUS.md)。
