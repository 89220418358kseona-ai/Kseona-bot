const express = require('express');
const TelegramBot = require('node-telegram-bot-api');
const path = require('path');

const TOKEN = process.env.BOT_TOKEN;
const PORT = process.env.PORT || 3000;
const WEBAPP_URL = process.env.WEBAPP_URL || 'https://ваш-домен';
const ADMIN_GROUP = -1005623016213;
const ADMIN_ID = 7569989172;

if (!TOKEN) { console.error('Нет BOT_TOKEN!'); process.exit(1); }

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const balances = new Map();
const withdrawals = new Map();
let withdrawCounter = 1;
const awaitingYesText = new Map();

const getBal = id => balances.get(id) || 0;
const addBal = (id, n) => balances.set(id, Math.max(0, getBal(id) + n));

const bot = new TelegramBot(TOKEN, { polling: true });

bot.onText(/\/start/, (msg) => {
  bot.sendMessage(msg.chat.id, 'Привет! Открой KseonaUP:', {
    reply_markup: { inline_keyboard: [[{ text: '🎮 Открыть игру', web_app: { url: WEBAPP_URL } }]] }
  });
});

bot.onText(/\/topup(?: (\d+))?/, async (msg, match) => {
  const amount = Number(match[1] || 0);
  if (!amount || amount < 1) return bot.sendMessage(msg.chat.id, 'Пример: /topup 50');
  const link = await bot.createInvoiceLink(
    `Пополнение на ${amount}⭐`, 'Игровая валюта KseonaUP',
    `topup_${msg.from.id}_${Date.now()}`, 'XTR', '',
    [{ label: `${amount}⭐`, amount }], { currency: 'XTR' }
  );
  bot.sendMessage(msg.chat.id, 'Оплати звёздами:', {
    reply_markup: { inline_keyboard: [[{ text: `Оплатить ${amount}⭐`, url: link }]] }
  });
});

bot.on('pre_checkout_query', q => bot.answerPreCheckoutQuery(q.id, true));

bot.on('successful_payment', msg => {
  const amount = msg.successful_payment.total_amount;
  const userId = msg.from.id;
  addBal(userId, amount);
  bot.sendMessage(msg.chat.id, `✅ Оплачено ${amount}⭐. Баланс: ${getBal(userId)}⭐`);
});

app.get('/api/balance/:userId', (req, res) => res.json({ balance: getBal(Number(req.params.userId)) }));

app.post('/api/balance/:userId', (req, res) => {
  const id = Number(req.params.userId);
  addBal(id, Number(req.body.delta || 0));
  res.json({ balance: getBal(id) });
});

app.post('/api/invoice', async (req, res) => {
  try {
    const userId = Number(req.body.userId);
    const amount = Number(req.body.amount);
    if (!userId || !amount || amount < 1) return res.status(400).json({ error: 'bad params' });
    const link = await bot.createInvoiceLink(
      `Пополнение на ${amount}⭐`, 'Игровая валюта KseonaUP',
      `topup_${userId}_${Date.now()}`, 'XTR', '',
      [{ label: `${amount}⭐`, amount }], { currency: 'XTR' }
    );
    res.json({ invoiceUrl: link });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/topup-request', async (req, res) => {
  try {
    const userId = Number(req.body.userId);
    const amountRub = Number(req.body.amountRub);
    const username = req.body.username || '';
    if (!userId || !amountRub || amountRub < 1) return res.status(400).json({ error: 'bad params' });
    const id = 'P' + Date.now();
    await bot.sendMessage(ADMIN_GROUP,
      `📥 <b>Заявка на пополнение (рубли) ${id}</b>\nИгрок: <code>${userId}</code> ${username ? '@' + username : ''}\nСумма: <b>${amountRub}₽</b>`,
      { parse_mode: 'HTML' });
    res.json({ ok: true, id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/withdraw', async (req, res) => {
  try {
    const userId = Number(req.body.userId);
    const amount = Number(req.body.amount);
    const username = req.body.username || '';
    if (!userId || !amount || amount < 500) return res.status(400).json({ error: 'Минимум 500⭐' });
    if (amount > getBal(userId)) return res.status(400).json({ error: 'Недостаточно звёзд' });
    addBal(userId, -amount);
    const id = withdrawCounter++;
    withdrawals.set(id, { id, userId, username, amount, status: 'pending', createdAt: Date.now() });
    await bot.sendMessage(ADMIN_GROUP,
      `📤 <b>Заявка на вывод #${id}</b>\nИгрок: <code>${userId}</code> ${username ? '@' + username : ''}\nСумма: <b>${amount}⭐</b>\n\n/yes ${id} &lt;текст&gt;\n/no ${id} &lt;причина&gt;`,
      { parse_mode: 'HTML' });
    res.json({ ok: true, id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

bot.onText(/\/yes (\d+)(?: (.+))?/, async (msg, match) => {
  if (msg.from.id !== ADMIN_ID) return;
  const id = Number(match[1]);
  const note = match[2] || '';
  const item = withdrawals.get(id);
  if (!item || item.status !== 'pending') return bot.sendMessage(msg.chat.id, `Заявка #${id} не найдена.`);
  if (!note) { awaitingYesText.set(ADMIN_ID, id); return bot.sendMessage(msg.chat.id, `Заявка #${id} одобрена. Отправь сообщение игроку.`); }
  item.status = 'approved';
  await bot.sendMessage(item.userId, `✅ Заявка #${id} (${item.amount}⭐) одобрена.\n\n${note}`);
  await bot.sendMessage(ADMIN_GROUP, `✅ Заявка #${id} одобрена.`);
});

bot.on('message', async (msg) => {
  if (msg.from.id !== ADMIN_ID) return;
  if (!awaitingYesText.has(ADMIN_ID)) return;
  const id = awaitingYesText.get(ADMIN_ID);
  const item = withdrawals.get(id);
  awaitingYesText.delete(ADMIN_ID);
  if (!item || item.status !== 'pending') return;
  item.status = 'approved';
  await bot.sendMessage(item.userId, `✅ Заявка #${id} (${item.amount}⭐) одобрена.\n\n${msg.text || ''}`);
  await bot.sendMessage(ADMIN_GROUP, `✅ Заявка #${id} одобрена.`);
});

bot.onText(/\/no (\d+)(?: (.+))?/, async (msg, match) => {
  if (msg.from.id !== ADMIN_ID) return;
  const id = Number(match[1]);
  const reason = match[2] || 'Причина не указана';
  const item = withdrawals.get(id);
  if (!item || item.status !== 'pending') return bot.sendMessage(msg.chat.id, `Заявка #${id} не найдена.`);
  item.status = 'rejected';
  addBal(item.userId, item.amount);
  await bot.sendMessage(item.userId, `❌ Заявка #${id} (${item.amount}⭐) отклонена.\nПричина: ${reason}`);
  await bot.sendMessage(ADMIN_GROUP, `❌ Заявка #${id} отклонена. Причина: ${reason}`);
});

app.listen(PORT, () => console.log('Server started on port', PORT));
