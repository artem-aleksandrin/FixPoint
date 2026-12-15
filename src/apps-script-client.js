const REQUEST_TIMEOUT_MS = 15_000;

class AppsScriptError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'AppsScriptError';
    this.code = code;
    this.status = status;
  }
}

function buildAppsScriptPayload(request, secret) {
  const data = request || {};
  const username = String(data.telegramUsername || '').trim().replace(/^@/, '');
  const comment = String(data.comment || '').trim() || (username ? `Telegram username: @${username}` : '');

  return {
    secret,
    telegram_id: data.telegramId === null || data.telegramId === undefined ? '' : String(data.telegramId),
    client_name: String(data.name || '').trim(),
    phone: String(data.phone || '').trim(),
    device_type: String(data.equipment || '').trim(),
    brand_model: String(data.model || '').trim(),
    problem: String(data.issue || '').trim(),
    address: String(data.address || '').trim(),
    preferred_time: String(data.visitTime || '').trim(),
    comment,
  };
}

class AppsScriptClient {
  constructor({ url, secret, fetchImpl = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    if (!url) throw new AppsScriptError('CONFIG', 'Не задан GOOGLE_APPS_SCRIPT_URL.');
    if (!secret) throw new AppsScriptError('CONFIG', 'Не задан FIXPOINT_API_SECRET.');
    if (typeof fetchImpl !== 'function') throw new AppsScriptError('CONFIG', 'В этой версии Node.js недоступен fetch.');

    try {
      const parsedUrl = new URL(url);
      if (parsedUrl.protocol !== 'https:') throw new Error('HTTPS required');
    } catch (_error) {
      throw new AppsScriptError('CONFIG', 'GOOGLE_APPS_SCRIPT_URL должен быть корректным HTTPS-адресом.');
    }

    this.url = url;
    this.secret = secret;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async createRequest(request) {
    const payload = buildAppsScriptPayload(request, this.secret);
    const missingFields = ['telegram_id', 'client_name', 'phone', 'device_type', 'problem', 'address', 'preferred_time']
      .filter((field) => !payload[field]);
    if (missingFields.length) {
      throw new AppsScriptError('VALIDATION', 'Не заполнены обязательные данные заявки.');
    }
    const controller = new AbortController();
    let didTimeout = false;
    const timer = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, this.timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    let response;
    let responseText;
    try {
      response = await this.fetch(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      responseText = await response.text();
    } catch (error) {
      if (didTimeout || (error && error.name === 'AbortError')) {
        throw new AppsScriptError('TIMEOUT', 'Истекло время ожидания ответа Apps Script.');
      }
      throw new AppsScriptError('NETWORK', 'Не удалось связаться с Apps Script.');
    } finally {
      clearTimeout(timer);
    }

    if (!response || response.ok !== true) {
      const status = response && response.status;
      throw new AppsScriptError('HTTP', `Apps Script вернул HTTP-ошибку${status ? ` (${status})` : ''}.`, status);
    }

    let result;
    try {
      result = JSON.parse(responseText);
    } catch (_error) {
      throw new AppsScriptError('INVALID_JSON', 'Apps Script вернул некорректный JSON.');
    }

    if (!result || result.success !== true) {
      const code = result && result.error === 'Unauthorized' ? 'AUTH' : 'REJECTED';
      throw new AppsScriptError(code, 'Apps Script не подтвердил создание заявки.');
    }

    const orderId = typeof result.order_id === 'string' || typeof result.order_id === 'number'
      ? String(result.order_id).trim()
      : '';
    if (!orderId) {
      throw new AppsScriptError('MISSING_ID', 'В ответе Apps Script отсутствует номер заявки.');
    }

    return { success: true, requestId: orderId };
  }
}

module.exports = {
  AppsScriptClient,
  AppsScriptError,
  buildAppsScriptPayload,
  REQUEST_TIMEOUT_MS,
};
