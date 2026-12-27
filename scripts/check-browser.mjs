// Run after npm run build. Only the temporary Chrome profile and in-memory database receive test data.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createAccountApi } from '../server/accounts.js';
import { createStaticHandler } from '../server/static.js';
import { mockBank } from '../client/src/gre/mock/bank.ts';
import { readBundle, writeBundle } from '../client/src/gre/bundle.ts';

const chrome = process.env.CHROME_PATH || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser',
].find(existsSync);
assert(chrome, 'Set CHROME_PATH to a Chrome or Chromium executable.');
const api = createAccountApi({ database: ':memory:' });
const serve = await createStaticHandler();
const server = createServer((req, res) => {
  const path = req.url.split('?')[0];
  return path.startsWith('/api/') ? api.handle(req, res, path) : serve(req, res, path);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const temp = await realpath(tmpdir());
const profile = await mkdtemp(join(temp, 'lexistep-browser-'));
const browser = spawn(chrome, [
  '--user-data-dir=' + profile, '--headless', '--remote-debugging-port=0',
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio', 'about:blank',
], { windowsHide: true, stdio: 'ignore' });
const exited = once(browser, 'exit');
const errors = [];
let socket;
let send;
async function until(fn, description) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await delay(40);
  }
  throw new Error('Timeout: ' + description);
}

async function connect() {
  const port = await until(async () => {
    const file = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    return Number(file.split('\n')[0]);
  }, 'Chrome startup');
  const page = await until(async () => {
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    return targets.find(target => target.type === 'page' && target.url === 'about:blank');
  }, 'Chrome page');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await once(socket, 'open');
  const pending = new Map();
  let seq = 0;
  socket.onmessage = event => {
    const { method, params, id, result, error } = JSON.parse(event.data);
    if (method === 'Page.javascriptDialogOpening') {
      const accept = params.message.includes('上轮报告还有未答题') || params.message.startsWith('清空「原创模考训练卷 01」');
      if (!accept) errors.push(params.message);
      void send('Page.handleJavaScriptDialog', { accept });
    }
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    if (!pending.has(id)) return;
    const { resolve, reject, timeout } = pending.get(id);
    clearTimeout(timeout);
    pending.delete(id);
    if (error) reject(new Error(error.message));
    else resolve(result);
  };
  send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timeout = setTimeout(() => reject(new Error(method + ' timeout')), 15000);
    pending.set(id, { resolve, reject, timeout });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['https://*'] }); // No external audio services.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${helpers})()` });
  await send('Page.navigate', { url: origin });
  await until(() => run('!!document.querySelector("#home-calendar")'), 'home');
}

async function run(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}
const test = async (name, fn) => {
  await run(`(${fn})()`);
  assert.deepEqual(errors, []);
  console.log('PASS', name);
};
async function reload(selector) {
  const previous = await run('performance.timeOrigin');
  await send('Page.reload');
  await until(async () => {
    try {
      return await run(`performance.timeOrigin !== ${previous} && !!document.querySelector(${JSON.stringify(selector)})`);
    } catch { return false; }
  }, 'reload ' + selector);
}

// These helpers execute inside the test page. Advance only its clock for long deadlines.
function helpers() {
  const get = selector => document.querySelector(selector);
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const check = (ok, reason) => { if (!ok) throw new Error(reason); };
  const wait = async (selector, ready = () => true) => {
    for (let i = 0; i < 200; i++) {
      const node = get(selector);
      if (node && ready(node)) return node;
      await sleep(25);
    }
    throw new Error('Timeout: ' + selector);
  };
  const click = async selector => (await wait(selector, node => !node.disabled && !node.closest('[hidden]'))).click();
  const input = (selector, value) => {
    const el = get(selector);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const openPage = async (hash, selector) => {
    location.hash = hash;
    await wait(selector, () => !location.hash && history.state?.route === hash);
  };
  const now = Date.now;
  let offset = 0;
  const advance = ms => { offset += ms; Date.now = () => now() + offset; };
  const auth = async (action, body) => {
    const response = await fetch('/api/auth/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const result = await response.json();
    check(response.ok, result.error);
    return result.user;
  };
  Object.assign(window, { get, sleep, check, wait, click, input, openPage, advance, auth });
}

async function exercise() {
  await test('GRE free practice, star, check answer and skip', async () => {
    await openPage('gre', '#gre-demo');
    await click('#gre-demo');
    await click('#gre-start-form [type=submit]');
    await click('#gre-star');
    await wait('#gre-star[aria-pressed=true]');
    await click('.gre-choices input[value=option-1]');
    await click('.gre-answer-form [type=submit]');
    await wait('.gre-feedback .gre-correct');
    await click('#gre-next');
    await wait('[data-gre-calculator]');
    await click('#gre-skip');
    await wait('#gre-question-title', el => el.textContent.includes('3'));
    await click('#gre-sheet-open');
    await click('#gre-finish-session');
    await wait('.gre-completion');
    check(get('.gre-completion p').textContent.includes('已答 1 / 4'), 'skip counted as an attempt');
    await click('#gre-resume-unanswered');
    await click('[data-gre-calculator]');
    for (const key of '3+4*2=') await click('[data-calc-key="' + key + '"]');
    check(get('.gre-calc-display').textContent === '11', 'calculator precedence');
    await click('[data-record-result]');
    check(get('.gre-note-panel textarea').value.includes('11'), 'calculator result missing');
    await click('[data-tool-close]');
    await click('#gre-sheet-open');
    await click('#gre-finish-session');
    await click('.gre-completion .primary-button');
  });
  await test('Timed practice, change answers, mark, skip and save', async () => {
    await click('[name=kind][value=timed]');
    input('[name=count]', '5');
    check(get('#gre-start-form [type=submit]').disabled, 'insufficient bank allowed');
    input('[name=count]', '4');
    input('[name=minutes]', '1');
    await click('#gre-start-form [type=submit]');
    await click('.gre-choices input[value=option-0]');
    await click('#gre-mark');
    await click('#gre-next');
    await wait('[data-gre-calculator]');
    await click('#gre-previous');
    await wait('#gre-mark[aria-pressed=true]');
    check(get('.gre-choices input:checked').value === 'option-0', 'answer lost');
    await click('#gre-clear');
    check(!get('.gre-choices input:checked'), 'clear failed');
    await click('.gre-choices input[value=option-1]');
    await click('#gre-sheet-open');
    await click('.gre-sheet-cell:nth-child(3)');
    await wait('.gre-choices input[type=checkbox]');
    await click('.gre-choices input');
    check(get('.gre-field-error').textContent.includes('未答'), 'incomplete answer missing warning');
    await click('#gre-exam-exit');
    await click('#gre-round-links a');
    await wait('.gre-choices input:checked');
    check(!get('.gre-feedback'), 'revealed answers before submission');
  });
  await reload('#gre-sheet-open');
  await test('Timeout during answer sheet, review, history and daily counts', async () => {
    await click('#gre-sheet-open');
    check(get('.gre-sheet-summary').textContent.includes('已答 1 / 4'), 'incomplete included');
    advance(65000);
    await wait('.gre-completion');
    check(get('.gre-completion p').textContent.includes('答对 1 题 · 未答 3'), 'incorrect timeout grade');
    await click('#gre-review-first');
    await wait('.gre-feedback');
    check(get('.gre-choices input').disabled, 'exam answers editable');
    await click('#gre-sheet-open');
    await click('#gre-finish-session');
    await click('.gre-completion .primary-button');
    await click('.gre-report-archive summary');
    await click('.gre-report-link');
    await wait('.gre-completion h1', el => el.textContent.includes('历史'));
    check(!get('#gre-resume-unanswered'), 'history editable');
    await openPage('gre', '#gre-daily-progress');
    check(get('#gre-daily-progress strong').textContent === '2', 'daily count after review');
  });
  await test('Short mock opt-in and late return past multiple deadlines', async () => {
    await click('#gre-banks-list a');
    await click('[name=kind][value=mock]');
    check(get('#gre-start-form [type=submit]').disabled, 'silently shortened paper');
    await click('[name=short]');
    await click('#gre-start-form [type=submit]');
    await wait('#gre-words');
    await click('#gre-exam-exit');
    await wait('#gre-round-links a');
    advance(14 * 60000);
    await click('#gre-round-links a');
    await wait('.gre-completion');
    check(get('.gre-completion h1').textContent.includes('缩短') && get('.gre-completion p').textContent.includes('未答 4'), 'short mock deadline');
  });
  await reload('.gre-completion');
  await test('CSV import twice, spelling, flashcards and retry', async () => {
    await openPage('my-words', '#personal-list');
    for (let pass = 0; pass < 2; pass++) {
      await click('[data-action=import]');
      const files = new DataTransfer();
      files.items.add(new File(['word,definition\napple,苹果\npear,梨'], 'qa.csv'));
      const picker = await wait('#import-dialog[open] #import-file');
      picker.files = files.files;
      picker.dispatchEvent(new Event('change'));
      await click('#import-dialog [value=library]');
      await wait('#personal-status', el => el.textContent.includes(pass ? '已存在' : '已添加'));
    }
    const books = document.querySelectorAll('#personal-list article');
    check(books.length === 2, 'duplicate book');
    const imported = [...books].find(el => el.textContent.includes('qa'));
    [...imported.querySelectorAll('button')].find(el => el.textContent === '查看词库').click();
    await click('#open-spelling');
    await click('#spelling-hint');
    await click('#spelling-reveal');
    await click('#spelling-next');
    await click('#spelling-reveal');
    await click('#spelling-next');
    await click('#retry-spelling');
    await wait('#spelling-answer');
    await click('#spelling-close');
    await click('#list-sprint');
    await click('.sprint-options [type=submit]');
    for (const rating of ['no', 'yes']) {
      await click('.sprint-body .card-flip');
      await click('.sprint-body [data-known=' + rating + ']');
    }
    await click('#sprint-retry');
    await click('.sprint-body .card-flip');
    await click('.sprint-body [data-known=yes]');
    await wait('#sprint-done');
    check(!get('#sprint-retry'), 'successful retry retained');
    await click('#sprint-done');
  });
  await test('Speaking Part 2, preparation, timed answer and calendar proof', async () => {
    await openPage('speaking', '#sp-timed');
    await click('.sp-parts button:nth-child(2)');
    input('#sp-outline', 'Idea');
    await click('#sp-next');
    check(!get('#sp-outline').value, 'outline leaked into next prompt');
    await click('#sp-prepare');
    advance(61000);
    await wait('#sp-stop', el => el.hidden);
    check(!get('#sp-list article'), 'preparation credited');
    await click('#sp-timed');
    await click('#sp-stop');
    await wait('#sp-list article');
    check(!get('#sp-progress').textContent.includes('今日达标'), 'short answer credited');
    await click('.sp-parts button:nth-child(3)');
    input('#sp-question', '-1');
    input('#sp-custom', 'Explain your own point of view.');
    await click('#sp-timed');
    advance(11000);
    await click('#sp-stop');
    await wait('#sp-progress', el => el.textContent.includes('达标 1 次'));
    await click('#sp-progress');
    await click('#home-checkin-btn');
    await click('#checkin-close');
    await click('#home-calendar');
    check(get('#calendar-forward').disabled, 'calendar allows future dates');
    check(get('#calendar-stats').textContent.includes('打卡 1 天'), 'wrong monthly count');
    await click('#calendar-proof');
    await click('#checkin-close');
    await click('#calendar-close');
  });
  await test('Microphone, playback, notes and navigation while recording', async () => {
    await openPage('speaking', '#sp-record');
    const acquire = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    let stream;
    navigator.mediaDevices.getUserMedia = async constraints => (stream = await acquire(constraints));
    await click('#sp-record');
    await wait('#sp-phase.is-recording');
    await sleep(650);
    await click('#sp-stop');
    await wait('#sp-list .sp-play:not([hidden])');
    check(!stream.active && !get('#sp-warning').textContent, 'recording not safely stored');
    await click('.sp-play');
    await wait('#sp-list audio', player => player.readyState >= 2);
    await click('#sp-list summary');
    input('#sp-list textarea', 'Practise this again');
    await click('#sp-filter');
    check(get('#sp-list textarea').value === 'Practise this again', 'lost note draft');
    await click('#sp-list details button');
    await wait('#sp-list details', el => !el.open);
    await click('#sp-record');
    await wait('#sp-phase.is-recording');
    await openPage('home', '#home-calendar');
    check(!stream.active, 'navigation did not release microphone');
    await openPage('speaking', '#sp-list textarea');
    check(get('#sp-list textarea').value === 'Practise this again', 'lost saved note');
    check(document.querySelectorAll('#sp-list article').length === 3, 'aborted recording was saved');
  });
  const user = await run("auth('register', {username:'ReaderQA',password:'test browser session one'})");
  await reload('#sp-size');
  await test('Guest isolation and full mock setup', async () => {
    check(get('#sp-size').textContent.includes('共 0 次'), 'guest speaking data leaked');
    await openPage('gre', '#gre-sync');
    await click('#gre-full-demo');
    await wait('#gre-section-preview li');
    check(get('#gre-plan-preview').textContent.includes('54 题 / 118 分钟'), 'unexpected full mock');
    input('[name=prompt]', 'Should libraries be free?');
    await click('#gre-start-form [type=submit]');
    await wait('#gre-words');
    input('.gre-issue textarea', 'A short answer for testing.');
  });
  await reload('#gre-words');
  await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
  await run('window.paper = ' + JSON.stringify(mockBank.questions.map(q => [q.prompt.text, q.answer])) + '; void 0');
  await test('Full mock, mobile viewport, 54 objective questions and essay', async () => {
    check(!get('#open-nav').getClientRects().length, 'navigation overlaps the exam');
    check(get('#gre-words').textContent.includes('5 词'), 'lost essay on reload');
    await click('#gre-issue-next');
    await click('#gre-finish-session');
    let count = 0;
    for (const size of [12, 12, 15, 15]) {
      for (let i = 0; i < size; i++) {
        const panel = await wait('.gre-answer-form');
        const prompt = get('.gre-prompt').textContent;
        const index = paper.findIndex(([text]) => text === prompt);
        check(index >= 0, 'unexpected or repeated question ' + prompt);
        const [, answers] = paper.splice(index, 1)[0];
        for (const answer of answers) await click('.gre-choices input[value="' + answer + '"]');
        check(!get('.gre-feedback'), 'feedback before exam is complete');
        check(document.documentElement.scrollWidth <= 375, 'question overflow ' + count);
        if (i === size - 1) {
          await click('#gre-end-section');
          await click('#gre-finish-session');
        } else await click('#gre-next');
        await wait('body', () => !panel.isConnected);
        count++;
      }
    }
    await wait('.gre-completion');
    check(get('.gre-completion p').textContent.includes('答对 54 题'), 'mock grade mismatch');
    check(get('.gre-essay-review h3').textContent === 'Should libraries be free?', 'custom prompt missing');
    check(get('.gre-essay-review p').textContent === 'A short answer for testing.', 'essay lost');
    await click('#gre-completion-checkin');
    await click('#checkin-close');
    await openPage('gre', '#gre-sync');
    await click('#gre-sync');
    await wait('#gre-sync-status', el => el.textContent.includes('已同步'));
  });
  const data = await run("fetch('/api/gre/sync?accountId=" + user.id + "').then(r => r.json())");
  assert.equal(data.banks.length, 1);
  assert.equal(data.progress[0].attempts.length, 54);
  assert.equal(data.progress[0].session.completed, true);
  const { snapshot } = await run("fetch('/api/auth/me').then(r => r.json())");
  assert.equal(snapshot.greDaily.answered, 54);
  assert.equal(Object.values(snapshot.checkins)[0].gre.correct, 54);
  console.log('PASS Server sync, daily stats and check-in');
  await test('Study plan, learning an imported word, daily quiz and retry', async () => {
    await openPage('words', '#plan-form');
    input('#daily-new', '1');
    input('#repetitions', '1');
    await click('#plan-form [type=submit]');
    await wait('[data-action=study-new]');
    await openPage('my-words', '#personal-list');
    await click('[data-action=import]');
    const picker = await wait('#import-dialog[open] #import-file');
    const files = new DataTransfer();
    files.items.add(new File(['word,definition\napple,苹果'], 'single.csv'));
    picker.files = files.files;
    picker.dispatchEvent(new Event('change'));
    await click('#import-dialog [value=practice]');
    await click('[data-action=remember]');
    advance(16000);
    await wait('#answer');
    input('#answer', '苹果');
    await click('.answer-submit');
    await click('[data-action=next]');
    await wait('.practice-page a[href="#quiz"]');
    await openPage('quiz', '#answer');
    await click('[data-action=show]');
    await click('[data-action=next]');
    await click('#quiz-spell');
    input('#spelling-answer', 'apple');
    get('#spelling-answer').form.requestSubmit();
    await click('#spelling-next');
    await click('#finish-spelling');
    check(get('#quiz-spell'), 'retry changed quiz grade');
  });
  await test('Account speaking history', async () => {
    await openPage('speaking', '#sp-timed');
    await click('#sp-timed');
    advance(11000);
    await click('#sp-stop');
    await wait('#sp-list article');
    await wait('#sp-progress', el => el.textContent.includes('达标 1 次'));
    await openPage('gre', '#gre-sync');
    await click('#gre-sync');
    await wait('#gre-sync-status', el => el.textContent.includes('已同步'));
  });
  await test('Clear GRE history offline and reconnect', async () => {
    await click('#gre-banks-list a');
    await click('.bank-tools summary');
    const online = window.fetch;
    window.fetch = (url, options) => url === '/api/gre/progress' ? Promise.reject(new TypeError('offline')) : online(url, options);
    await click('#gre-clear-history');
    await wait('#gre-clear-history', el => el.hidden);
    await wait('#gre-bank-error', el => el.textContent.includes('云端尚未同步'));
    window.fetch = online;
    await openPage('gre', '#gre-sync');
    await click('#gre-sync');
    await wait('#gre-sync-status', el => el.textContent.includes('已同步'));
    await click('#gre-banks-list a');
    await wait('#gre-start-form');
    check(get('#gre-clear-history').hidden, 'old attempts returned after reconnect');
  });
  const cleared = await run("fetch('/api/gre/sync?accountId=" + user.id + "').then(r => r.json())");
  assert.equal(cleared.progress[0].session, null);
  assert.equal(cleared.progress[0].attempts.length, 0);
  await test('New answers after an offline reset survive sync', async () => {
    const online = window.fetch;
    window.fetch = (url, options) => url === '/api/gre/progress' ? Promise.reject(new TypeError('offline')) : online(url, options);
    await click('#gre-start-form [type=submit]');
    await click('#gre-sheet-open');
    await click('#gre-finish-session');
    await click('.gre-completion .primary-button');
    await click('.bank-tools summary');
    await click('#gre-clear-history');
    await wait('#gre-bank-error', el => el.textContent.includes('云端尚未同步'));
    await click('#gre-start-form [type=submit]');
    await click('.gre-choices input');
    await click('.gre-answer-form [type=submit]');
    await wait('.gre-field-error', el => el.textContent.includes('每个空'));
    check(!get('.gre-feedback'), 'partial submission counted');
    for (const blank of document.querySelectorAll('.gre-choices fieldset')) blank.querySelector('input').click();
    await click('.gre-answer-form [type=submit]');
    await wait('.gre-feedback');
    await click('#gre-sheet-open');
    await click('#gre-save-exit');
    await wait('#gre-start-form');
    window.fetch = online;
    await openPage('gre', '#gre-sync');
    await click('#gre-sync');
    await wait('#gre-sync-status', el => el.textContent.includes('已同步'));
  });
  const fresh = await run("fetch('/api/gre/sync?accountId=" + user.id + "').then(r => r.json())");
  assert.equal(fresh.progress[0].attempts.length, 1);
  assert.equal(fresh.progress[0].attempts[0].tries, 1);
  assert.equal(fresh.progress[0].session.completed, false);
  const updated = structuredClone(mockBank);
  updated.questions[0].prompt.text += ' (Revised)';
  const zip = await writeBundle(updated, new Map());
  await run('window.revisedZip = "' + Buffer.from(await zip.arrayBuffer()).toString('base64') + '"; void 0');
  await test('Replace a ZIP offline without restoring the obsolete session', async () => {
    await openPage('gre/import', '.gre-import-form');
    const files = new DataTransfer();
    files.items.add(new File([Uint8Array.from(atob(revisedZip), c => c.charCodeAt(0))], 'revision.zip'));
    get('.gre-import-form [name=file]').files = files.files;
    await click('.gre-import-form [type=submit]');
    await wait('#gre-import-summary button');
    check(get('#gre-import-summary').textContent.includes('历史报告'), 'no warning about discarded reports');
    const online = window.fetch;
    let blocked = false;
    window.fetch = (url, options) => {
      if (options?.method === 'PUT' && url.startsWith('/api/gre/')) {
        blocked = true;
        return Promise.reject(new TypeError('offline'));
      }
      return online(url, options);
    };
    await click('#gre-import-summary button');
    await wait('#gre-start-form', () => blocked);
    window.fetch = online;
  });
  await reload('#gre-start-form');
  await test('Retry the pending ZIP and progress after a page reload', async () => {
    await openPage('gre', '#gre-sync');
    await click('#gre-sync');
    await wait('#gre-sync-status', el => el.textContent.includes('已同步'));
  });
  const remote = await run("fetch('/api/gre/sync?accountId=" + user.id + "').then(r => r.json())");
  assert.equal(remote.progress[0].session, null);
  assert.equal(remote.progress[0].attempts.length, 1);
  const path = '/api/gre/bank?id=' + updated.bank_id + '&accountId=' + user.id;
  const bytes = await run(`fetch('${path}').then(r => r.arrayBuffer()).then(b => Array.from(new Uint8Array(b)))`);
  const { bank } = await readBundle(new Blob([Uint8Array.from(bytes)]));
  assert.equal(bank.questions[0].prompt.text, updated.questions[0].prompt.text);
  await run("auth('logout', { accountId:'" + user.id + "' })");
  await run("auth('register', {username:'SecondQA',password:'test browser session two'})");
  await reload('#gre-demo');
  await test('Second account has no shared recordings, progress or books', async () => {
    check(!get('#gre-banks-list article'), 'private bank leaked');
    await openPage('speaking', '#sp-size');
    check(get('#sp-size').textContent.includes('共 0 次'), 'account recording leaked');
    await openPage('my-words', '#personal-list');
    check(!get('#personal-list').textContent.includes('single'), 'private book leaked');
  });
}

async function checkExamCategories() {
  await test('Exam hub, IELTS reading, feedback and shared daily goal', async () => {
    await click('[data-page=exams]');
    await wait('#gre-full-demo');
    await click('.exam-navigation a[href="#ielts"]');
    await wait('.exam-navigation a[href="#ielts/listening"]');
    check(!get('#exam-nav').inert && get('[data-page=ielts-reading][aria-current=page]'), 'sidebar category missing');
    check(!get('#gre-full-demo'), 'GRE mock shown for IELTS');
    await click('.gre-hub a[href^="#gre/pdf"]');
    await wait('.gre-import-form');
    check(get('[name=category]').value === 'ielts-reading', 'wrong PDF category');
    await click('.gre-form-page a[href="#ielts"]');
    await click('#gre-demo');
    await wait('#gre-start-form');
    check(!get('[value=mock]') && !get('[value=quant]'), 'GRE settings shown for IELTS');
    await click('#gre-start-form [type=submit]');
    await click('.gre-choices input[value=A]');
    await click('.gre-answer-form [type=submit]');
    await wait('.gre-feedback .gre-correct');
    await openPage('exams', '#gre-full-demo');
    check(!get('#gre-banks-list article'), 'IELTS bank leaked into GRE');
    check(get('#gre-daily-progress strong').textContent === '1', 'reading attempt missing');
    await openPage('ielts', '#gre-banks-list article');
    check(get('#gre-banks-list').textContent.includes('已练 1 题'), 'reading progress lost');
    await click('.exam-navigation a[href="#ielts/listening"]');
    await wait('#gre-demo');
    check(!get('#gre-banks-list article'), 'reading bank leaked into listening');
  });
  await test('Listening transcript and timed practice, personal collection filters', async () => {
    await click('#gre-demo');
    await click('[name=kind][value=timed]');
    check(!get('[name=subject]').offsetWidth, 'GRE subject visible');
    await click('#gre-start-form [type=submit]');
    await wait('.gre-material-block details');
    check(!get('.gre-material-block details').open, 'transcript revealed');
    await click('.gre-material-block summary');
    check(get('.gre-material-block details').innerText.includes('footbridge'), 'missing transcript');
    await click('#gre-exam-exit');
    await wait('#gre-round-links a');
    await openPage('my-banks', '#personal-list .account-filters');
    input('#personal-list select', 'ielts-reading');
    await wait('#personal-list article h3', el => el.textContent.includes('雅思阅读'));
    check(document.querySelectorAll('#personal-list article').length === 1, 'incorrect category filter');
    await click('#personal-list article button');
    await wait('.gre-question-pane');
    await click('#gre-sheet-open');
    await click('#gre-save-exit');
    await wait('#gre-start-form');
    await click('.bank-tools summary');
    await click('#gre-rename-open');
    const online = window.fetch;
    let blocked = false;
    window.fetch = (url, options) => {
      if (options?.method === 'PUT' && url.startsWith('/api/gre/bank?')) {
        blocked = true;
        return Promise.reject(new TypeError('offline'));
      }
      return online(url, options);
    };
    input('#gre-rename-form select', 'ielts-listening');
    await click('#gre-rename-form [type=submit]');
    await wait('.gre-bank-heading + .gre-actions a[href="#ielts/listening"]');
    check(get('.gre-bank-heading').textContent.includes('已练 1 题'), 'changing category lost progress');
    await wait('#gre-start-form', () => blocked);
    window.fetch = online;
  });
  await test('Offline recategorization uploads on reconnect and follows later changes from another device', async () => {
    const user = (await (await fetch('/api/auth/me')).json()).user;
    const id = 'lexistep-ielts-reading-01';
    const url = '/api/gre/bank?id=' + id + '&accountId=' + user.id;
    const original = await (await fetch(url)).blob();
    const category = async () => {
      const index = await (await fetch('/api/gre/sync?accountId=' + user.id)).json();
      return index.banks.find(b => b.bank_id === id).category;
    };
    check(await category() === 'ielts-reading', 'failed upload changed server category');
    await openPage('ielts/listening', '#gre-sync');
    await click('#gre-sync');
    await wait('#gre-sync-status', el => el.textContent.includes('已同步'));
    check(await category() === 'ielts-listening', 'category edit not retried');
    const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/zip' }, body: original });
    check(response.ok, 'second device update failed');
    await openPage('ielts', '#gre-banks-heading');
    await click('#gre-sync');
    await wait('#gre-sync-status', el => el.textContent.includes('已同步'));
    check(get('#gre-banks-list').textContent.includes('已练 1 题'), 'remote category was not restored with progress');
  });
  await test('Writing drafts and timer, switching to speaking and back', async () => {
    await openPage('ielts/writing', '#essay-prompt');
    input('.speaking textarea', 'One short draft.');
    check(get('output').textContent.includes('3 / 250'), 'writing word count');
    await click('#essay-timer');
    check(get('#essay-timer').textContent.includes('停止'), 'timer did not start');
    await click('.exam-navigation a[href="#speaking"]');
    await wait('#sp-question');
    await click('.exam-navigation a[href="#ielts/writing"]');
    await wait('#essay-prompt');
    check(get('.speaking textarea').value === 'One short draft.', 'lost writing draft');
  });
}

async function checkNavigation() {
  const resize = (width, height) => send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: width <= 640,
  });
  await resize(1366, 840);
  await test('Desktop nested navigation, active parent and library positioning', async () => {
    await openPage('words', '#plan-form');
    await click('#plan-form [type=submit]');
    await wait('[data-action=study-new]');
    const panel = get('#module-nav');
    const position = selector => get(selector).getBoundingClientRect();
    await wait('#module-nav', el => el.clientHeight === el.firstElementChild.scrollHeight && !el.inert);
    check(position('#module-nav').top >= position('[data-page=words]').bottom &&
      position('#module-nav').bottom <= position('[data-page=exams]').top, 'word links detached from parent');
    await click('[data-page=vocabulary]');
    await wait('#search');
    check(get('[data-page=vocabulary][aria-current=page]') && get('#page-section').textContent === '背单词', 'lost current page');
    const top = position('#my-library-nav').top;
    await click('#my-library-nav button');
    await wait('#my-library-links', el => el.clientHeight > 60);
    check(Math.abs(position('#my-library-nav').top - top) < 1, 'clicked header jumped');
    await click('[data-page=my-words]');
    await wait('#personal-list');
    check(panel.inert && !get('#my-library-links').inert, 'unrelated group was not closed');
    await click('[data-page=home]');
    await wait('#home-calendar');
    check(!get('.nav-toggle[aria-expanded=true]'), 'old page group leaked into home');
  });

  await resize(375, 812);
  await until(() => run('!!get("#nav-drawer .sidebar")'), 'mobile layout');
  await test('Mobile drawer, modal focus and active link', async () => {
    const opener = get('#open-nav');
    check(opener.offsetWidth && get('#view').getBoundingClientRect().top <= 68, 'navigation pushes down the page');
    opener.focus();
    await click('#open-nav');
    await wait('#nav-drawer:modal');
    check(get('#nav-drawer').contains(document.activeElement), 'focus outside drawer');
  });
  for (const type of ['keyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  }
  await test('Escape restores focus, selecting a subpage closes the drawer', async () => {
    await wait('#open-nav[aria-expanded=false]');
    check(document.activeElement === get('#open-nav'), 'focus not restored');
    await click('#open-nav');
    await click('[aria-controls=module-nav]');
    await wait('#module-nav', el => el.clientHeight > 180);
    await click('[data-page=settings]');
    await wait('#plan-form');
    check(!get('#nav-drawer').open && get('[data-page=settings][aria-current=page]'), 'drawer stayed open');
    await click('#open-nav');
  });
  await resize(1024, 640);
  await test('Switching to desktop dismisses an open drawer', async () => {
    await wait('.app > .sidebar');
    check(!get('#nav-drawer').open && document.querySelectorAll('.sidebar').length === 1, 'lost or duplicated sidebar');
    check(get('.sidebar-footer').getBoundingClientRect().bottom <= innerHeight, 'account button clipped');
  });

  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await resize(320, 680);
  await test('Reduced motion and narrow-screen routes', async () => {
    await wait('#nav-drawer .sidebar');
    await click('#open-nav');
    await click('#public-library-nav button');
    check(!get('#public-library-links').getAnimations().length, 'submenu ignores reduced motion');
    await click('[data-page=public-words]');
    await wait('.account-filters');
    check(!get('#view').getAnimations().length, 'page ignores reduced motion');
    for (const [route, selector] of [
      ['home', '#home-calendar'], ['words', '.day-grid'], ['vocabulary', '#search'], ['review', '#list-summary'],
      ['my-banks', '#personal-list'], ['gre', '#gre-sync'], ['gre/pdf', '.gre-import-form'],
      ['ielts', '.exam-navigation'], ['ielts/listening', '#gre-banks-list article'], ['ielts/writing', '#essay-prompt'],
      ['speaking', '#sp-size'], ['account-settings', '.settings-split'],
    ]) {
      await openPage(route, selector);
      check(document.documentElement.scrollWidth <= innerWidth, 'overflow on ' + route);
    }
  });
}

try {
  await connect();
  await exercise();
  await checkExamCategories();
  await checkNavigation();
} catch (error) {
  if (send) console.error(await run('document.body.innerText.slice(-700)').catch(() => ''), errors);
  throw error;
} finally {
  if (send && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: -1, method: 'Browser.close' }));
  socket?.close();
  if (await Promise.race([exited, delay(3000, null, { ref: false })]) === null) browser.kill();
  await exited;
  server.close();
  api.close();
  const target = await realpath(profile);
  if (target === profile && dirname(target) === temp) await rm(target, { recursive: true, maxRetries: 5 });
}
