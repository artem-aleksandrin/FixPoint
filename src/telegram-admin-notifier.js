const NOTIFICATION_TIMEOUT_MS = 10_000;

function buildAdminNotification(requestId, createdAt, request) {
  const data = request || {};
  return [
    'Новая заявка FixPoint',
    `ID заявки: ${requestId}`,
    `Дата и время создания: ${createdAt}`,
    `Имя клиента: ${data.name}`,
    `Телефон: ${data.phone}`,
    `Telegram ID: ${data.telegramId ?? 'не указан'}`,
    `Тип техники: ${data.equipment}`,
    `Бренд и модель: ${data.model || 'не указаны'}`,
    `Неисправность: ${data.issue}`,
    `Адрес: ${data.address}`,
    `Желаемое время визита: ${data.visitTime}`,
    `Комментарий: ${data.comment || ''}`,
  ].join('\n');
}

async function sendAdminNotification({ telegram, chatId, requestId, createdAt, request, timeoutMs = NOTIFICATION_TIMEOUT_MS }) {
  if (!telegram || !chatId) return { sent: false, reason: 'not_configured' };
  let timer;
  try {
    await Promise.race([
      telegram.sendMessage(chatId, buildAdminNotification(requestId, createdAt, request)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('notification timeout')), timeoutMs);
      }),
    ]);
    return { sent: true };
  } catch (error) {
    // The request is already persisted; notification failure must not undo it or cause a resubmission.
    return { sent: false, reason: error && error.message === 'notification timeout' ? 'timeout' : 'telegram_error' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { buildAdminNotification, sendAdminNotification, NOTIFICATION_TIMEOUT_MS };
