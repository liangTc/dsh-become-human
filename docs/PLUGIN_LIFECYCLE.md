# Human 插件注册与生命周期参考

适用于 Become Human 0.7.4 的 `humanPlugins` v1。扩展包由 Human 的独立后台加载，一个包可以同时提供工具、行为、事件、公开来源、页面、定时计划和生命周期回调。第一次编写扩展，可以先打包并安装[节拍观察示例](examples/human-pulse-example/README.md)，再按需要查本页的接口。

## 注册与注销

Cordis 入口声明 `inject = ['humanPlugins']`。在 `apply(ctx)` 内调用 `ctx.effect`，让 Cordis 在停用、卸载或重载时调用清理函数。`register(owner, descriptor)` 中的 `owner` 填入本扩展的完整 npm 包名，包含作用域；安装器用它核对实际加载的插件。外层 `version` 为合同版本 `1`，`title` 是 1–64 个字符的非空显示名称，`description` 可选。

以下是包名为 `human-activity-count` 的完整后台入口。它在 `result` 阶段累计本人物的任务结果条数，适合查看钩子安装、卸载和状态恢复过程。包的 `main` 指向该入口，并与节拍示例一样声明 `dsh.bundle.patch` 和 `dsh.human.plugin.version: 1`。

```js
export const name = 'human-activity-count';
export const inject = ['humanPlugins'];

export function apply(ctx) {
  if (ctx.humanPlugins.contractVersion !== 1) {
    throw new Error('HUMAN_PLUGIN_VERSION_UNSUPPORTED');
  }

  ctx.effect(() => {
    const plugin = ctx.humanPlugins.register(name, {
      version: 1,
      title: '任务结果计数',
      hooks: {
        result(event, {state, now}) {
          return {
            state: {
              ...state,
              count: (state.count ?? 0) + 1,
              lastResultId: event.id,
              updatedAt: now,
            },
          };
        },
      },
    });
    return () => plugin.dispose();
  });
}
```

`register` 返回 `{publish, dispose}`。一次注册中任一资源无效，宿主会撤销这一批已经注册的项目。成功后可用 `plugin.publish(localSourceId, event)` 向本插件的事件来源写入信号。停用后旧句柄再发布会抛出 `PLUGIN_DISPOSED`。插件自己创建的监听器、连接或其他资源也需要在 effect 的清理函数中释放。

### ID 到底填哪一个

| 使用位置 | 如何填写 |
| --- | --- |
| `events`、`behaviors`、`capabilities`、`sources`、`pages`、`schedules` 的 `id` | 填本地 ID，例如 `build.ready`。首字符为小写字母，其余可用小写字母、数字、点和连字符，总长 1–48。每种列表最多 32 项，下游服务另有容量限制。 |
| 工具目录的工具 ID、机会的 `behaviorId`、识别事件的 `event.data.source` | 通过 `ctx.humanPlugins.resourceId(owner, localId)` 取得运行时 ID。同名的不同包拥有不同 ID。`sources` 本身也会建立事件来源，应与同包 `events` 使用不同 ID。 |
| `plugin.publish`、回调输出的 `events[].source`、定时计划的 `source` | 填本包 `events[].id` 的本地 ID，例如 `build.ready`。 |
| 行为机会中的 `eventIds` | 填本次 `snapshot.events` 中实际事件的 `event.id`。这标识一次发生的事情，同一来源能产生多次事件。 |
| 页面 RPC | 页面本地 ID 与 `package.json` 中 `dsh.human.pages[].id` 对齐；宿主页面键为 `包名:页面ID`。 |

## 选择注册项

| 想提供的能力 | 注册项与入口 |
| --- | --- |
| 让 Human 按明确参数调用工具并取得结果 | `capabilities: [{id, descriptor}]`。必填 `description`、`inputSchema`、`effect`（`read` 或 `write`）及 `execute(input, signal, context)`。支持可选的 `outputSchema` 对返回值做校验。 |
| 让 Human 自己选择何时尝试一件事 | `behaviors: [{id, descriptor}]`。定义正整数 `version`、`title`、`description`、`inputSchema` 和 `execute(agent, input, context)`。通过同步的 `opportunities(agent, snapshot)` 返回候选。 |
| 将构建完成、外部数据变化等事实交给 Human 考虑 | `events: [{id, descriptor: {version, title, inputSchema}}]`。定义正整数版本，用下节的信封格式发布；来源若来自网络，仍需插件自己取得相应数据。 |
| 观察具体的公开网页或订阅源 | `sources: [{id, descriptor: {url, title, intervalMs, format, emitInitial}}]`。必填 `url`、`title`，默认每十分钟检查、`format: 'auto'`、`emitInitial: false`。另可选 `feed` 或 `document`，间隔范围 60,000–86,400,000 毫秒。 |
| 显示说明页或在界面中操作插件自己的数据 | 静态 v1 页只需包清单声明。React v2 页在清单列出客户端、节点和方法，并注册 `pages: [{id, handlers}]`；每个具名方法是 `{mode: 'read' 或 'write', handle(payload, call)}`。 |
| 到期时产生信号 | `schedules: [{id, title, source, payload, rule, missedPolicy}]`。固定 payload 按引用事件的 schema 在注册时检查；默认 `payload` 为 `{}`，默认 `missedPolicy` 为 `latest`。 |
| 在用户输入、任务结果等环节记录本插件的进展 | `hooks: {阶段名: 同步函数}`。每个回调可返回新的插件状态或同包事件，详见后文。 |

### 工具、行为和授权

主人在对话中提出请求，Human 在当前授权范围内选择工具和构造输入。在 **任务 → 任务看板** 可以打开本次调用并核对回执。工具的可用条件可用 `enabledWhen` 或 `available(agent, settings)` 表达。自主任务能使用声明 `autonomous: true` 的工具，或主人在自主工具清单中明确授权的工具。普通工具默认 `autonomous: false`。

写工具应标记 `effect: 'write'`，其请求进入 `awaiting-approval`。用户从 **任务看板 → 需处理** 打开预览，逐笔决定是否批准。宿主绑定输入、目标范围、预览和策略版本，批准后核对这些内容再执行。从预览到实际执行间若配置变化，需要重新核对。调用工具应走宿主工具作业，工具内的长操作应响应传入的取消信号。

行为的 `opportunities` 每次返回最多 8 个候选，每项包含 `question` 和可选的固定 `input`、`eventIds`。根据某一事件行动时，可通过 `eventsForInput(input)` 返回它引用的事件 ID。只有选中且输入仍有效的行为才会执行。在 `execute` 内使用 `context.request(messages)` 发起受管模型调用，异步工作后调用 `context.valid()` 再提交产物。结果必须有非空 `summary` 和 `status`，状态取 `completed`、`waiting`、`failed`、`unknown`。需要恢复的任务可用 `readyToResume` 重新检查条件。若新实现改变了同一行为的执行含义，应提高 `descriptor.version`，让旧检查点通过定义指纹识别变化。[行为执行与恢复](BEHAVIOR_API.md)

插件是受信任的本机代码。授权和审批约束宿主提供的操作路径，安装前应核对扩展实际访问的文件和服务。工具或行为成功只说明操作完成；主人对结果的反馈需要另外记录。

### 事件与公开来源

`events[].descriptor.inputSchema` 校验的是信封中的 `payload`。例如，已注册本地来源 `build.ready`，要求一个字符串字段 `build`，外部适配器可这样发布一次已知事件：

```js
const occurredAt = Date.now();
const event = {
  key: 'build-42-finished',
  occurredAt,
  expiresAt: occurredAt + 60 * 60 * 1000,
  payload: {build: '42'},
};
const receipt = plugin.publish('build.ready', event);
```

信封只接受以上四个字段，时间是 Unix 毫秒整数，有效期最长 7 天，payload 编码后最多 8 KiB。保留期内同一人物、来源、key 的相同事件返回原 ID 和 `duplicate: true`。生产者重试同一通知时要复用原时间、过期时间和 payload；复用 key 却修改这些内容会触发 `PLUGIN_EVENT_KEY_CONFLICT`。每个来源至多容纳 64 个待处理事件，单人物总保留量最多 2,048 条。行为通过快照筛选仍有效的事件，发布成功之后还要经过 Human 的正常选题。[事件发布与消费示例](examples/human-signal-plugin/README.md)

公开来源由宿主读取明确配置的公开 HTTP(S) 地址。默认首次检查只建基线，内容改变后发布变化事件；`emitInitial: true` 也会发布首次内容。只要来源已加载，采集可在自主活动暂停期间继续，生成的事件留待后续处理。页面文本和订阅内容应作为待核验的外部材料。[公开来源配置与示例](examples/human-public-source-plugin/README.md)

### 页面与写入

React v2 页面在包清单中列出每个方法的名称、读写模式；后台 `handlers` 使用相同的名称和模式。安装器检查启用节点对应的实际注册。写方法用 `human.call(method, payload, reviewText)` 发起，确认绑定实际方法和完整 payload。处理器从 `call` 取得当前 `sessionId`、`requestId`、`signal`；写入前处理取消，遇到结果未知时先核对已保存的数据。表单的未保存状态可通过 `human.setDirty(boolean)` 登记，插件子页面可用 `human.navigate(action)` 切换。[页面合同及 React 示例](EXTENSION_PAGES.md)

## 生命周期回调

回调签名为 `(event, {state, now})`。输入随阶段变化，按所需字段取值；首次注册时从当前人物最新的审计序号开始，同一人物重载后从持久游标继续。以下为当前映射中的代表事件。

| 阶段 | 触发时机与示例 |
| --- | --- |
| `input` | 用户输入已提交，`conversation-input-published` |
| `selection` | 收集本次自主机会，收到 `{id, phase: 'selection', now}` |
| `result` | 任务结果已记录，`activity-result` |
| `feedback` | 笔记批注、反馈或追问已记录，例如 `note-revised` |
| `memory` | 记忆已保存、修订、归档或恢复，例如 `memory-revised` |
| `growth` | 人格偏移应用或撤回等，例如 `persona-development-applied` |
| `delivery` | 回复已写入主会话，`response-published`；手机送达另看渠道回执 |

没有要保存的内容时直接返回。需要保存时，返回可序列化的 `{state?, events?}`，总大小不超过 16 KiB，每次至多 8 个事件。`state` 按人物和包名隔离，返回的值会替换旧状态；修改单个字段时保留其余内容。每项事件提案形如 `{source: 'build.ready', event}`，其中 `event` 使用上文的信封格式。回调内只做同步本地计算；联网、模型请求和外部写入应放到相应的行为或工具里。

某个回调抛错、返回 Promise 或提交无效输出时，本次状态和事件一起回滚，该阶段标记为 `held`。其余阶段及插件仍可参与。修正代码后停用并重新启用，宿主恢复处理后续事件。显式删除人物再创建新人物时，已安装插件会获得新人物自己的时钟和审计游标，旧人物的挂起标记会清除。

## 托管定时及恢复

| `rule.kind` | 定义时间的字段 |
| --- | --- |
| `after`、`every` | `seconds`，分别表示延迟一次、固定间隔 |
| `at` | `at`，含时区的绝对日期时间 |
| `daily` | `time` 应写到秒，例如 `'09:00:00'`，另填 `timeZone: 'Asia/Shanghai'` |
| `weekly` | 与 `daily` 相同的时间和时区，另填 `weekdays`。如 `[1, 5]` 表示周一和周五；周日为 7 |
| `cron` | 五字段 `expression`、`timeZone`，如 `expression: '0 9 * * 1-5'` |

例如 `{kind: 'every', seconds: 3600}` 每小时到期一次。宿主在人物运行、自主活动开启且处于活动时段时提交定时事件。全局暂停、自主保护暂停和安静时段结束后才继续检查，事件的有效期仍从原定时刻起算七天。

- `missedPolicy: 'latest'` 将错过的周期合为最近的一次；`'all'` 从保存的位置补交仍有效的事件，每个计划每次检查至多补一个。
- 队列满时保存进度，一分钟后再试。永久错误将计划标记为 `held`。事件写入与定时进度在同一事务提交。
- 停用时停止发布。重新启用或重启后，同一人物、包名、本地计划 ID 和相同定义沿用已有进度，一次性计划不会重复触发。改变定义会重新计算时间。换成新人物时，已过期的绝对日期计划直接记为完成。

## 排错与验证

先从 **Human → 插件** 选择扩展，查看 **参与的环节与定时活动**，区分注册失败、计划仍在等待和单个钩子挂起。需要复盘时导出同一时段的日志，按包名、资源 ID 或任务 ID 对齐注册、事件与执行记录。

| 报错或症状 | 先核对什么 |
| --- | --- |
| `PLUGIN_REGISTRATION_INVALID` | 包名与标题是否合法、外层版本是否为数字 1、是否显式填写每一项的本地 ID、同一包是否调用了两次注册。 |
| `EXTENSION_BEHAVIOR_REGISTRATION_FAILED` | 核对包的 `dsh.human.plugin.version`、启用节点和实际 `register(owner, …)` 是否对应；有 v2 页时再核对后台方法名称及模式。 |
| `INVALID_CAPABILITY_SCHEMA` | 工具、行为和事件共用有限的 JSON Schema 子集。对象应列出 `properties` 和实际必填的 `required`。支持字符串、数值、整数、布尔、数组及对象；`pattern`、`$ref`、`oneOf` 等不在支持范围。 |
| `INVALID_TOOL_INPUT` | 先看日志中的工具参数校验记录。在开发环境用 `validateCapabilityInput(schema, input)` 复现，读取异常的 `validationDiagnostic.field`、`reason`、`expectedType`。若安装时发生，先检查定时计划的固定 payload。 |
| `PLUGIN_SCHEDULE_INVALID`、`INVALID_SCHEDULE_RULE` | 检查计划 ID 是否重复、`source` 是否属于本包 `events`、漏周期策略和时间字段是否符合所选规则。 |
| `plugin-hook-held` | 查日志中的 `owner`、`phase`、`code`；`PLUGIN_HOOK_MUST_BE_SYNCHRONOUS` 表示回调返回了 Promise。 |
| 收到了事件，但没看到动作 | 检查有效期、来源是否仍启用、机会中引用的是不是本次事件 ID、自主活动是否可运行。即便机会有效，也允许模型选择其他任务或等待。 |

仓库已安装 Web 包声明的依赖后，可在仓库根目录用 Node.js 24+ 运行下面的隔离检查。第一项覆盖注册回滚、注销、定时恢复、换人物和回调失败；第二项检查事件载荷、去重、领取与有效期。

```sh
node --import ./scripts/test-dependencies.mjs scripts/verify-plugin-lifecycle.mjs
node --import ./scripts/test-dependencies.mjs scripts/verify-plugin-events.mjs
```

业务插件还应验证自己的输入和结果。工具可测一份正常输入、缺少必填项、类型错误和停用后工具消失。行为可核对任务选中的事件 ID 与结果回执是否一致。[工具示例](examples/human-checklist-tool/index.mjs) · [行为示例](examples/human-pulse-example/index.mjs) · [页面验证](EXTENSION_PAGES.md)

**旧学习包兼容。** `dsh-human-learning@0.2.1` 使用旧持久化任务适配字段 `learning` 和专用服务，启用时接入学习、笔记工具和页面。停用后保留原有学习记录，工具与页面随插件注销。新业务可用上面的通用行为与工具合同。[可选学习包的注册与使用](BEHAVIOR_API.md)
