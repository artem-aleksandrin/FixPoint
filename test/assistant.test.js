const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createAssistant, AssistantError, mapApiError } = require('../src/assistant');

function fakeClient(reply = 'Ответ Алекса') {
  const calls = [];
  return {
    calls,
    chat: {
      completions: {
        create: async (request) => {
          calls.push(request);
          return { choices: [{ message: { content: reply } }] };
        },
      },
    },
  };
}

test('loads prompt and knowledge files and calls Chat Completions without temperature', async () => {
  const client = fakeClient();
  const assistant = await createAssistant({
    client,
    model: 'openai/gpt-5-mini',
    rootDir: path.resolve(__dirname, '..'),
  });

  const result = await assistant.ask(100, 'Сколько стоит ремонт холодильника?');

  assert.equal(result.text, 'Ответ Алекса');
  assert.equal(client.calls[0].model, 'openai/gpt-5-mini');
  assert.equal(client.calls[0].messages[0].role, 'system');
  assert.match(client.calls[0].messages[0].content, /Системный промпт Алекса/);
  assert.match(client.calls[0].messages[0].content, /от 3 500 ₽/);
  assert.match(client.calls[0].messages[0].content, /Создание\/сохранение заявки.*не подключены/);
  assert.equal('temperature' in client.calls[0], false);
});

test('keeps chat histories isolated and resets only the requested chat', async () => {
  const client = fakeClient();
  const assistant = await createAssistant({ client, rootDir: path.resolve(__dirname, '..') });

  await assistant.ask(1, 'вопрос из чата один');
  await assistant.ask(2, 'вопрос из чата два');
  await assistant.ask(1, 'продолжение');

  const secondRequestForChatOne = client.calls[2].messages;
  assert.ok(secondRequestForChatOne.some((message) => message.content === 'вопрос из чата один'));
  assert.ok(!secondRequestForChatOne.some((message) => message.content === 'вопрос из чата два'));

  assistant.resetHistory(1);
  assert.deepEqual(assistant.getHistory(1), []);
  assert.equal(assistant.getHistory(2).length, 2);
});

test('bounds stored history by message count and character size', async () => {
  const client = fakeClient('x'.repeat(3_000));
  const assistant = await createAssistant({ client, rootDir: path.resolve(__dirname, '..') });

  for (let index = 0; index < 10; index += 1) {
    await assistant.ask('bounded-chat', `q${index}`);
  }

  const history = assistant.getHistory('bounded-chat');
  assert.equal(history.length, 12);
  assert.ok(history.every((message) => message.content.length <= 2_500));
});

test('returns busy instead of overlapping requests for one chat', async () => {
  let resolveCall;
  const client = {
    chat: {
      completions: {
        create: () => new Promise((resolve) => { resolveCall = resolve; }),
      },
    },
  };
  const assistant = await createAssistant({ client, rootDir: path.resolve(__dirname, '..') });

  const first = assistant.ask('same-chat', 'first');
  await new Promise((resolve) => setImmediate(resolve));
  const second = await assistant.ask('same-chat', 'second');
  assert.deepEqual(second, { status: 'busy' });

  resolveCall({ choices: [{ message: { content: 'first answer' } }] });
  assert.equal((await first).text, 'first answer');
});

test('does not write an in-flight answer back after history reset', async () => {
  let resolveCall;
  const client = {
    chat: {
      completions: {
        create: () => new Promise((resolve) => { resolveCall = resolve; }),
      },
    },
  };
  const assistant = await createAssistant({ client, rootDir: path.resolve(__dirname, '..') });
  const pending = assistant.ask('chat', 'question');
  await new Promise((resolve) => setImmediate(resolve));
  assistant.resetHistory('chat');
  resolveCall({ choices: [{ message: { content: 'answer' } }] });
  await pending;

  assert.deepEqual(assistant.getHistory('chat'), []);
});

test('maps authentication, rate limit, network, timeout, and API errors safely', () => {
  assert.equal(mapApiError({ status: 401 }).code, 'AUTH');
  assert.equal(mapApiError({ status: 429 }).code, 'RATE_LIMIT');
  assert.equal(mapApiError({ status: 503 }).code, 'API_UNAVAILABLE');
  assert.equal(mapApiError({ name: 'APIConnectionError' }).code, 'NETWORK');
  assert.equal(mapApiError({ name: 'APIConnectionTimeoutError' }).code, 'TIMEOUT');
  assert.ok(mapApiError({ status: 401 }) instanceof AssistantError);
});
