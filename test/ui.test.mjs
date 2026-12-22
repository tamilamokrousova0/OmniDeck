/* Дымовой прогон меню на живом Electron: npm test.
   Отдельный пустой профиль во временной папке — рабочие сессии не трогаются.
   Нажатия клавиш идут через main (sendInputEvent): Esc и хоткеи перехватывает
   before-input-event, а события, посланные странице по CDP, его минуют. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronBin = createRequire(import.meta.url)('electron');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'omnideck-test-'));
const storePath = path.join(profile, 'wa-deck-store.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const account = (id, type, name, order, extra = {}) => ({
  id, type, name, order, color: '#0ea5e9', iconPath: '', frozen: false, pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z', ...extra,
});

let child; let page; let main; const pageErrors = [];

const freePort = () => new Promise((resolve) => {
  const srv = net.createServer().listen(0, '127.0.0.1', () => {
    const { port } = srv.address();
    srv.close(() => resolve(port));
  });
});

async function until(fn, what, timeout = 15000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch { /* ещё не готово */ }
    await sleep(100);
  }
  assert.fail(`не дождались: ${what}`);
}

async function connect(port, pick) {
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(pick), 'отладочный порт');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0; const pending = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) { pending.get(d.id)?.(d); pending.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') pageErrors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((r) => { id += 1; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  await send('Runtime.enable');
  const evaluate = async (expression) => {
    const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  };
  return { evaluate, close: () => ws.close() };
}

const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
const ev = (e) => page.evaluate(e);
const click = async (s) => { await ev(`${q(s)}.click()`); await sleep(60); };
const visible = (s) => ev(`(() => { const e = ${q(s)}; return !!e && !e.classList.contains('hidden') && !e.classList.contains('is-closing') && e.getBoundingClientRect().width > 0; })()`);
const text = (s) => ev(`${q(s)}?.textContent.trim()`);
const setValue = (s, v, type = 'input') => ev(`(() => { const e = ${q(s)}; e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('${type}', { bubbles: true })); })()`);
const store = () => JSON.parse(fs.readFileSync(storePath, 'utf8'));
const toasts = () => ev(`[...document.querySelectorAll('.toast')].map((e) => e.textContent).join(' | ')`);
const hubNames = () => ev(`[...document.querySelectorAll('.hub-acct-name')].map((e) => e.textContent)`);
const status = (id) => ev(`document.querySelector('.account-item[data-account-id="${id}"]').getAttribute('aria-label')`);
async function press(keyCode, modifiers = []) {
  await main.evaluate(`(() => { const w = process.mainModule.require('electron').BrowserWindow.getAllWindows()[0];
    for (const type of ['keyDown', 'keyUp']) w.webContents.sendInputEvent({ type, keyCode: ${JSON.stringify(keyCode)}, modifiers: ${JSON.stringify(modifiers)} }); })()`);
  await sleep(150);
}
async function openMenu(id) {
  await ev(`document.querySelector('.account-item[data-account-id="${id}"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await until(() => visible('#account-menu-modal'), 'окно аккаунта');
}
const closeMenu = async () => { await click('#account-menu-cancel'); await until(() => ev(`${q('#account-menu-modal')}.classList.contains('hidden')`), 'закрытие окна'); };

before(async () => {
  fs.writeFileSync(storePath, JSON.stringify({
    accounts: [
      account('wa_1', 'whatsapp', 'WP_1', 1),
      account('sig_1', 'signal', 'SG_1', 2),
      account('tg_1', 'telegram', 'Рабочий', 3, { frozen: true }),
    ],
    templates: [{ id: 't1', title: 'Привет', category: '', text: 'Здравствуйте' }],
  }));
  const [cdp, inspect] = [await freePort(), await freePort()];
  child = spawn(electronBin, ['.', `--inspect=127.0.0.1:${inspect}`, `--remote-debugging-port=${cdp}`], {
    cwd: root, env: { ...process.env, OMNIDECK_PROFILE_DIR: profile }, stdio: 'ignore',
  });
  page = await connect(cdp, (t) => t.type === 'page' && t.url.startsWith('file:'));
  main = await connect(inspect, () => true);
  await until(() => ev(`document.querySelectorAll('.hub-acct-name').length === 3`), 'хаб');
}, { timeout: 60000 });

after(async () => {
  page?.close(); main?.close();
  if (child && child.exitCode === null) {
    const gone = new Promise((r) => child.once('exit', r));
    child.kill();
    await Promise.race([gone, sleep(5000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
});

test('«Что нового» показывается после обновления и закрывается по Esc', async () => {
  await until(() => visible('#release-notes-modal'), 'окно «Что нового»');
  await press('Escape');
  assert.equal(await visible('#release-notes-modal'), false);
});

test('закрепление не сбрасывает черновик имени и цвета', async () => {
  await openMenu('wa_1');
  await setValue('#account-menu-name', 'Черновик');
  await click('#account-menu-color');
  await click('.color-dot[title="#ef4444"]');
  await click('#account-menu-pin');
  await until(() => store().accounts[0].pinned, 'закрепление');
  assert.equal(await ev(`${q('#account-menu-name')}.value`), 'Черновик');
  assert.equal(await ev(`${q('#account-menu-color-swatch')}.style.background`), 'rgb(239, 68, 68)');
  const [icon, bg] = await ev(`[getComputedStyle(${q('#account-menu-pin .toggle-icon svg')}).color, getComputedStyle(${q('#account-menu-pin')}).backgroundColor]`);
  assert.notEqual(icon, bg, 'значок не должен сливаться с фоном');
});

test('Enter сохраняет имя, хаб обновляется сразу', async () => {
  await ev(`${q('#account-menu-name')}.focus()`);
  await press('Return');
  await until(() => store().accounts[0].name === 'Черновик', 'сохранение');
  await until(async () => (await hubNames()).includes('Черновик'), 'имя в хабе', 2000);
  assert.equal(store().accounts[0].color, '#ef4444');
  await until(() => ev(`${q('#account-menu-modal')}.classList.contains('hidden')`), 'закрытие окна');
});

test('Esc закрывает сначала палитру, потом окно; палитра не вылезает', async () => {
  await openMenu('wa_1');
  await sleep(100);
  await ev('document.activeElement.blur()');
  await click('#account-menu-color');
  assert.ok(await ev(`(() => { const p = ${q('#account-color-popover')}; return p.scrollWidth <= p.clientWidth; })()`));
  await press('Escape');
  assert.equal(await visible('#account-color-popover'), false);
  assert.equal(await visible('#account-menu-modal'), true);
  await press('Escape');
  assert.equal(await visible('#account-menu-modal'), false);
  await sleep(300);
});

test('сброс вида даёт свободный номер своего типа', async () => {
  await openMenu('tg_1');
  await click('#account-menu-reset');
  await until(() => store().accounts[2].name === 'TG_1', 'имя TG_1');
  await sleep(300);
});

test('статусы не врут: Signal без номера, заморозка', async () => {
  assert.match(await status('sig_1'), /Не привязан/);
  await click('.account-item[data-account-id="tg_1"]');
  assert.equal(await ev(`${q('#active-account-display')}.dataset.kind`), 'frozen');
  await click('.account-item[data-account-id="wa_1"]');
  await click('#freeze-active');
  await until(() => store().accounts[0].frozen, 'заморозка');
  assert.deepEqual(await ev(`[${q('#open-crm-modal')}.disabled, ${q('#send-voice-msg')}.disabled]`), [true, true]);
  await click('#freeze-active');
  await until(() => !store().accounts[0].frozen, 'разморозка');
  await until(() => ev(`!${q('#open-crm-modal')}.disabled`), 'кнопка «Контакты»');
});

test('аккаунты и погода доступны с клавиатуры', async () => {
  await click('#brand-hub');
  await ev(`document.querySelector('.account-item[data-account-id="sig_1"]').focus()`);
  await press('Return');
  assert.equal(await ev(`document.querySelector('.account-item.active')?.dataset.accountId`), 'sig_1');
  await ev(`${q('#weather-toggle')}.focus()`);
  await press('Space');
  assert.equal(await text('#panel-title-text'), 'Погода');
  await click('#close-panel');
});

test('все разделы настроек открываются, Esc возвращает назад', async () => {
  for (const [key, title] of [['templates', 'Общие шаблоны'], ['clocks', 'Мировые часы'], ['weather', 'Погода'], ['interface', 'Интерфейс']]) {
    await click('#toggle-panel');
    await click(`.settings-menu-item[data-open=${key}]`);
    assert.equal(await text('#panel-title-text'), title);
    await ev('document.activeElement.blur()');
    await press('Escape');
    assert.equal(await text('#panel-title-text'), 'Настройки');
    await press('Escape');
    assert.equal(await visible('#panel'), false);
  }
});

test('новые часы сразу видны в хабе', async () => {
  await click('#brand-hub');
  await click('#toggle-panel');
  await click('.settings-menu-item[data-open=clocks]');
  await click('#clock-add-toggle');
  await setValue('#clock-new-label', 'Токио');
  await setValue('#clock-new-tz', 'Asia/Tokyo', 'change');
  await click('#clock-add');
  await until(async () => (await text('#hub-clocks')).includes('Токио'), 'часы в хабе', 2000);
  await click('#close-panel');
});

test('неизвестный город не сохраняется', async () => {
  await ev(`(() => { window.__fetch = window.fetch; window.fetch = async () => new Response('{}', { status: 200 }); })()`);
  const old = store().settings?.weatherCity;
  await click('#toggle-panel');
  await click('.settings-menu-item[data-open=weather]');
  await setValue('#wsettings-city', 'Ааабвгд');
  await until(async () => (await toasts()).includes('Не удалось найти город'), 'сообщение о городе', 5000);
  assert.equal(store().settings?.weatherCity, old);
  await setValue('#wsettings-unit', 'fahrenheit', 'change');
  await until(() => store().settings?.weatherUnit === 'fahrenheit', 'единицы при неизвестном городе');
  assert.equal(store().settings.weatherCity, old || 'Москва');
  await ev('window.fetch = window.__fetch');
  await click('#close-panel');
});

test('шаблон без открытого чата — понятная подсказка', async () => {
  await click('#brand-hub');
  await click('#open-template-quick');
  await ev(`${q('#tmpl-lib-list details')}.open = true`);
  await until(() => visible('.tmpl-lib-item'), 'шаблон');
  await click('.tmpl-lib-item');
  await until(async () => (await toasts()).includes('Выберите аккаунт'), 'подсказка', 3000);
  await click('#close-panel');
});

test('подсказка шестерёнки помещается в окно, вкладки объявляют выбор', async () => {
  assert.equal(await ev(`getComputedStyle(${q('#toggle-panel')}, '::after').right`), '0px');
  await click('#hub-tab-favorites');
  assert.deepEqual(await ev(`['accounts','favorites'].map((t) => document.getElementById('hub-tab-' + t).getAttribute('aria-selected'))`), ['false', 'true']);
  await click('#hub-tab-accounts');
});

test('поиск, справка и поповер «+» закрываются по Esc', async () => {
  const mod = process.platform === 'darwin' ? 'meta' : 'control';
  await press('K', [mod]);
  assert.equal(await visible('#global-search-input'), true);
  await press('Escape');
  assert.equal(await visible('#global-search-input'), false);
  await press('F1');
  assert.equal(await visible('#help-overlay'), true);
  await press('Escape');
  assert.equal(await visible('#help-overlay'), false);
  await click('#add-account');
  assert.equal(await visible('#add-account-popover'), true);
  await press('Escape');
  assert.equal(await visible('#add-account-popover'), false);
});

test('за прогон не было необработанных исключений', () => {
  assert.deepEqual(pageErrors, []);
});
