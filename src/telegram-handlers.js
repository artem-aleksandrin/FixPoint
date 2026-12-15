const { formatRequestSummary, FIELDS } = require('./request-flow');

const START_TEXT = 'Здравствуйте! Я Алекс, виртуальный консультант сервисного центра FixPoint. Помогу разобраться с неисправностью бытовой техники и оформить заявку на ремонт';
const HELP_TEXT = 'Я помогу разобраться с неисправностью бытовой техники и оформить заявку на ремонт.\n\n'
  + 'Доступные команды:\n'
  + '/start — начать общение\n'
  + '/help — показать эту справку\n'
  + '/reset — сбросить историю диалога\n'
  + '/request — оформить заявку на ремонт\n'
  + '/cancel — отменить оформление заявки';
const AI_DISABLED_TEXT = 'AI-консультант временно недоступен. Попробуйте обратиться позже.';
const BUSY_TEXT = 'Я ещё готовлю ответ на ваше предыдущее сообщение. Пожалуйста, подождите немного и повторите запрос.';
const REQUEST_BUTTON_TEXT = 'Оставить заявку';

function privateChatOnly(ctx, next) {
  if (!ctx.chat || ctx.chat.type !== 'private') return undefined;
  return next();
}

function errorMessage(error) {
  if (error && error.message && error.name === 'AssistantError') return error.message;
  return 'Не удалось получить ответ от AI-консультанта. Попробуйте ещё раз позже.';
}

function requestKeyboard() {
  return { keyboard: [[{ text: REQUEST_BUTTON_TEXT }]], resize_keyboard: true };
}

function summaryKeyboard() {
  return {
    inline_keyboard: [
      [{ text: 'Подтвердить заявку', callback_data: 'request:confirm' }],
      [{ text: 'Изменить данные', callback_data: 'request:edit' }],
      [{ text: 'Отменить', callback_data: 'request:cancel' }],
    ],
  };
}

function editKeyboard() {
  const names = Object.entries(FIELDS);
  const rows = [];
  for (let index = 0; index < names.length; index += 2) {
    rows.push(names.slice(index, index + 2).map(([field, config]) => ({
      text: config.label,
      callback_data: `request:field:${field}`,
    })));
  }
  rows.push([{ text: 'Назад к сводке', callback_data: 'request:back' }]);
  return { inline_keyboard: rows };
}

function cancelKeyboard() {
  return {
    inline_keyboard: [[
      { text: 'Да, отменить', callback_data: 'request:cancel_yes' },
      { text: 'Продолжить оформление', callback_data: 'request:cancel_no' },
    ]],
  };
}

function fieldReply(ctx, result) {
  const options = result.field === 'model'
    ? { reply_markup: { inline_keyboard: [[{ text: 'Пропустить', callback_data: 'request:skip:model' }]] } }
    : undefined;
  return ctx.reply(result.prompt, options);
}

function createTelegramHandlers({ assistant, aiEnabled, requestFlow }) {
  const replySummary = (ctx, session) => ctx.reply(formatRequestSummary(session), {
    reply_markup: summaryKeyboard(),
  });

  const startRequest = async (ctx) => {
    if (!requestFlow || !ctx.chat) {
      return ctx.reply('Оформление заявок пока временно недоступно. Попробуйте позже.');
    }
    const result = requestFlow.start(ctx.chat.id, {
      id: ctx.from && ctx.from.id,
      username: ctx.from && ctx.from.username,
    });
    if (result.status === 'already_active') {
      return ctx.reply('Оформление заявки уже начато. Продолжите отвечать на вопросы или используйте /cancel, чтобы запросить отмену.');
    }
    await ctx.reply('Давайте оформим заявку. Я задам несколько вопросов. На каждом шаге отправляйте только нужные сведения.');
    return fieldReply(ctx, result);
  };

  const handleCancel = async (ctx) => {
    if (!requestFlow || !ctx.chat) return ctx.reply('Сейчас нет активного оформления заявки.');
    const result = requestFlow.requestCancel(ctx.chat.id);
    if (result.status === 'inactive') return ctx.reply('Сейчас нет активного оформления заявки.');
    if (result.status === 'busy') return ctx.reply('Заявка уже отправляется. Дождитесь результата перед отменой.');
    return ctx.reply('Вы действительно хотите отменить оформление? Данные пока не отправлялись.', {
      reply_markup: cancelKeyboard(),
    });
  };

  const handleRequestText = async (ctx, text) => {
    const result = requestFlow.handleText(ctx.chat.id, text);
    if (result.status === 'inactive') return null;
    if (result.status === 'invalid') return ctx.reply(result.message);
    if (result.status === 'next') return fieldReply(ctx, result);
    if (result.status === 'review') return replySummary(ctx, result.session);
    if (result.status === 'confirm_cancel') {
      return ctx.reply('Подтвердите отмену кнопками ниже.', { reply_markup: cancelKeyboard() });
    }
    if (result.status === 'review_required') {
      return ctx.reply('Пожалуйста, проверьте сводку и выберите действие кнопкой. Чтобы изменить поле, нажмите «Изменить данные».');
    }
    if (result.status === 'busy') return ctx.reply('Дождитесь завершения отправки заявки.');
    return null;
  };

  const callback = async (ctx) => {
    if (typeof ctx.answerCbQuery === 'function') await ctx.answerCbQuery();
    if (!requestFlow || !ctx.chat) return ctx.reply('Оформление заявки временно недоступно.');
    const action = ctx.match && ctx.match[1];
    const argument = ctx.match && ctx.match[2];
    const chatId = ctx.chat.id;

    if (action === 'confirm') {
      const result = await requestFlow.confirm(chatId);
      if (result.status === 'created') {
        return ctx.reply(`Заявка успешно принята. Номер заявки: ${result.requestId}. Менеджер уточнит возможность выезда и согласует время. Желаемое время, указанное вами, пока не является подтверждённой записью.`);
      }
      if (result.status === 'unavailable') {
        return ctx.reply('Не удалось отправить заявку: интеграция оформления пока не настроена. Данные не отправлены.');
      }
      if (result.status === 'error') {
        return ctx.reply('Пока не удалось оформить заявку. Данные не отправлены или не подтверждены. Проверьте соединение и нажмите «Подтвердить заявку», чтобы повторить попытку.');
      }
      return ctx.reply('Это действие уже обработано или сводка заявки не найдена. Если нужно начать заново, используйте /request.');
    }

    if (action === 'edit') {
      return ctx.reply('Выберите поле, которое нужно изменить:', { reply_markup: editKeyboard() });
    }
    if (action === 'field') {
      const result = requestFlow.editField(chatId, argument);
      if (result.status !== 'editing') return ctx.reply('Сначала заполните заявку, затем можно будет изменить данные.');
      await ctx.reply(`Изменение поля «${FIELDS[result.field].label}».`);
      return fieldReply(ctx, result);
    }
    if (action === 'skip') {
      const result = requestFlow.skipModel(chatId);
      if (result.status === 'next') return fieldReply(ctx, result);
      if (result.status === 'review') return replySummary(ctx, result.session);
      return ctx.reply('Сейчас это поле нельзя пропустить.');
    }
    if (action === 'back') {
      const session = requestFlow.get(chatId);
      return session && session.stage === 'review'
        ? replySummary(ctx, session)
        : ctx.reply('Сводка пока недоступна. Продолжите оформление заявки.');
    }
    if (action === 'cancel') return handleCancel(ctx);
    if (action === 'cancel_yes' || action === 'cancel_no') {
      const result = requestFlow.resolveCancel(chatId, action === 'cancel_yes');
      if (result.status === 'cancelled') return ctx.reply('Оформление заявки отменено. Ничего не отправлено.');
      if (result.status === 'review') return replySummary(ctx, result.session);
      if (result.status === 'continued') return fieldReply(ctx, result);
      return ctx.reply('Нет активного запроса на отмену.');
    }
    return ctx.reply('Не удалось распознать действие. Используйте /help.');
  };

  return {
    start: (ctx) => ctx.reply(START_TEXT, { reply_markup: requestKeyboard() }),
    help: (ctx) => ctx.reply(HELP_TEXT, { reply_markup: requestKeyboard() }),
    request: startRequest,
    cancel: handleCancel,
    reset: (ctx) => {
      if (assistant && ctx.chat) assistant.resetHistory(ctx.chat.id);
      return ctx.reply('История диалога сброшена. Можете начать новый вопрос.');
    },
    callback,
    text: async (ctx) => {
      const text = ctx.message && ctx.message.text;
      if (typeof text !== 'string') return undefined;
      if (text === REQUEST_BUTTON_TEXT) return startRequest(ctx);
      if (requestFlow && ctx.chat && requestFlow.has(ctx.chat.id)) {
        const flowResponse = await handleRequestText(ctx, text);
        if (flowResponse !== null) return flowResponse;
      }
      if (text.startsWith('/')) {
        return ctx.reply('Неизвестная команда. Используйте /help, чтобы посмотреть доступные команды.');
      }
      if (!aiEnabled || !assistant) return ctx.reply(AI_DISABLED_TEXT);
      if (!ctx.chat) return ctx.reply(AI_DISABLED_TEXT);

      try {
        const result = await assistant.ask(ctx.chat.id, text);
        if (result.status === 'busy') return ctx.reply(BUSY_TEXT);
        return ctx.reply(result.text);
      } catch (error) {
        return ctx.reply(errorMessage(error));
      }
    },
  };
}

function registerTelegramHandlers(bot, options) {
  const handlers = createTelegramHandlers(options);
  bot.use(privateChatOnly);
  bot.start(handlers.start);
  bot.help(handlers.help);
  bot.command('request', handlers.request);
  bot.command('cancel', handlers.cancel);
  bot.command('reset', handlers.reset);
  bot.action(/^request:([^:]+)(?::([\w-]+))?$/, handlers.callback);
  bot.on('text', handlers.text);
  return handlers;
}

module.exports = {
  createTelegramHandlers,
  registerTelegramHandlers,
  privateChatOnly,
  START_TEXT,
  HELP_TEXT,
  AI_DISABLED_TEXT,
  REQUEST_BUTTON_TEXT,
};
