const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequestSubmitter } = require('../src/request-submission');
const { RequestFlow } = require('../src/request-flow');

function completeRequest(flow, chatId) {
  flow.start(chatId, { id: 4242, username: 'sample_user' });
  flow.handleText(chatId, 'Елена');
  flow.handleText(chatId, '+7 900 111-22-33');
  flow.handleText(chatId, 'посудомойка');
  flow.skipModel(chatId);
  flow.handleText(chatId, 'Не сливает воду');
  flow.handleText(chatId, 'Москва, улица Тестовая, 5');
  return flow.handleText(chatId, 'Завтра утром');
}

test('successful sheet write triggers group notification and returns the real order ID', async () => {
  let savedCalls = 0;
  let notificationCalls = 0;
  const logs = [];
  const submitRequest = createRequestSubmitter({
    appsScriptClient: {
      createRequest: async () => {
        savedCalls += 1;
        return { success: true, requestId: 'FP-ABC12345' };
      },
    },
    telegram: { sendMessage: async (_chatId, message) => {
      notificationCalls += 1;
      assert.match(message, /FP-ABC12345/);
    } },
    adminChatId: '-100987',
    logger: { error: (message) => logs.push(message) },
  });
  const flow = new RequestFlow({ submitRequest, now: () => new Date('2026-01-02T12:00:00.000Z') });
  assert.equal(completeRequest(flow, 1).status, 'review');

  const result = await flow.confirm(1);
  assert.equal(result.status, 'created');
  assert.equal(result.requestId, 'FP-ABC12345');
  assert.equal(savedCalls, 1);
  assert.equal(notificationCalls, 1);
  assert.deepEqual(logs, []);
  assert.equal(flow.has(1), false);
});

test('notification failure keeps the sheet request successful and never resubmits it', async () => {
  let savedCalls = 0;
  let notificationCalls = 0;
  const logs = [];
  const submitRequest = createRequestSubmitter({
    appsScriptClient: {
      createRequest: async () => {
        savedCalls += 1;
        return { success: true, requestId: 'FP-NOTIFY01' };
      },
    },
    telegram: { sendMessage: async () => {
      notificationCalls += 1;
      throw new Error('must not leak this detail');
    } },
    adminChatId: '-100987',
    logger: { error: (message) => logs.push(message) },
  });
  const flow = new RequestFlow({ submitRequest });
  completeRequest(flow, 2);

  const result = await flow.confirm(2);
  assert.equal(result.status, 'created');
  assert.equal(result.requestId, 'FP-NOTIFY01');
  assert.equal(savedCalls, 1);
  assert.equal(notificationCalls, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /FP-NOTIFY01/);
  assert.ok(!logs[0].includes('must not leak this detail'));
  assert.equal((await flow.confirm(2)).status, 'invalid_action');
  assert.equal(savedCalls, 1);
});

test('Apps Script failure does not send a group notification and preserves request data for retry', async () => {
  let notificationCalls = 0;
  let savedCalls = 0;
  const submitRequest = createRequestSubmitter({
    appsScriptClient: {
      createRequest: async () => {
        savedCalls += 1;
        throw new Error('API error');
      },
    },
    telegram: { sendMessage: async () => { notificationCalls += 1; } },
    adminChatId: '-100987',
  });
  const flow = new RequestFlow({ submitRequest });
  completeRequest(flow, 3);

  assert.equal((await flow.confirm(3)).status, 'error');
  assert.equal(flow.get(3).stage, 'review');
  assert.equal(flow.get(3).data.name, 'Елена');
  assert.equal(savedCalls, 1);
  assert.equal(notificationCalls, 0);
});
