import assert from 'node:assert/strict';
import test from 'node:test';
import {apply} from '../index.mjs';

test('登记只读工具、统计清单并在停用时注销', async () => {
  let cleanup, tool, disposed = false;
  apply({
    effect(register) { cleanup = register(); },
    humanPlugins: {
      register(owner, definition) {
        assert.equal(owner, 'dsh-human-checklist-example');
        assert.equal(definition.version, 1);
        const [capability] = definition.capabilities;
        assert.equal(capability.id, 'count');
        tool = capability.descriptor;
        return {dispose() { disposed = true; }};
      },
    },
  });
  assert.equal(tool.effect, 'read');
  assert.equal(tool.autonomous, false);
  assert.deepEqual(await tool.execute({text: '- [ ] 核对报告\n- [x] 整理附件'}), {
    open: 1, done: 1, total: 2, summary: '待办 1 项，完成 1 项，共 2 项。',
  });
  assert.deepEqual(await tool.execute({text: '项目标题\r\n  - [X] 收到了\r\n- [ ] '}), {
    open: 0, done: 1, total: 1, summary: '待办 0 项，完成 1 项，共 1 项。',
  });
  assert.deepEqual(await tool.execute({text: '普通段落'}), {
    open: 0, done: 0, total: 0, summary: '待办 0 项，完成 0 项，共 0 项。',
  });
  cleanup();
  assert.equal(disposed, true);
});
