const test = require('node:test');
const assert = require('node:assert/strict');
const {
  AppsScriptClient,
  AppsScriptError,
  buildAppsScriptPayload,
  REQUEST_TIMEOUT_MS,
} = require('../src/apps-script-client');

const request = {
  telegramId: 123456789,
  telegramUsername: 'ivan_fix',
  name: 'Иван',
  phone: '+7 900 000-00-00',
  equipment: 'Стиральная машина',
  model: 'Samsung WW80',
  issue: 'Не сливает воду',
  address: 'Москва, улица Примерная, 10',
  visitTime: 'Завтра после 12:00',
};

function successFetch(responseBody = { success: true, order_id: 'FP-25F249B9' }, extra = {}) {
  return async (url, options) => {
    if (extra.capture) extra.capture({ url, options });
    return {
      ok: extra.ok !== undefined ? extra.ok : true,
      status: extra.status || 200,
      text: async () => typeof responseBody === 'string' ? responseBody : JSON.stringify(responseBody),
    };
  };
}

test('builds the exact Apps Script JSON contract and places the secret in the body', () => {
  const payload = buildAppsScriptPayload(request, 'unit-test-secret');
  assert.deepEqual(Object.keys(payload), [
    'secret', 'telegram_id', 'client_name', 'phone', 'device_type',
    'brand_model', 'problem', 'address', 'preferred_time', 'comment',
  ]);
  assert.equal(payload.secret, 'unit-test-secret');
  assert.equal(payload.telegram_id, '123456789');
  assert.equal(payload.client_name, 'Иван');
  assert.equal(payload.phone, request.phone);
  assert.equal(payload.device_type, request.equipment);
  assert.equal(payload.brand_model, request.model);
  assert.equal(payload.problem, request.issue);
  assert.equal(payload.address, request.address);
  assert.equal(payload.preferred_time, request.visitTime);
  assert.equal(payload.comment, 'Telegram username: @ivan_fix');
});

test('sends POST JSON and accepts only HTTP success, success true, and nonempty order_id', async () => {
  let captured;
  const client = new AppsScriptClient({
    url: 'https://script.google.test/macros/s/deployment/exec',
    secret: 'unit-test-secret',
    fetchImpl: successFetch(undefined, { capture: (value) => { captured = value; } }),
  });

  const result = await client.createRequest(request);
  assert.deepEqual(result, { success: true, requestId: 'FP-25F249B9' });
  assert.equal(captured.options.method, 'POST');
  assert.equal(captured.options.headers['Content-Type'], 'application/json');
  assert.equal(captured.url, 'https://script.google.test/macros/s/deployment/exec');
  assert.equal(JSON.parse(captured.options.body).secret, 'unit-test-secret');
  assert.equal(captured.options.signal instanceof AbortSignal, true);
});

test('rejects Apps Script success:false, HTTP errors, malformed JSON, and missing order_id', async (t) => {
  const cases = [
    ['success false', { success: false, error: 'Unauthorized' }, { code: 'AUTH' }],
    ['HTTP failure', { success: true, order_id: 'FP-1' }, { code: 'HTTP', ok: false, status: 500 }],
    ['malformed JSON', 'not json', { code: 'INVALID_JSON' }],
    ['missing order id', { success: true }, { code: 'MISSING_ID' }],
  ];
  for (const [name, body, expected] of cases) {
    await t.test(name, async () => {
      const client = new AppsScriptClient({
        url: 'https://script.google.test/exec',
        secret: 'unit-test-secret',
        fetchImpl: successFetch(body, expected),
      });
      await assert.rejects(client.createRequest(request), (error) => {
        assert.ok(error instanceof AppsScriptError);
        assert.equal(error.code, expected.code);
        return true;
      });
    });
  }
});

test('maps network errors and request timeouts without exposing response details', async (t) => {
  await t.test('network error', async () => {
    const client = new AppsScriptClient({
      url: 'https://script.google.test/exec',
      secret: 'unit-test-secret',
      fetchImpl: async () => { throw new Error('private transport detail'); },
    });
    await assert.rejects(client.createRequest(request), (error) => {
      assert.equal(error.code, 'NETWORK');
      assert.ok(!error.message.includes('private transport detail'));
      return true;
    });
  });

  await t.test('timeout', async () => {
    const client = new AppsScriptClient({
      url: 'https://script.google.test/exec',
      secret: 'unit-test-secret',
      timeoutMs: 5,
      fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        }, { once: true });
      }),
    });
    await assert.rejects(client.createRequest(request), (error) => error.code === 'TIMEOUT');
  });
});

test('uses the configured request timeout by default', () => {
  assert.equal(REQUEST_TIMEOUT_MS, 15_000);
});

test('does not send an incomplete request to Apps Script', async () => {
  let calls = 0;
  const client = new AppsScriptClient({
    url: 'https://script.google.test/exec',
    secret: 'unit-test-secret',
    fetchImpl: async () => { calls += 1; },
  });
  await assert.rejects(client.createRequest({ name: 'Нет обязательных полей' }), (error) => error.code === 'VALIDATION');
  assert.equal(calls, 0);
});
