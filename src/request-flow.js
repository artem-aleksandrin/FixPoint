const EQUIPMENT_TYPES = [
  'Стиральная машина',
  'Посудомоечная машина',
  'Холодильник',
  'Духовой шкаф',
  'Варочная панель',
  'Микроволновая печь',
];

const FIELDS = {
  name: { label: 'Имя', prompt: 'Как вас зовут?' },
  phone: { label: 'Телефон', prompt: 'Укажите контактный телефон. Подойдёт номер с кодом страны или российский номер из 10–11 цифр.' },
  equipment: { label: 'Тип техники', prompt: `Выберите тип техники: ${EQUIPMENT_TYPES.join(', ')}.` },
  model: { label: 'Бренд и модель', prompt: 'Напишите бренд и модель техники. Если не знаете, нажмите «Пропустить» или напишите «не знаю».' },
  issue: { label: 'Неисправность', prompt: 'Кратко опишите неисправность и что именно происходит.' },
  address: { label: 'Адрес', prompt: 'Укажите адрес, по которому нужен выезд мастера (город, улица, дом, квартира при необходимости).' },
  visitTime: { label: 'Желаемое время визита', prompt: 'Укажите желаемую дату и время визита. Это пожелание, а не подтверждённая запись.' },
};

const FIELD_ORDER = Object.keys(FIELDS);

function canonicalEquipment(value) {
  const text = String(value || '').trim().toLocaleLowerCase('ru-RU');
  const aliases = [
    [/стирал/, 'Стиральная машина'],
    [/посудомоеч|посудомой/, 'Посудомоечная машина'],
    [/холодиль|морозильник/, 'Холодильник'],
    [/духов|духовой шкаф|духовка/, 'Духовой шкаф'],
    [/варочн|плита|панел/, 'Варочная панель'],
    [/микроволн|свч/, 'Микроволновая печь'],
  ];
  const match = aliases.find(([pattern]) => pattern.test(text));
  return match ? match[1] : null;
}

function normalizePhone(input) {
  const value = String(input || '').trim();
  if (!value || !/^[+\d\s().-]+$/.test(value)) return null;
  if (value.includes('+') && !value.startsWith('+')) return null;
  const digits = value.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  if (digits.length === 10) return `+7${digits}`;
  if (digits.length === 11 && digits.startsWith('8')) return `+7${digits.slice(1)}`;
  return `+${digits}`;
}

function normalizeRequiredText(input, maxLength) {
  const value = String(input || '').trim().replace(/\s+/g, ' ');
  if (!value || value.length > maxLength) return null;
  return value;
}

class RequestFlow {
  constructor({ submitRequest = null, now = () => new Date() } = {}) {
    this.submitRequest = submitRequest;
    this.now = now;
    this.sessions = new Map();
  }

  has(chatId) {
    return this.sessions.has(String(chatId));
  }

  get(chatId) {
    const session = this.sessions.get(String(chatId));
    return session ? { ...session, data: { ...session.data }, telegram: { ...session.telegram } } : null;
  }

  start(chatId, telegram = {}) {
    const key = String(chatId);
    if (this.sessions.has(key)) return { status: 'already_active', session: this.get(key) };
    this.sessions.set(key, {
      stage: 'collecting',
      step: FIELD_ORDER[0],
      editingField: null,
      cancelReturnStage: null,
      data: {},
      telegram: {
        id: telegram.id ?? null,
        username: telegram.username ?? null,
      },
      startedAt: this.now().toISOString(),
    });
    return { status: 'started', field: FIELD_ORDER[0], prompt: FIELDS[FIELD_ORDER[0]].prompt };
  }

  handleText(chatId, input) {
    const session = this.sessions.get(String(chatId));
    if (!session) return { status: 'inactive' };
    if (session.stage === 'cancel_confirmation') return { status: 'confirm_cancel' };
    if (session.stage === 'review') return { status: 'review_required' };
    if (session.stage === 'submitting') return { status: 'busy' };

    const field = session.step;
    const value = String(input || '').trim();
    if (field === 'model' && /^(пропустить|не знаю|неизвестно|нет)$/i.test(value)) {
      session.data.model = null;
      return this._completeField(session);
    }

    let normalized;
    if (field === 'phone') {
      normalized = normalizePhone(value);
      if (!normalized) return { status: 'invalid', message: 'Не получилось распознать номер. Введите телефон с кодом страны или российский номер из 10–11 цифр.' };
    } else if (field === 'equipment') {
      normalized = canonicalEquipment(value);
      if (!normalized) return { status: 'invalid', message: `Выберите один из типов техники: ${EQUIPMENT_TYPES.join(', ')}.` };
    } else if (field === 'model') {
      normalized = normalizeRequiredText(value, 160);
      if (!normalized) return { status: 'invalid', message: 'Укажите бренд и модель или пропустите этот вопрос.' };
    } else {
      const limits = { name: 100, issue: 1_000, address: 500, visitTime: 200 };
      normalized = normalizeRequiredText(value, limits[field]);
      if (!normalized) return { status: 'invalid', message: `Введите непустое значение длиной не более ${limits[field]} символов.` };
    }

    session.data[field] = normalized;
    return this._completeField(session);
  }

  skipModel(chatId) {
    const session = this.sessions.get(String(chatId));
    if (!session || session.stage !== 'collecting' || session.step !== 'model') return { status: 'invalid_action' };
    session.data.model = null;
    return this._completeField(session);
  }

  _completeField(session) {
    if (session.editingField) {
      session.editingField = null;
      session.stage = 'review';
      return { status: 'review', session: this._copy(session) };
    }

    const index = FIELD_ORDER.indexOf(session.step);
    const nextField = FIELD_ORDER[index + 1];
    if (!nextField) {
      session.step = null;
      session.stage = 'review';
      return { status: 'review', session: this._copy(session) };
    }

    session.step = nextField;
    return { status: 'next', field: nextField, prompt: FIELDS[nextField].prompt };
  }

  requestCancel(chatId) {
    const session = this.sessions.get(String(chatId));
    if (!session) return { status: 'inactive' };
    if (session.stage === 'submitting') return { status: 'busy' };
    session.cancelReturnStage = session.stage;
    session.stage = 'cancel_confirmation';
    return { status: 'confirm_cancel' };
  }

  resolveCancel(chatId, confirm) {
    const key = String(chatId);
    const session = this.sessions.get(key);
    if (!session || session.stage !== 'cancel_confirmation') return { status: 'inactive' };
    if (confirm) {
      this.sessions.delete(key);
      return { status: 'cancelled' };
    }
    session.stage = session.cancelReturnStage || 'collecting';
    session.cancelReturnStage = null;
    if (session.stage === 'review') return { status: 'review', session: this._copy(session) };
    return { status: 'continued', field: session.step, prompt: FIELDS[session.step].prompt };
  }

  editField(chatId, field) {
    const session = this.sessions.get(String(chatId));
    if (!session || session.stage !== 'review' || !FIELDS[field]) return { status: 'invalid_action' };
    session.step = field;
    session.editingField = field;
    session.stage = 'collecting';
    return { status: 'editing', field, prompt: FIELDS[field].prompt };
  }

  async confirm(chatId) {
    const key = String(chatId);
    const session = this.sessions.get(key);
    if (!session || session.stage !== 'review') return { status: 'invalid_action' };
    if (!this.submitRequest) return { status: 'unavailable' };

    session.stage = 'submitting';
    const submittedAt = this.now().toISOString();
    const payload = {
      submittedAt,
      telegramId: session.telegram.id,
      telegramUsername: session.telegram.username,
      comment: session.telegram.username ? `Telegram username: @${session.telegram.username}` : '',
      ...session.data,
    };

    try {
      const result = await this.submitRequest(payload);
      if (!result || result.success !== true || result.requestId === undefined || result.requestId === null || result.requestId === '') {
        session.stage = 'review';
        return { status: 'error' };
      }
      this.sessions.delete(key);
      return { status: 'created', requestId: String(result.requestId), createdAt: result.createdAt || submittedAt };
    } catch (_error) {
      session.stage = 'review';
      return { status: 'error' };
    }
  }

  _copy(session) {
    return { ...session, data: { ...session.data }, telegram: { ...session.telegram } };
  }
}

function formatRequestSummary(session) {
  const data = session.data;
  return [
    'Проверьте данные заявки:',
    `Имя: ${data.name}`,
    `Телефон: ${data.phone}`,
    `Техника: ${data.equipment}`,
    `Бренд и модель: ${data.model || 'не указаны'}`,
    `Неисправность: ${data.issue}`,
    `Адрес: ${data.address}`,
    `Желаемое время: ${data.visitTime}`,
    '',
    'После подтверждения данные будут отправлены для оформления. Желаемое время не является подтверждённой записью.',
  ].join('\n');
}

module.exports = {
  RequestFlow,
  EQUIPMENT_TYPES,
  FIELDS,
  FIELD_ORDER,
  normalizePhone,
  canonicalEquipment,
  formatRequestSummary,
};
