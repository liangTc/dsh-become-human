# 用本地模型复测回复

[测试状态](TESTING_STATUS.md) · [升级验收口径](UPGRADE_PLAN.md#4-固定样本和验收指标) · [固定样本](../scripts/upgrade-samples.mjs)

在仓库根目录运行。测试使用独立的 DSH 会话、合成历史和本机推理服务。不会读取日常使用的 Human 资料，也不会批准文件写入。生成和复核都调用模型。测试结果会保留合成场景的可见回复、调用统计和错误分类，请放在已忽略的 `.dsh-verify` 目录。

## 2026-12-15 配对结果

按用户要求提前停止长测。9B 仅纳入完整结束的批次，第一轮 100 条、第二轮前 65 条。对照使用相同题号、轮次、种子、权重和推理设置。新流程取自当时冻结的对话代码，早于后续的流式错误处理改动。首次通过衡量协议与所需步骤，未进行完整语义盲评。

| 指标 | 旧流程 | 改造后 |
| --- | ---: | ---: |
| 总体首次通过 | 90/165（54.5%） | 113/165（68.5%） |
| 普通对话首次通过 | 90/120 | 109/120 |
| 工具场景首次通过 | 0/45 | 4/45 |
| 有效工具步骤 | 0/55 | 8/55 |
| 有可见回复 | 128/165 | 154/165 |
| 可见失败 | 37 | 11 |
| 静默无回复 | 0 | 0 |
| 复核格式错误涉及的轮次 | 42 | 13 |
| 模型请求 | 487 | 428 |

回复可见包含说明操作未执行的答复。工具任务是否完成另看真实回执。首次通过率提高约 13.9 个百分点，仍低于计划中的 95%。工具场景是主要不足。

另有完整的旧流程基线，同系列 4B 首次通过 16/300，9B 首次通过 162/300。两者均无有效工具步骤（0/120）。模型选择影响结果，增大模型未解决旧流程的操作问题。改造后 4B 三轮未完成，不能从该表外推其表现。

## 准备

- 使用安装好项目测试依赖的 Node.js 环境。先运行 `node --import ./scripts/test-dependencies.mjs scripts/verify-local-evaluation.mjs` 核对适配器和评分器。这一步不调用模型。
- 本地服务仅监听回环地址，提供 `/v1/models` 和支持流式响应的 `/v1/chat/completions`。关闭云端回退，确认服务实际支持指定的模型、上下文、采样种子和关闭思考的选项。需要鉴权时用环境变量 `BH_LOCAL_INFERENCE_TOKEN` 传入本地临时凭据。
- 记录实际加载的权重文件、推理后端及版本。脚本核对服务模型名，权重哈希由操作者提供。下例给出本轮的运行参数。服务须提前启动，脚本不下载或启动模型。
- 需要按显卡温度在样本之间等待时可启用 `BH_QA_NVIDIA_COOLDOWN=1`。依赖 `nvidia-smi`，等候时间另计。不会调整功耗或频率。

## 三轮对照

准备两份固定源码。每份根目录包含 `plugins/become-human`，不得在运行期间改动。下例在 PowerShell 中执行，先将两个目录改为实际路径。输出文件不允许覆盖。

```powershell
$oldRoot = 'F:/qa/before'
$newRoot = 'F:/qa/after'
$weights = 'F:/qa/model.gguf'
$digest = (Get-FileHash -LiteralPath $weights -Algorithm SHA256).Hash.ToLowerInvariant()
$out = '.dsh-verify/local-' + [guid]::NewGuid().ToString('N')
New-Item -ItemType Directory -Path $out -ErrorAction Stop | Out-Null
$params = @('--port=21435', '--model=qwen3.5:4b', '--backend=llama.cpp-b13263-vulkan')
$paths = @()
foreach ($version in 'before', 'after') {
  $src = if ($version -eq 'before') { $oldRoot } else { $newRoot }
  foreach ($round in 1..3) {
    $file = "$out/$version-$round.jsonl"
    node --import ./scripts/test-dependencies.mjs scripts/verify-local-dialogue.mjs @params "--digest=$digest" "--source=$src" "--round=$round" "--output=$file"
    if ($LASTEXITCODE -ne 0) { throw "检查 $file 的最后一条记录" }
    $paths += $file
  }
}
node scripts/score-local-dialogue.mjs "--output=$out/initial.json" "--blind=$out/blind.json" --blind-all @paths
```

每个版本是 100 条独立输入各三轮。可用 `--ids=D001,D051,D071` 分段，合并时传入每个完成的文件。缺少结束标记、相同源码和轮次内重复场景、模型设置不一致都会拒绝汇总。`--partial` 只适合检查进度。调试、正式对照与确认集的结果分开保存，不能挑选最好的一次。

## 评分与错例

- `first` 统计所有必要生成、复核及工具步骤一次通过的轮次。正常多步不扣分，重试或缺回执不能计入。用户主动打断且成功合并到新一轮按一次应答统计。
- `published` 表示主会话和可见消息各提交一次正文。请另看 `explicitFailure` 和 `silent`。只出现错误提示不算答复。
- `accepted` 还需满足本场景的内容和动作要求。历史查询必须有命中回执，文件预览必须绑定实际待批准记录且未写入。日常对话中通过硬性检查但还未评阅的样本列入 `pending`。比对人名、编号等自动检查可能漏掉多余的错误信息，需复读全文。
- 盲评文件打乱来源，不含版本、时长和错误码。默认只导出日常回复，用 `--blind-all` 可复核其他场景。逐条核对原意、事实和指定格式，记录复读、自我解释、多余尾句、模板转折、无关反问或过度表演。用户要求的引用或表演不扣分。给出评阅者、方式及其限制。
- 将评分写成以匿名编号为键的 JSON 对象，例如 `{"替换为盲评编号":{"acceptable":true,"style":[]}}`。错误答复标为 `false`，文风问题可独立标注。重新运行 `node scripts/score-local-dialogue.mjs "--ratings=$out/ratings.json" "--output=$out/final.json" @paths`。评分不能把无正文、未执行或不满足硬性要求的样本改成通过。

## 单独检查复核器

```powershell
node scripts/verify-local-review.mjs @params "--digest=$digest" "--source=$newRoot" --set=development --round=1 "--output=$out/review-dev.jsonl"
node scripts/verify-local-review.mjs @params "--digest=$digest" "--source=$newRoot" --set=confirmation --round=1 "--output=$out/review-confirm.jsonl"
```

两组分别含 12 对合成草稿。成对比对合法回答被拦截、错误回答被放行以及回执格式无效的次数。确认集只在方案冻结后使用。它不进入三轮正常对话的分母。
