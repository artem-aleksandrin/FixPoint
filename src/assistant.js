const fs = require('node:fs/promises');
const path = require('node:path');

const DEFAULT_BASE_URL = 'https://api.proxyapi.ru/v1';
const DEFAULT_MODEL = 'openai/gpt-5-mini';
const REQUEST_TIMEOUT_MS = 30_000;
const HISTORY_MESSAGE_LIMIT = 12;
const HISTORY_MESSAGE_CHAR_LIMIT = 2_500;
const USER_MESSAGE_CHAR_LIMIT = 4_000;
const CHAT_HISTORY_LIMIT = 1_000;

class AssistantError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AssistantError';
    this.code = code;
  }
}

function mapApiError(error) {
  if (error instanceof AssistantError) return error;

  const status = Number(error && error.status);
  if (status === 401 || status === 403) {
    return new AssistantError('AUTH', 'AI-консультант временно недоступен из-за ошибки авторизации.');
  }
  if (status === 429) {
    return new AssistantError('RATE_LIMIT', 'Сейчас слишком много запросов к AI-консультанту. Попробуйте немного позже.');
  }
  if (status === 408 || /timeout/i.test(String(error && error.name))) {
    return new AssistantError('TIMEOUT', 'AI-консультант не ответил вовремя. Попробуйте ещё раз позже.');
  }
  if (/connection|fetch/i.test(String(error && error.name))) {
    return new AssistantError('NETWORK', 'Не удалось связаться с AI-консультантом. Попробуйте ещё раз позже.');
  }
  if (status >= 500) {
    return new AssistantError('API_UNAVAILABLE', 'Сервис AI временно недоступен. Попробуйте ещё раз позже.');
  }
  if (status >= 400) {
    return new AssistantError('API_REQUEST', 'Не удалось обработать запрос к AI-консультанту. Попробуйте позже.');
  }
  return new AssistantError('UNKNOWN', 'AI-консультант временно недоступен. Попробуйте ещё раз позже.');
}

class Assistant {
  constructor({ client, model, systemPrompt, knowledgeBase }) {
    this.client = client;
    this.model = model;
    this.systemPrompt = systemPrompt;
    this.knowledgeBase = knowledgeBase;
    this.histories = new Map();
    this.inFlightChats = new Set();
    this.chatEpochs = new Map();
  }

  resetHistory(chatId) {
    const key = String(chatId);
    this.histories.delete(key);
    this.chatEpochs.set(key, (this.chatEpochs.get(key) || 0) + 1);
  }

  getHistory(chatId) {
    return (this.histories.get(String(chatId)) || []).map((message) => ({ ...message }));
  }

  async ask(chatId, text) {
    const key = String(chatId);
    const userText = String(text || '').trim().slice(0, USER_MESSAGE_CHAR_LIMIT);
    if (!userText) {
      throw new AssistantError('EMPTY_INPUT', 'Напишите, пожалуйста, сообщение.');
    }
    if (this.inFlightChats.has(key)) return { status: 'busy' };

    this.inFlightChats.add(key);
    const epoch = this.chatEpochs.get(key) || 0;
    const previousHistory = this.histories.get(key) || [];
    const context = `${this.systemPrompt}\n\n## База знаний FixPoint\n\n${this.knowledgeBase}`
      + '\n\n## Доступные действия в текущей версии\n'
      + 'Ты только консультируешь. Создание/сохранение заявки, уведомление менеджера и запись на визит не подключены. '
      + 'Не утверждай и не подразумевай, что заявка отправлена или сохранена, менеджер уведомлён, мастер назначен/выехал, '
      + 'визит подтверждён или ремонт выполнен. Объясняй клиенту, что бот пока может только проконсультировать.';
    const messages = [
      { role: 'system', content: context },
      ...previousHistory,
      { role: 'user', content: userText },
    ];

    try {
      const response = await this.client.chat.completions.create({
        model: this.model,
        messages,
      });
      const answer = response && response.choices && response.choices[0]
        && response.choices[0].message && response.choices[0].message.content;
      if (typeof answer !== 'string' || !answer.trim()) {
        throw new AssistantError('EMPTY_RESPONSE', 'AI-консультант не вернул текстовый ответ.');
      }

      const safeAnswer = answer.trim();
      if ((this.chatEpochs.get(key) || 0) === epoch) {
        const nextHistory = [
          ...previousHistory,
          { role: 'user', content: userText.slice(0, HISTORY_MESSAGE_CHAR_LIMIT) },
          { role: 'assistant', content: safeAnswer.slice(0, HISTORY_MESSAGE_CHAR_LIMIT) },
        ].slice(-HISTORY_MESSAGE_LIMIT);
        this.histories.delete(key);
        this.histories.set(key, nextHistory);
        while (this.histories.size > CHAT_HISTORY_LIMIT) {
          this.histories.delete(this.histories.keys().next().value);
        }
      }

      return { status: 'ok', text: safeAnswer };
    } catch (error) {
      throw mapApiError(error);
    } finally {
      this.inFlightChats.delete(key);
    }
  }
}

async function createAssistant({
  apiKey,
  baseURL = DEFAULT_BASE_URL,
  model = DEFAULT_MODEL,
  rootDir = path.resolve(__dirname, '..'),
  client,
  OpenAIClient,
} = {}) {
  if (!client && !apiKey) {
    throw new AssistantError('CONFIG', 'PROXY_API_KEY не задан.');
  }

  const [systemPrompt, knowledgeBase] = await Promise.all([
    fs.readFile(path.join(rootDir, 'system_prompt.md'), 'utf8'),
    fs.readFile(path.join(rootDir, 'knowledge_base.md'), 'utf8'),
  ]);

  let apiClient = client;
  if (!apiClient) {
    const OpenAI = OpenAIClient || require('openai');
    apiClient = new OpenAI({
      apiKey,
      baseURL,
      timeout: REQUEST_TIMEOUT_MS,
      maxRetries: 1,
    });
  }

  return new Assistant({ client: apiClient, model, systemPrompt, knowledgeBase });
}

module.exports = {
  Assistant,
  AssistantError,
  createAssistant,
  mapApiError,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  REQUEST_TIMEOUT_MS,
  HISTORY_MESSAGE_LIMIT,
};
