import assert from 'node:assert/strict';
import test from 'node:test';
import {apply} from '../index.mjs';
import manifest from '../package.json' with {type: 'json'};

// Capture what apply registers so the behavior can be tested without a running Human.
function load() {
  let descriptor, cleanup, disposed = false;
  const resourceId = (owner, id) => owner + ':' + id;
  apply({
    humanPlugins: {
      contractVersion: 1, resourceId,
      register(owner, plugin) {
        assert.equal(owner, manifest.name);
        descriptor = plugin;
        return {dispose() { disposed = true; }};
      },
    },
    effect(register) { cleanup = register(); },
  });
  return {descriptor, cleanup, disposed: () => disposed, source: resourceId(manifest.name, 'tick')};
}

test('one timer targets the declared event and cleanup disposes the registration', () => {
  const plugin = load();
  const [event] = plugin.descriptor.events;
  const [timer] = plugin.descriptor.schedules;
  assert.equal(timer.source, event.id);
  assert.deepEqual(timer.rule, {kind: 'after', seconds: 60});
  assert.deepEqual(timer.payload, {});
  plugin.cleanup();
  assert.equal(plugin.disposed(), true);
});

test('only this plugin’s tick produces a choice and a completion receipt', async () => {
  const plugin = load();
  const behavior = plugin.descriptor.behaviors[0].descriptor;
  const other = {id: 'unrelated', kind: 'plugin', data: {source: 'other:tick'}};
  assert.deepEqual(behavior.opportunities({}, {events: [other]}), []);
  const tick = {id: 'test-event', kind: 'plugin', data: {source: plugin.source}};
  const [choice] = behavior.opportunities({}, {events: [other, tick]});
  assert.deepEqual(choice.eventIds, [tick.id]);
  assert.deepEqual(behavior.eventsForInput(choice.input), choice.eventIds);
  const context = {valid() {}};
  assert.deepEqual(await behavior.execute({}, choice.input, context), {
    status: 'completed', summary: '已记录一次节拍。', eventId: tick.id,
  });
  plugin.cleanup();
});
