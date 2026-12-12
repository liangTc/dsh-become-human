# 清单统计工具

这是一个可手动调用的 Human v1 插件。它只处理输入框里的文本。每一行以 `- [ ]`、`- [x]` 或 `- [X]` 加条目正文开头时，计为一项。

在此目录用 Node.js 24 和 npm 运行：

```sh
npm test
npm pack --ignore-scripts --dry-run
npm pack --ignore-scripts
```

在 **Human → 插件 → 安装与管理** 选择生成的 `dsh-human-checklist-example-0.1.0.tgz`，确认信任并安装。在任务中的工具执行界面选择「统计清单」，粘贴以下两行，点「提交只读任务」：

```text
- [ ] 核对报告
- [x] 整理附件
```

运行中的 Human 会处理队列。在「任务与回执」打开「查看结果与回执」，执行结果应显示「待办 1 项，完成 1 项，共 2 项。」这段文字来自 `result.summary`。原始结果还保留 `open`、`done` 和 `total` 三个数值，测试直接断言这些字段。暂停期间提交的任务会排队，24 小时内恢复后处理。
