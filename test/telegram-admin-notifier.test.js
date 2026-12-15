const test = require('node:test');
const assert = require('node:assert/strict');
const { buildAdminNotification, sendAdminNotification } = require('../src/telegram-admin-notifier');

const request = {
  name: 'Анна',
  phone: '+79991234567',
  telegramId: 123,
  equipment: 'Холодильник',
  model: 'Марка X, модель Y',
  issue: 'Не охлаждает',
  address: 'Москва, ул. Тестовая, 1',
  visitTime: 'Завтра после 18:00',
  comment: 'Telegram username: @sample_user',
};

test('admin notification contains request id, creation time, and all required customer fields', () => {
  const text = buildAdminNotification('FP-123', '2026-01-01T10:00:00.000Z', request);
  for (const value of [
    'FP-123', '2026-01-01T10:00:00.000Z', request.name, request.phone,
    '123', request.equipment, request.model, request.issue, request.address, request.visitTime, request.comment,
  ]) assert.ok(text.includes(value));
});

test('sends notification to the configured private group', async () => {
  const sent = [];
  const result = await sendAdminNotification({
    telegram: { sendMessage: async (chatId, text) => { sent.push({ chatId, text }); } },
    chatId: '-100123',
    requestId: 'FP-123',
    createdAt: '2026-01-01T10:00:00.000Z',
    request,
  });
  assert.deepEqual(result, { sent: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, '-100123');
  assert.match(sent[0].text, /FP-123/);
});

test('notification send failure is reported without throwing or changing request state', async () => {
  let calls = 0;
  const result = await sendAdminNotification({
    telegram: { sendMessage: async () => { calls += 1; throw new Error('telegram unavailable'); } },
    chatId: '-100123',
    requestId: 'FP-123',
    createdAt: '2026-01-01T10:00:00.000Z',
    request,
  });
  assert.deepEqual(result, { sent: false, reason: 'telegram_error' });
  assert.equal(calls, 1);
});

test('notification timeout is reported without waiting indefinitely', async () => {
  const result = await sendAdminNotification({
    telegram: { sendMessage: async () => new Promise(() => {}) },
    chatId: '-100123',
    requestId: 'FP-123',
    createdAt: '2026-01-01T10:00:00.000Z',
    request,
    timeoutMs: 5,
  });
  assert.deepEqual(result, { sent: false, reason: 'timeout' });
});
