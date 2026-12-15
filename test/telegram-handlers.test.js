const test = require('node:test');
const assert = require('node:assert/strict');
const { registerTelegramHandlers, START_TEXT, AI_DISABLED_TEXT } = require('../src/telegram-handlers');
const { RequestFlow } = require('../src/request-flow');
const { createTelegramHandlers } = require('../src/telegram-handlers');

function createMockBot() {
  return {
    handlers: {},
    middleware: [],
    use(handler) { this.middleware.push(handler); },
    start(handler) { this.handlers.start = handler; },
    help(handler) { this.handlers.help = handler; },
    command(name, handler) { this.handlers[name] = handler; },
    action(pattern, handler) { this.handlers.action = { pattern, handler }; },
    on(event, handler) { this.handlers[event] = handler; },
    dispatch(name, ctx) {
      const target = this.handlers[name];
      const handler = target && target.handler ? target.handler : target;
      const run = (index) => index === this.middleware.length
        ? handler(ctx)
        : this.middleware[index](ctx, () => run(index + 1));
      return run(0);
    },
  };
}

function mockContext({ text = '', chatId = 55, chatType = 'private' } = {}) {
  const replies = [];
  return {
    replies,
    chat: { id: chatId, type: chatType },
    from: { id: 800, username: 'request_user' },
    message: { text },
    answerCbQuery: async () => {},
    reply: async (message) => { replies.push(message); },
  };
}

test('preserves /start and /help and registers /reset', async () => {
  const bot = createMockBot();
  const resetChats = [];
  registerTelegramHandlers(bot, {
    aiEnabled: false,
    assistant: { resetHistory: (chatId) => resetChats.push(chatId) },
  });

  const startCtx = mockContext();
  await bot.handlers.start(startCtx);
  assert.equal(startCtx.replies[0], START_TEXT);

  const helpCtx = mockContext();
  await bot.handlers.help(helpCtx);
  assert.match(helpCtx.replies[0], /\/reset/);

  const resetCtx = mockContext({ chatId: 77 });
  await bot.handlers.reset(resetCtx);
  assert.deepEqual(resetChats, [77]);
  assert.match(resetCtx.replies[0], /сброшена/);
});

test('does not send commands to the AI and handles disabled AI clearly', async () => {
  let aiCalls = 0;
  const bot = createMockBot();
  registerTelegramHandlers(bot, {
    aiEnabled: false,
    assistant: { ask: async () => { aiCalls += 1; } },
  });

  const unknownCommand = mockContext({ text: '/unknown' });
  await bot.handlers.text(unknownCommand);
  assert.match(unknownCommand.replies[0], /Неизвестная команда/);

  const ordinaryText = mockContext({ text: 'Привет' });
  await bot.handlers.text(ordinaryText);
  assert.equal(ordinaryText.replies[0], AI_DISABLED_TEXT);
  assert.equal(aiCalls, 0);
});

test('sends ordinary text to AI and returns a friendly error if AI fails', async () => {
  const bot = createMockBot();
  const received = [];
  registerTelegramHandlers(bot, {
    aiEnabled: true,
    assistant: {
      ask: async (chatId, text) => {
        received.push({ chatId, text });
        return { status: 'ok', text: 'Ответ' };
      },
      resetHistory() {},
    },
  });
  const ctx = mockContext({ text: 'Что делать?', chatId: 88 });
  await bot.handlers.text(ctx);
  assert.deepEqual(received, [{ chatId: 88, text: 'Что делать?' }]);
  assert.deepEqual(ctx.replies, ['Ответ']);

  registerTelegramHandlers(bot, {
    aiEnabled: true,
    assistant: { ask: async () => { throw new Error('internal details'); }, resetHistory() {} },
  });
  const errorCtx = mockContext({ text: 'Еще вопрос' });
  await bot.handlers.text(errorCtx);
  assert.match(errorCtx.replies[0], /не удалось получить ответ/i);
  assert.ok(!errorCtx.replies[0].includes('internal details'));
});

test('starts /request, captures Telegram identity, and requires explicit cancel confirmation', async () => {
  const bot = createMockBot();
  const requestFlow = new RequestFlow();
  registerTelegramHandlers(bot, { aiEnabled: false, assistant: null, requestFlow });

  const requestCtx = mockContext();
  await bot.handlers.request(requestCtx);
  assert.equal(requestFlow.has(55), true);
  assert.equal(requestFlow.get(55).telegram.id, 800);
  assert.equal(requestFlow.get(55).telegram.username, 'request_user');
  assert.match(requestCtx.replies[1], /Как вас зовут/);

  const cancelCtx = mockContext();
  await bot.handlers.cancel(cancelCtx);
  assert.equal(requestFlow.has(55), true);
  assert.match(cancelCtx.replies[0], /действительно хотите отменить/);

  const callbackCtx = mockContext();
  callbackCtx.match = ['request:cancel_yes', 'cancel_yes', undefined];
  await bot.handlers.action.handler(callbackCtx);
  assert.equal(requestFlow.has(55), false);
  assert.match(callbackCtx.replies[0], /отменено/);
});

test('does not falsely confirm an Apps Script failure and confirms only a returned request ID', async () => {
  const fill = (flow, chatId) => {
    flow.start(chatId, { id: 800, username: 'request_user' });
    flow.handleText(chatId, 'Иван');
    flow.handleText(chatId, '+7 900 111-22-33');
    flow.handleText(chatId, 'холодильник');
    flow.skipModel(chatId);
    flow.handleText(chatId, 'Не охлаждает');
    flow.handleText(chatId, 'Москва, дом 1');
    flow.handleText(chatId, 'Завтра днём');
  };

  const failedFlow = new RequestFlow({ submitRequest: async () => { throw new Error('API failed'); } });
  fill(failedFlow, 55);
  const failedHandlers = createTelegramHandlers({ assistant: null, aiEnabled: false, requestFlow: failedFlow });
  const failedCtx = mockContext();
  failedCtx.match = ['request:confirm', 'confirm', undefined];
  await failedHandlers.callback(failedCtx);
  assert.match(failedCtx.replies[0], /не удалось оформить заявку/i);
  assert.ok(!failedCtx.replies[0].includes('успешно принята'));
  assert.equal(failedFlow.get(55).stage, 'review');

  const successfulFlow = new RequestFlow({ submitRequest: async () => ({ success: true, requestId: 'FP-REAL123' }) });
  fill(successfulFlow, 55);
  const successHandlers = createTelegramHandlers({ assistant: null, aiEnabled: false, requestFlow: successfulFlow });
  const successCtx = mockContext();
  successCtx.match = ['request:confirm', 'confirm', undefined];
  await successHandlers.callback(successCtx);
  assert.match(successCtx.replies[0], /FP-REAL123/);
  assert.match(successCtx.replies[0], /Менеджер уточнит возможность выезда/);
});

test('ignores all group and supergroup updates while private chat scenarios continue to work', async () => {
  let aiCalls = 0;
  const requestFlow = new RequestFlow();
  const bot = createMockBot();
  registerTelegramHandlers(bot, {
    aiEnabled: true,
    assistant: {
      ask: async () => { aiCalls += 1; return { status: 'ok', text: 'AI reply' }; },
      resetHistory() { aiCalls += 1; },
    },
    requestFlow,
  });

  for (const chatType of ['group', 'supergroup']) {
    for (const handlerName of ['start', 'help', 'reset', 'request', 'cancel', 'text', 'action']) {
      const ctx = mockContext({ text: 'обычный текст', chatId: -100, chatType });
      ctx.match = ['request:confirm', 'confirm', undefined];
      await bot.dispatch(handlerName, ctx);
      assert.deepEqual(ctx.replies, [], `${handlerName} should ignore ${chatType}`);
    }
  }
  assert.equal(aiCalls, 0);
  assert.equal(requestFlow.has(-100), false);

  const privateStart = mockContext({ chatType: 'private' });
  await bot.dispatch('start', privateStart);
  assert.equal(privateStart.replies[0], START_TEXT);

  const privateText = mockContext({ text: 'личный вопрос', chatType: 'private' });
  await bot.dispatch('text', privateText);
  assert.deepEqual(privateText.replies, ['AI reply']);
  assert.equal(aiCalls, 1);
});
