export const inject = ['humanPlugins'];
const owner = 'dsh-human-checklist-example';

function countChecklist({text}) {
  let done = 0;
  let open = 0;
  for (const line of text.split(/\r?\n/)) {
    const item = /^-\s+\[([ x])\]\s+\S/i.exec(line.trim());
    if (!item) continue;
    if (item[1] === ' ') open++;
    else done++;
  }
  const total = open + done;
  return {open, done, total, summary: `待办 ${open} 项，完成 ${done} 项，共 ${total} 项。`};
}

export function apply(ctx) {
  ctx.effect(() => {
    const plugin = ctx.humanPlugins.register(owner, {
      version: 1,
      title: '清单统计',
      capabilities: [{
        id: 'count',
        descriptor: {
          version: 1,
          title: '统计清单',
          description: '按行统计输入中已完成和待办的清单项。',
          effect: 'read',
          autonomous: false,
          inputSchema: {
            type: 'object',
            properties: {text: {type: 'string', minLength: 1, maxLength: 4000}},
            required: ['text'],
            additionalProperties: false,
          },
          execute: countChecklist,
        },
      }],
    });
    return () => plugin.dispose();
  });
}
