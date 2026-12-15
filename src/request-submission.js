const { sendAdminNotification } = require('./telegram-admin-notifier');

function createRequestSubmitter({ appsScriptClient, telegram, adminChatId, logger = console, notificationTimeoutMs } = {}) {
  if (!appsScriptClient || typeof appsScriptClient.createRequest !== 'function') {
    throw new TypeError('appsScriptClient.createRequest is required');
  }

  return async (request) => {
    // This resolves only after Apps Script confirms success and returns order_id.
    const saved = await appsScriptClient.createRequest(request);
    const notification = await sendAdminNotification({
      telegram,
      chatId: adminChatId,
      requestId: saved.requestId,
      createdAt: saved.createdAt || request.submittedAt || 'время не указано',
      request,
      timeoutMs: notificationTimeoutMs,
    });

    if (!notification.sent && logger && typeof logger.error === 'function') {
      logger.error(`Telegram notification failed for saved request ${saved.requestId} (${notification.reason}).`);
    }

    // Notification failure never turns a saved request into a failed submission.
    return {
      success: true,
      requestId: saved.requestId,
      createdAt: saved.createdAt || request.submittedAt,
      notificationSent: notification.sent,
    };
  };
}

module.exports = { createRequestSubmitter };
