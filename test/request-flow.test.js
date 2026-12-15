const test = require('node:test');
const assert = require('node:assert/strict');
const { RequestFlow, FIELD_ORDER, formatRequestSummary, normalizePhone } = require('../src/request-flow');

function fillThroughReview(flow, chatId = 101) {
  flow.start(chatId, { id: 12345, username: 'fixpoint_user' });
  assert.equal(flow.handleText(chatId, 'Анна').field, 'phone');
  assert.equal(flow.handleText(chatId, 'не номер').status, 'invalid');
  assert.equal(flow.handleText(chatId, '8 (999) 123-45-67').field, 'equipment');
  assert.equal(flow.handleText(chatId, 'стиралка').field, 'model');
  assert.equal(flow.skipModel(chatId).field, 'issue');
  assert.equal(flow.handleText(chatId, 'Не сливает воду').field, 'address');
  assert.equal(flow.handleText(chatId, 'Москва, улица Тестовая, дом 1').field, 'visitTime');
  return flow.handleText(chatId, 'Завтра после 18:00');
}

test('collects request fields in sequence and permits skipping model', () => {
  const flow = new RequestFlow({ now: () => new Date('2026-01-01T10:00:00.000Z') });
  const result = fillThroughReview(flow);

  assert.equal(result.status, 'review');
  assert.deepEqual(FIELD_ORDER, ['name', 'phone', 'equipment', 'model', 'issue', 'address', 'visitTime']);
  assert.equal(result.session.telegram.id, 12345);
  assert.equal(result.session.telegram.username, 'fixpoint_user');
  assert.equal(result.session.data.model, null);
  assert.equal(result.session.data.phone, '+79991234567');
  assert.match(formatRequestSummary(result.session), /не является подтверждённой записью/);
});

test('normalizes Russian phone formats and rejects malformed numbers', () => {
  assert.equal(normalizePhone('8 (999) 123-45-67'), '+79991234567');
  assert.equal(normalizePhone('9991234567'), '+79991234567');
  assert.equal(normalizePhone('abc'), null);
  assert.equal(normalizePhone('12345'), null);
});

test('cancel asks for confirmation and can be kept or confirmed', () => {
  const flow = new RequestFlow();
  flow.start(5);
  assert.equal(flow.requestCancel(5).status, 'confirm_cancel');
  assert.equal(flow.has(5), true);
  assert.equal(flow.resolveCancel(5, false).status, 'continued');
  assert.equal(flow.has(5), true);
  assert.equal(flow.requestCancel(5).status, 'confirm_cancel');
  assert.equal(flow.resolveCancel(5, true).status, 'cancelled');
  assert.equal(flow.has(5), false);
});

test('can edit a collected value and return to summary', () => {
  const flow = new RequestFlow();
  assert.equal(fillThroughReview(flow).status, 'review');
  assert.equal(flow.editField(101, 'phone').status, 'editing');
  assert.equal(flow.handleText(101, '+7 900 111-22-33').status, 'review');
  assert.equal(flow.get(101).data.phone, '+79001112233');
});

test('submission is single-flight, accepts only a success with request ID, and keeps summary on failure', async () => {
  let resolveSubmit;
  let submissions = 0;
  const flow = new RequestFlow({
    now: () => new Date('2026-01-01T00:00:00.000Z'),
    submitRequest: async () => {
      submissions += 1;
      return new Promise((resolve) => { resolveSubmit = resolve; });
    },
  });
  assert.equal(fillThroughReview(flow).status, 'review');
  const pending = flow.confirm(101);
  const doubleTap = await flow.confirm(101);
  assert.equal(doubleTap.status, 'invalid_action');
  assert.equal(submissions, 1);
  resolveSubmit({ success: true, requestId: 'FP-123' });
  assert.deepEqual(await pending, { status: 'created', requestId: 'FP-123', createdAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(flow.has(101), false);

  const noId = new RequestFlow({ submitRequest: async () => ({ success: true }) });
  fillThroughReview(noId, 102);
  assert.equal((await noId.confirm(102)).status, 'error');
  assert.equal(noId.get(102).stage, 'review');
});

test('returns a retryable error without discarding data when submission throws', async () => {
  const flow = new RequestFlow({ submitRequest: async () => { throw new Error('network failure'); } });
  fillThroughReview(flow, 202);
  assert.equal((await flow.confirm(202)).status, 'error');
  assert.equal(flow.get(202).stage, 'review');
});
