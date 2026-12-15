require('dotenv').config();

const { Telegraf } = require('telegraf');
const { createAssistant } = require('./src/assistant');
const { registerTelegramHandlers } = require('./src/telegram-handlers');
const { RequestFlow } = require('./src/request-flow');
const { AppsScriptClient } = require('./src/apps-script-client');
const { createRequestSubmitter } = require('./src/request-submission');

const token = process.env.BOT_TOKEN;

if (!token) {
  console.error('Не задан BOT_TOKEN. Создайте файл .env по образцу .env.example.');
  process.exit(1);
}

const bot = new Telegraf(token);
const aiEnabled = String(process.env.AI_ENABLED || 'false').trim().toLowerCase() === 'true';
const requestFlow = new RequestFlow();

if (process.env.GOOGLE_APPS_SCRIPT_URL && process.env.FIXPOINT_API_SECRET) {
  try {
    const appsScriptClient = new AppsScriptClient({
      url: process.env.GOOGLE_APPS_SCRIPT_URL,
      secret: process.env.FIXPOINT_API_SECRET,
    });
    requestFlow.submitRequest = createRequestSubmitter({
      appsScriptClient,
      telegram: bot.telegram,
      adminChatId: process.env.TELEGRAM_ADMIN_CHAT_ID,
    });
  } catch (error) {
    console.error('Не удалось настроить оформление заявок:', error.message);
  }
} else {
  console.error('GOOGLE_APPS_SCRIPT_URL или FIXPOINT_API_SECRET не заданы; отправка заявок недоступна.');
}

if (!process.env.TELEGRAM_ADMIN_CHAT_ID) {
  console.error('TELEGRAM_ADMIN_CHAT_ID не задан; уведомления в группу недоступны.');
}

async function startBot() {
  let assistant = null;

  if (aiEnabled) {
    if (!process.env.PROXY_API_KEY) {
      console.error('AI включён, но PROXY_API_KEY не задан. AI-ответы будут недоступны.');
    } else {
      try {
        assistant = await createAssistant({
          apiKey: process.env.PROXY_API_KEY,
          baseURL: process.env.PROXY_BASE_URL || 'https://api.proxyapi.ru/v1',
          model: process.env.PROXY_MODEL || 'openai/gpt-5-mini',
        });
        console.log('AI-консультант загружен и готов к работе.');
      } catch (error) {
        console.error('Не удалось подготовить AI-консультанта:', error.message);
      }
    }
  }

  registerTelegramHandlers(bot, { assistant, aiEnabled, requestFlow });

  bot.catch((error) => {
    console.error('Ошибка при обработке обновления:', error);
  });

  await bot.launch();
  console.log('Бот FixPoint запущен через long polling.');
}

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));

startBot().catch((error) => {
  console.error('Не удалось запустить бота:', error);
  process.exitCode = 1;
});
