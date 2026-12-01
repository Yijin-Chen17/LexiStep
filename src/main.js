import { isCorrect, makeChoices, normalizeAnswer, readVocabulary } from './vocabulary.js';
import {
  BUILTIN_ID, STORAGE_KEY, PLAN_DEFAULTS, PLAN_LIMITS, createSnapshot, dailyAllowance, dailyProgress,
  parseSnapshot, restoreProgress, settleDailyQuestion, startRound, validatePlan,
} from './study.js';
import { accountRequest, setupAccountUi } from './account-ui.js';

const view = document.querySelector('#view');
const notice = document.querySelector('#storage-notice');
const dialog = document.querySelector('#import-dialog');
const importForm = document.querySelector('#import-form');
const importError = document.querySelector('#import-error');
const fullscreen = document.querySelector('#fullscreen');
const app = document.querySelector('.app');
const deckCache = new Map();
const pageNames = { home: '首页', words: '背单词', practice: '单词练习', vocabulary: '词库', review: '错题本', settings: '学习设置' };
const pageSize = 20;
let snapshot = createSnapshot();
let lastSaved = null;
let account = null;
let accountRevision = 0;
let accountSaved = null;
let accountWanted = null;
let accountQueue = Promise.resolve(true);
let progress;
let deck;
let initialized = false;
let localChanges = false;
let currentPage = '';
let listPage = 0;
let query = '';
let composing = false;
let compositionEndedAt = -Infinity;
let roundSequence = 0;
let visibleDate = '';
let savingPlan = false;

function icon(name) {
  return `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

function announce(message) {
  document.querySelector('#announce').textContent = message;
}

function updateStorageNotice(message = '') {
  notice.hidden = !message;
  notice.textContent = message;
  document.querySelector('#storage-label').textContent = message ? '进度暂存在此页面' : account ? '进度同步至账号' : '游客进度保存在本机';
}

function persist(next = snapshot) {
  if (account) return persistAccount(next);
  try {
    const latest = localStorage.getItem(STORAGE_KEY);
    if (latest !== lastSaved) {
      updateStorageNotice('另一个窗口更新了进度。此页的改动暂存在这里，刷新可载入已保存的进度。');
      localChanges ||= next === snapshot;
      return false;
    }
    const serialized = JSON.stringify(next);
    if (serialized !== lastSaved) localStorage.setItem(STORAGE_KEY, serialized);
    lastSaved = serialized;
    localChanges = false;
    updateStorageNotice();
    return true;
  } catch {
    localChanges ||= next === snapshot;
    updateStorageNotice('浏览器无法保存进度。本页仍可练习，刷新或关闭后可能丢失本次改动。');
    return false;
  }
}

function persistAccount(next) {
  const serialized = JSON.stringify(next);
  const isCurrent = next === snapshot;
  if (isCurrent) accountWanted = serialized;
  accountQueue = accountQueue.then(async () => {
    if (isCurrent && serialized !== accountWanted) return true;
    if (serialized === accountSaved) return true;
    try {
      const result = await accountRequest('progress', { method: 'PUT', body: {
        accountId: account.id, revision: accountRevision, snapshot: JSON.parse(serialized),
      } });
      accountRevision = result.revision;
      accountSaved = serialized;
      updateStorageNotice();
      return true;
    } catch (error) {
      const stale = error.status === 401 || error.status === 409;
      updateStorageNotice(stale ? error.message : '账号进度暂未保存。请检查连接，继续操作时会重试。');
      return false;
    }
  });
  return accountQueue;
}

async function flushAccountProgress() {
  await accountQueue;
  return accountWanted === null || accountWanted === accountSaved || persistAccount(snapshot);
}

function hasStudy(data) {
  return Object.keys(data.imports).length > 0 || Object.values(data.decks).some((item) =>
    item?.offset || item?.mistakes?.length || item?.normal?.input || item?.normal?.feedback || item?.review?.results?.length);
}

function guestStudy() {
  try {
    const guest = parseSnapshot(localStorage.getItem(STORAGE_KEY));
    if (hasStudy(guest) || (guest.plan && !snapshot.plan)) return guest;
  } catch {
    // Unavailable guest data does not affect account progress.
  }
  return null;
}

function makeDeck(id, name, csv) {
  const words = readVocabulary(csv);
  return { id, name, words, eligible: words.filter((word) => word.keys.size), byId: new Map(words.map((word) => [word.id, word])) };
}

function getDeck(id) {
  const imported = snapshot.imports[id];
  if (!deckCache.has(id) && imported) deckCache.set(id, makeDeck(id, imported.name, imported.csv));
  return deckCache.get(id);
}

function activateDeck(id) {
  try {
    deck = getDeck(id);
  } catch {
    announce('已保存的词库无法读取，已载入 GRE 词库。');
  }
  deck ??= deckCache.get(BUILTIN_ID);
  if (deck.id !== id) {
    deck = deckCache.get(BUILTIN_ID);
    snapshot.practiceKind = 'normal';
  }
  snapshot.activeDeck = deck.id;
  progress = restoreProgress(snapshot.decks[deck.id], deck);
  snapshot.decks[deck.id] = progress;
  if (!progress.review) snapshot.practiceKind = 'normal';
  query = '';
  listPage = 0;
}

function navigate(page, focusAnswer = false) {
  if (savingPlan) return;
  if (location.hash !== `#${page}`) history.pushState(null, '', `#${page}`);
  updatePage(focusAnswer);
}

function updatePage(focusAnswer = false) {
  if (!initialized || savingPlan) return;
  const route = location.hash.slice(1);
  const page = Object.hasOwn(pageNames, route) ? route : 'home';
  const moveFocus = !!currentPage && page !== currentPage;
  if (page !== currentPage) {
    window.scrollTo(0, 0);
    listPage = 0;
  }
  currentPage = page;
  const inside = page !== 'home';
  const setup = inside && !snapshot.plan;
  const practice = page === 'practice' && !setup;
  if (!practice && app.classList.contains('is-practicing')) {
    document.documentElement.classList.remove('focus-layout');
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  }
  app.classList.toggle('is-practicing', practice);
  document.querySelector('#practice-exit').hidden = !practice;
  const title = setup ? '初始学习设置' : practice && snapshot.practiceKind === 'review' ? '错题练习' : pageNames[page];
  document.querySelector('#page-name').textContent = title;
  document.title = `LexiStep · ${title}`;
  document.querySelector('#module-nav').hidden = !inside || setup;
  document.querySelector('#sidebar-deck').hidden = !inside || setup;
  document.querySelector('#mobile-import').hidden = !inside || setup || practice;
  updateFullscreen();
  for (const link of document.querySelectorAll('.nav-link')) {
    if (link.dataset.page === (setup ? 'words' : page)) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  visibleDate = snapshot.plan ? dailyProgress(snapshot).date : '';
  updateSidebar();
  if (!inside) renderHome();
  else if (setup || page === 'settings') renderPlanSettings(setup);
  else if (page === 'words') renderWords();
  else if (practice) renderPractice(focusAnswer);
  else renderList(page);
  const heading = moveFocus && view.querySelector('.hub-heading h1');
  if (heading) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
}

function updateSidebar() {
  document.querySelector('#deck-title').textContent = deck.name;
  document.querySelector('#deck-count').textContent = `${deck.eligible.length.toLocaleString('zh-CN')} 个可练习词`;
  const badge = document.querySelector('#nav-review-count');
  badge.hidden = !progress.mistakes.length;
  badge.textContent = progress.mistakes.length;
}

function beginRound(kind, restart = false) {
  const round = startRound(progress, kind, deck, `${Date.now()}-${++roundSequence}`, restart, dailyAllowance(snapshot, kind));
  if (round) round.mode = snapshot.plan.mode;
  return round;
}

function rate(correct, answered) {
  return answered ? `${Math.round(100 * correct / answered)}%` : '—';
}

function renderHome() {
  view.innerHTML = `<div class="hub-page">
    <header class="hub-heading"><h1>学习空间</h1></header>
    <section class="module-entry" aria-labelledby="words-title">
      <span class="module-icon">${icon('book')}</span>
      <div class="module-entry-content">
        <h2 id="words-title">背单词</h2>
        <p>按每日计划学习新词，复习答错的单词。</p>
      </div>
      <a class="primary-button" href="#words">${snapshot.plan ? '进入背单词' : '设置学习计划'}</a>
    </section>
  </div>`;
}

function renderWords() {
  const day = dailyProgress(snapshot);
  const newLeft = dailyAllowance(snapshot, 'normal');
  const reviewLeft = dailyAllowance(snapshot, 'review');
  const pending = progress.normal && progress.normal.results.length < progress.normal.queue.length;
  const deckDone = progress.offset >= deck.eligible.length;
  view.innerHTML = `<div class="hub-page">
    <header class="hub-heading page-intro"><div><h1>背单词</h1><p>今日学习</p></div>
      <a class="outline-button" href="#settings">${icon('settings')}学习设置</a></header>
    <div class="day-grid">
      <section class="day-panel" aria-labelledby="new-label">
        <div class="day-label">${icon('book')}<h2 id="new-label">新词</h2></div>
        <p class="day-number">${day.normal} <span>/ ${snapshot.plan.newWords} 词</span></p>
        <progress aria-label="今日新词进度" max="${snapshot.plan.newWords}" value="${Math.min(day.normal, snapshot.plan.newWords)}"></progress>
        <p class="day-caption">${!newLeft ? '今日新词目标已完成' : deckDone ? '当前词库已学完' : `还可学习 ${Math.min(newLeft, deck.eligible.length - progress.offset)} 个新词`}</p>
        <button class="primary-button" type="button" data-action="${deckDone ? 'restart-dashboard' : 'study-new'}" ${newLeft ? '' : 'disabled'}>${deckDone ? '重新学习词库' : pending ? '继续新词' : '学习新词'}</button>
      </section>
      <section class="day-panel" aria-labelledby="review-label">
        <div class="day-label">${icon('review')}<h2 id="review-label">错题复习</h2></div>
        <p class="day-number">${day.review} <span>/ ${snapshot.plan.reviews} 词</span></p>
        <progress aria-label="今日错题复习进度" max="${snapshot.plan.reviews || 1}" value="${Math.min(day.review, snapshot.plan.reviews)}"></progress>
        <p class="day-caption">${!snapshot.plan.reviews ? '已关闭每日错题练习' : !reviewLeft ? '已达到今日复习上限' : progress.mistakes.length ? `${progress.mistakes.length} 个词待复习` : '暂时没有错题'}</p>
        <button class="outline-button" type="button" data-action="review" ${reviewLeft && progress.mistakes.length ? '' : 'disabled'}>复习错题</button>
      </section>
    </div>
    <section class="active-book" aria-labelledby="active-book-label"><div><h2 id="active-book-label">当前词库</h2><p id="active-book-name"></p></div>
      <a class="outline-button" href="#vocabulary">查看词库</a></section>
  </div>`;
  view.querySelector('#active-book-name').textContent = `${deck.name} · 已练习 ${progress.offset} / ${deck.eligible.length} 个词`;
}

function renderPlanSettings(first) {
  const plan = snapshot.plan ?? PLAN_DEFAULTS;
  view.innerHTML = `<div class="hub-page plan-page">
    <header class="hub-heading"><h1>${first ? '设置每日学习计划' : '学习设置'}</h1>
      <p>${first ? '设定每天要学的新词和可以复习的错题量。之后可在学习设置中调整。' : '保存后，新的每日额度立即生效。已完成的数量和当前练习会保留。'}</p></header>
    <form id="plan-form" class="plan-form">
      <div class="plan-field"><div><label for="daily-new">每日新词</label><p id="daily-new-hint">每天最多学习多少个新词，1–${PLAN_LIMITS.newWords} 个。</p></div>
        <input id="daily-new" name="newWords" type="number" value="${plan.newWords}" min="1" max="${PLAN_LIMITS.newWords}" step="1" required aria-describedby="daily-new-hint"></div>
      <div class="plan-field"><div><label for="daily-reviews">每日错题复习上限</label><p id="daily-reviews-hint">每天最多复习多少道错题，填 0 可暂停复习。</p></div>
        <input id="daily-reviews" name="reviews" type="number" value="${plan.reviews}" min="0" max="${PLAN_LIMITS.reviews}" step="1" required aria-describedby="daily-reviews-hint"></div>
      <div class="plan-field"><div><label for="default-mode">默认答题方式</label><p id="default-mode-hint">开始新一轮时使用。作答前仍可在练习中切换。</p></div>
        <select id="default-mode" name="mode" aria-describedby="default-mode-hint"><option value="text">中文输入</option><option value="choice">选择释义</option></select></div>
      <p class="plan-time" id="plan-time"></p>
      <p id="plan-error" class="answer-error" role="alert"></p>
      <div class="plan-actions"><a class="text-button" href="#${first ? 'home' : 'words'}">${first ? '返回首页' : '取消'}</a>
        <button class="primary-button" type="submit">${first ? '保存并进入背单词' : '保存设置'}</button></div>
    </form>
  </div>`;
  const timeZone = snapshot.plan?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  view.querySelector('#plan-time').textContent = `每天 00:00 重置额度 · ${timeZone}`;
  const form = view.querySelector('#plan-form');
  form.elements.mode.value = plan.mode;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    if (submit.disabled) return;
    const nextPlan = validatePlan({ newWords: form.elements.newWords.valueAsNumber, reviews: form.elements.reviews.valueAsNumber,
      mode: form.elements.mode.value, timeZone });
    const error = form.querySelector('#plan-error');
    if (!nextPlan) {
      error.textContent = '请填写有效的每日新词数和复习上限。';
      return;
    }
    submit.disabled = true;
    savingPlan = true;
    const next = { ...snapshot, plan: nextPlan };
    const saved = await persist(next);
    savingPlan = false;
    if (!saved) {
      error.textContent = '未能保存学习设置，请检查存储或连接后重试。';
      submit.disabled = false;
      return;
    }
    snapshot = next;
    if (account) accountWanted = accountSaved;
    if (form.isConnected) {
      navigate('words');
      const heading = view.querySelector('.hub-heading h1');
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    else updatePage();
    announce('学习设置已保存。');
  });
}

function renderPractice(focusAnswer = false) {
  const kind = snapshot.practiceKind;
  const allowance = dailyAllowance(snapshot, kind);
  const day = dailyProgress(snapshot);
  visibleDate = day.date;
  let round = progress[kind];
  if (!round) {
    round = beginRound(kind);
    if (round && (!account || accountSaved !== null)) persist();
  }
  composing = false;
  const word = allowance && round && deck.byId.get(round.queue[round.results.length]);
  if (word && round.mode === 'choice' && round.choices === null) {
    round.choices = makeChoices(word, deck.eligible);
    persist();
  }
  const answered = round?.results.length ?? 0;
  const correct = round?.results.filter(Boolean).length ?? 0;
  const total = round?.queue.length ?? 0;
  const usingChoices = !!word && round.mode === 'choice' && round.choices?.length > 0;
  const feedback = round?.feedback;

  view.innerHTML = `<div class="practice-page">
    ${word ? renderExercise(round, usingChoices) + renderPracticeOptions(round, kind, day, correct) : renderCompletion(kind, answered, correct, allowance)}
  </div>`;
  if (!word) {
    if (focusAnswer) view.querySelector('#completion-title')?.focus();
    return;
  }

  const title = view.querySelector('#word');
  title.textContent = word.term;
  title.style.setProperty('--word-size', `${Math.min(8, 110 / Math.max(1, word.term.length))}vw`);
  const input = view.querySelector('#answer');
  if (input) {
    input.value = round.input;
    input.addEventListener('input', () => {
      round.input = input.value;
      view.querySelector('#answer-error').textContent = '';
      input.removeAttribute('aria-invalid');
      persist();
    });
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => {
      composing = false;
      compositionEndedAt = performance.now();
    });
    view.querySelector('#answer-form').addEventListener('submit', (event) => {
      event.preventDefault();
      if (composing) return;
      if (!normalizeAnswer(input.value)) {
        view.querySelector('#answer-error').textContent = '请输入中文释义。';
        input.setAttribute('aria-invalid', 'true');
        input.focus({ preventScroll: true });
        return;
      }
      round.input = input.value;
      showFeedback(round, 'text', isCorrect(round.input, word));
    });
  }
  if (usingChoices) {
    view.querySelectorAll('[data-choice]').forEach((button, index) => {
      button.querySelector('.choice-label').textContent = round.choices[index].label;
    });
  }
  if (feedback) fillFeedback(round, word);
  if (focusAnswer) focusPractice();
}

function renderPracticeOptions(round, kind, day, correct) {
  const answered = round.results.length;
  const review = kind === 'review';
  const canSpeak = 'speechSynthesis' in window;
  return `<footer class="practice-footer"><details class="practice-options">
    <summary>练习选项</summary>
    <div class="practice-options-panel">
      <dl class="practice-stats">
        <div><dt>${review ? '错题练习' : '本轮进度'}</dt><dd>${answered + 1} / ${round.queue.length}</dd></div>
        <div><dt>${review ? '今日复习' : '今日新词'}</dt><dd>${day[kind]} / ${review ? snapshot.plan.reviews : snapshot.plan.newWords}</dd></div>
        <div><dt>正确率</dt><dd>${rate(correct, answered)}</dd></div>
      </dl>
      ${round.feedback ? '' : `<div class="practice-option-actions" role="group" aria-label="答题方式">
        <button type="button" data-mode="text" aria-pressed="${round.mode === 'text'}">${icon('practice')}中文输入</button>
        <button type="button" data-mode="choice" aria-pressed="${round.mode === 'choice'}">${icon('grid')}选择释义</button>
      </div>`}
      ${!round.feedback || canSpeak ? `<div class="practice-option-actions">
        ${canSpeak ? `<button type="button" data-action="speak">${icon('volume')}播放发音</button>` : ''}
        ${round.feedback ? '' : `<button type="button" data-action="show">${icon('eye')}查看答案</button>`}
      </div>` : ''}
    </div>
  </details></footer>`;
}

function renderExercise(round, usingChoices) {
  const feedback = round.feedback;
  const form = `<form id="answer-form" novalidate>
    ${round.mode === 'choice' ? '<p class="mode-note">当前词库的可区分释义较少，本题使用中文输入。</p>' : ''}
    <label class="sr-only" for="answer">输入中文释义</label>
    <div class="answer-line"><input id="answer" type="text" placeholder="输入中文释义" autocomplete="off" spellcheck="false" aria-describedby="answer-error">
    <button type="submit" class="answer-submit" aria-label="检查答案" title="检查答案（Enter）"><span aria-hidden="true">↵</span></button></div>
    <p class="answer-error" id="answer-error" aria-live="polite"></p>
  </form>`;
  return `<div class="exercise">
    <h1 class="word" id="word" lang="en" tabindex="-1"></h1>
    <div class="answer-panel">
      ${usingChoices ? renderChoices(round) : feedback ? '' : form}
      ${feedback ? renderFeedback(feedback) : ''}
    </div>
  </div>`;
}

function renderChoices({ choices, feedback }) {
  return `<p class="field-label" id="choices-label">选择对应的中文释义</p><ol class="choice-list" aria-labelledby="choices-label">${choices.map((choice, index) => {
    const marked = feedback && (choice.correct || index === feedback.selected);
    const cssClass = marked ? (choice.correct ? ' is-correct' : ' is-wrong') : '';
    const label = marked ? `<span class="choice-status">${choice.correct ? '正确答案' : '你的选择'}</span>` : '';
    return `<li><button type="button" class="choice${cssClass}" data-choice="${index}"${feedback ? ' disabled' : ''}>
      <span class="choice-key">${index + 1}</span><span class="choice-label"></span>${label}</button></li>`;
  }).join('')}</ol>`;
}

function renderFeedback(feedback) {
  const automaticLabel = feedback.source === 'text'
    ? (feedback.automatic ? '匹配词库释义' : '未匹配词库释义')
    : (feedback.source === 'shown' ? '已查看答案' : (feedback.automatic ? '选择正确' : '选择有误'));
  const effective = feedback.manual ?? feedback.automatic;
  const status = feedback.source === 'shown' ? 'is-shown' : feedback.automatic ? '' : 'is-wrong';
  return `<section class="feedback ${status}" aria-labelledby="feedback-title">
    <h3 class="feedback-title" id="feedback-title">${icon(feedback.source === 'shown' ? 'eye' : feedback.automatic ? 'check' : 'close')}${automaticLabel}</h3>
    <p class="submitted-answer" id="submitted-answer" hidden></p>
    <p class="definition-heading">词库释义</p><div class="definition" id="definition"></div>
    <div class="feedback-actions">
      ${feedback.source === 'text' ? `<div class="judge" role="group" aria-label="人工判断">
        <p>本题判定 <strong>${effective ? '正确' : '错误'}</strong>${feedback.manual === null ? ' · 自动' : ' · 人工'}</p>
        <div class="judge-buttons"><button type="button" class="outline-button" data-judge="true" aria-pressed="${feedback.manual === true}">算对</button>
        <button type="button" class="outline-button" data-judge="false" aria-pressed="${feedback.manual === false}">算错</button></div>
      </div>` : ''}
      <button type="button" class="primary-button" data-action="next">下一题</button>
    </div>
  </section>`;
}

function fillFeedback(round, word) {
  const element = view.querySelector('#submitted-answer');
  const answer = round.feedback.source === 'text' ? round.input : round.choices?.[round.feedback.selected]?.label;
  if (answer) {
    element.hidden = false;
    element.textContent = `你的答案 ${answer}`;
  }
  view.querySelector('#definition').append(...definitionLines(word));
}

function definitionLines(word) {
  return (word.lines.length ? word.lines : ['缺少释义']).map((line) => {
    const element = document.createElement('p');
    element.textContent = line;
    if (!word.keys.size) element.className = 'table-note';
    return element;
  });
}

function renderCompletion(kind, answered, correct, allowance) {
  const done = kind === 'normal' && progress.offset >= deck.eligible.length;
  const limitReached = !allowance;
  const headline = limitReached ? (kind === 'normal' ? '今日新词目标已完成' : snapshot.plan.reviews ? '已达到今日复习上限' : '每日错题复习已暂停')
    : done ? '全库练习完成' : '本轮练习完成';
  return `<div class="exercise completion">
    <span class="completion-icon">${icon('check')}</span>
    <h1 id="completion-title" tabindex="-1">${headline}</h1>
    ${answered ? `<p>本轮已答 ${answered} 题 · 答对 ${correct} 题 · 答错 ${answered - correct} 题 · 正确率 ${rate(correct, answered)}</p>` : ''}
    <div class="answer-actions">
      ${limitReached ? '<a class="primary-button" href="#words">返回背单词</a>' : kind === 'normal' ? `<button class="primary-button" type="button" data-action="${done ? 'restart' : 'continue'}">${done ? '重新练习词库' : '开始下一轮'}</button>` : '<a class="primary-button" href="#words">返回背单词</a>'}
      <a class="outline-button" href="#${limitReached ? 'settings' : 'review'}">${limitReached ? '学习设置' : '查看错题本'}</a>
    </div>
  </div>`;
}

function focusPractice() {
  const target = view.querySelector('#answer, [data-action="next"], [data-choice]:not(:disabled)') ?? view.querySelector('#word');
  target?.focus();
}

function showFeedback(round, source, automatic, selected = null) {
  if (!round || round.feedback) return;
  round.feedback = { source, automatic, manual: null, selected };
  persist();
  renderPractice(true);
  announce(view.querySelector('#feedback-title').textContent);
}

function selectChoice(index) {
  const round = progress[snapshot.practiceKind];
  const choice = view.querySelector(`[data-choice="${index}"]:not(:disabled)`);
  if (choice && round?.choices?.[index]) showFeedback(round, 'choice', round.choices[index].correct, index);
}

function renderList(page) {
  const review = page === 'review';
  const pending = progress.review && progress.review.results.length < progress.review.queue.length;
  const canReview = !review || dailyAllowance(snapshot, 'review') > 0;
  view.innerHTML = `<div class="list-page">
    <div class="page-intro"><div><h1>${review ? '错题本' : '词库'}</h1><p class="page-subtitle" id="list-summary"></p></div>
      ${review ? `<button class="primary-button" type="button" data-action="review" ${canReview && (pending || progress.mistakes.length) ? '' : 'disabled'}>${!canReview ? snapshot.plan.reviews ? '已达到今日复习上限' : '已暂停每日错题复习' : pending ? '继续错题练习' : '开始错题练习'}</button>` : '<button class="outline-button" type="button" data-action="import">导入词库</button>'}
    </div>
    <div class="list-controls">
      <label class="control search-control"><span class="field-label">搜索${review ? '错题' : '词库'}</span><span class="search-input">${icon('search')}<input id="search" type="search" placeholder="输入英文或中文"></span></label>
      ${review ? '' : '<label class="control"><span class="field-label">当前词库</span><select id="deck-select"></select></label>'}
    </div>
    <div id="list-results"></div>
  </div>`;
  view.querySelector('#list-summary').textContent = review
    ? `${deck.name} · ${progress.mistakes.length} 个词待复习`
    : `${deck.words.length.toLocaleString('zh-CN')} 个词 · ${deck.eligible.length.toLocaleString('zh-CN')} 个可练习`;
  const search = view.querySelector('#search');
  search.value = query;
  search.addEventListener('input', () => {
    query = search.value;
    listPage = 0;
    renderRows();
  });
  const selector = view.querySelector('#deck-select');
  if (selector) {
    selector.append(new Option('GRE 词库（内置）', BUILTIN_ID));
    for (const [id, imported] of Object.entries(snapshot.imports)) selector.append(new Option(imported.name, id));
    selector.value = deck.id;
    selector.addEventListener('change', () => {
      snapshot.practiceKind = 'normal';
      activateDeck(selector.value);
      persist();
      updatePage();
      view.querySelector('#deck-select')?.focus({ preventScroll: true });
    });
  }
  renderRows();
}

function renderRows() {
  const review = currentPage === 'review';
  const byMistake = new Map(progress.mistakes.map((item) => [item.id, item]));
  const source = review
    ? [...progress.mistakes].sort((first, second) => second.lastAt - first.lastAt).map((item) => deck.byId.get(item.id))
    : deck.words;
  const searchTerm = query.trim().normalize('NFKC').toLowerCase();
  const items = source.filter((word) => word.id.includes(searchTerm) || word.lines.some((line) => line.normalize('NFKC').toLowerCase().includes(searchTerm)));
  const results = view.querySelector('#list-results');
  if (!items.length) {
    results.innerHTML = `<p class="empty-state" role="status">${review && !source.length ? '暂时没有待复习的单词。' : '没有找到匹配的单词。'}</p>
      ${review && !source.length ? '<a class="outline-button empty-link" href="#practice">返回练习</a>' : ''}`;
    return;
  }
  const pages = Math.ceil(items.length / pageSize);
  listPage = Math.max(0, Math.min(listPage, pages - 1));
  const first = listPage * pageSize;
  results.innerHTML = `<table class="word-table"><thead><tr><th scope="col">英文</th><th scope="col">中文释义</th>${review ? '<th scope="col">答错次数</th>' : ''}</tr></thead><tbody></tbody></table>
    <footer class="list-footer"><span role="status">第 ${first + 1}–${Math.min(first + pageSize, items.length)} 个，共 ${items.length} 个</span>
      <div class="pagination" aria-label="词库分页"><button class="outline-button" type="button" data-action="previous" ${listPage === 0 ? 'disabled' : ''}>上一页</button>
      <button class="outline-button" type="button" data-action="more" ${listPage === pages - 1 ? 'disabled' : ''}>下一页</button></div></footer>`;
  const body = results.querySelector('tbody');
  for (const word of items.slice(first, first + pageSize)) {
    const row = body.insertRow();
    const term = row.insertCell();
    term.textContent = word.term;
    term.className = 'table-term';
    term.lang = 'en';
    const definition = document.createElement('div');
    definition.className = 'definition';
    definition.append(...definitionLines(word));
    row.insertCell().append(definition);
    if (review) row.insertCell().textContent = byMistake.get(word.id).count;
  }
}

function changeMode(mode) {
  const round = progress[snapshot.practiceKind];
  if (!round || round.feedback) return;
  if (round.mode === mode) {
    view.querySelector('.practice-options').open = false;
    focusPractice();
    return;
  }
  round.mode = mode;
  persist();
  renderPractice(true);
}

function moveToNext() {
  const kind = snapshot.practiceKind;
  const round = progress[kind];
  if (!round || !settleDailyQuestion(snapshot, progress, kind, round.id, round.results.length)) return;
  persist();
  updateSidebar();
  renderPractice(true);
}

function openImport() {
  if (!initialized || savingPlan || dialog.open) return;
  importForm.reset();
  importError.textContent = '';
  dialog.showModal();
}

function fullScreenActive() {
  return !!document.fullscreenElement || document.documentElement.classList.contains('focus-layout');
}

function updateFullscreen() {
  const active = fullScreenActive();
  fullscreen.hidden = !active && !app.classList.contains('is-practicing');
  fullscreen.setAttribute('aria-pressed', String(active));
  const label = active ? '退出全屏' : '全屏';
  fullscreen.setAttribute('aria-label', label);
  fullscreen.title = label;
  fullscreen.innerHTML = `${icon(active ? 'contract' : 'expand')}<span>${label}</span>`;
}

fullscreen.addEventListener('click', async () => {
  const root = document.documentElement;
  if (document.fullscreenElement) {
    await document.exitFullscreen();
  } else if (root.classList.contains('focus-layout')) {
    root.classList.remove('focus-layout');
  } else {
    try {
      await root.requestFullscreen();
    } catch {
      root.classList.add('focus-layout');
    }
  }
  updateFullscreen();
  if (currentPage === 'practice' && !dialog.open) focusPractice();
});

document.addEventListener('fullscreenchange', () => {
  updateFullscreen();
  if (currentPage === 'practice' && !dialog.open && document.activeElement === document.body) focusPractice();
});

const actions = {
  show: () => showFeedback(progress[snapshot.practiceKind], 'shown', false),
  next: moveToNext,
  speak: () => {
    const word = view.querySelector('#word')?.textContent;
    if (!word) return;
    const speech = new SpeechSynthesisUtterance(word);
    speech.lang = 'en-US';
    speechSynthesis.cancel();
    speechSynthesis.speak(speech);
    view.querySelector('.practice-options').open = false;
    focusPractice();
  },
  continue: () => {
    beginRound('normal');
    persist();
    renderPractice(true);
  },
  restart: () => {
    beginRound('normal', true);
    persist();
    renderPractice(true);
  },
  normal: () => {
    if (!snapshot.plan) return navigate('words');
    snapshot.practiceKind = 'normal';
    persist();
    navigate('practice', true);
  },
  'study-new': () => {
    if (!dailyAllowance(snapshot, 'normal')) return updatePage();
    if (progress.normal && progress.normal.results.length === progress.normal.queue.length) beginRound('normal');
    actions.normal();
  },
  'restart-dashboard': () => {
    if (!beginRound('normal', true)) return updatePage();
    actions.normal();
  },
  review: () => {
    if (!dailyAllowance(snapshot, 'review')) return updatePage();
    const round = progress.review;
    if ((!round || round.results.length === round.queue.length) && !beginRound('review')) return;
    snapshot.practiceKind = 'review';
    persist();
    navigate('practice', true);
  },
  import: openImport,
  previous: () => turnListPage(-1),
  more: () => turnListPage(1),
};

function turnListPage(direction) {
  listPage += direction;
  renderRows();
  const action = direction > 0 ? 'more' : 'previous';
  const target = view.querySelector(`[data-action="${action}"]:not(:disabled)`) ?? view.querySelector('.pagination button:not(:disabled)');
  target?.focus();
}

view.addEventListener('click', (event) => {
  const control = event.target.closest('button');
  if (!control || event.detail > 1) return;
  const { mode, choice, judge, action } = control.dataset;
  if (mode) changeMode(mode);
  else if (choice !== undefined) selectChoice(Number(choice));
  else if (judge !== undefined) {
    const feedback = progress[snapshot.practiceKind]?.feedback;
    if (feedback?.source !== 'text') return;
    feedback.manual = judge === 'true';
    persist();
    renderPractice(true);
    announce(`本题已人工判定为${feedback.manual ? '正确' : '错误'}。`);
  } else if (Object.hasOwn(actions, action)) actions[action]();
});

document.addEventListener('keydown', (event) => {
  if (document.querySelector('dialog[open]')) return;
  const options = view.querySelector('.practice-options[open]');
  if (event.key === 'Escape' && options && !event.isComposing && !composing) {
    event.preventDefault();
    options.open = false;
    options.querySelector('summary').focus();
    return;
  }
  if (event.key === 'Escape' && document.documentElement.classList.contains('focus-layout')) {
    document.documentElement.classList.remove('focus-layout');
    updateFullscreen();
    if (currentPage === 'practice') focusPractice();
  }
  if (currentPage !== 'practice' || !progress || event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented) return;
  if (event.isComposing || composing) return;
  if (event.key === 'Enter' && (event.keyCode === 229 || event.repeat || performance.now() - compositionEndedAt < 35)) {
    event.preventDefault();
    return;
  }
  if (event.target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
  if (!options && /^[1-4]$/.test(event.key) && !event.repeat && view.querySelector('[data-choice]:not(:disabled)')) {
    event.preventDefault();
    selectChoice(Number(event.key) - 1);
  }
  if (event.key === 'Enter' && !event.target.closest?.('button, a, summary')) {
    const next = view.querySelector('[data-action="next"]');
    if (next) { event.preventDefault(); moveToNext(); }
  }
});

document.addEventListener('click', (event) => {
  const options = view.querySelector('.practice-options[open]');
  if (options && !options.contains(event.target)) options.open = false;
  if (savingPlan && event.target.closest('a[href^="#"]')) {
    event.preventDefault();
    return;
  }
  const link = event.target.closest('a[href="#practice"]');
  if (!link || !initialized || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  actions.normal();
});

window.addEventListener('hashchange', () => updatePage(location.hash === '#practice'));

function refreshDailyView() {
  if (snapshot.plan && ['words', 'practice', 'review'].includes(currentPage) && !composing &&
      !document.querySelector('dialog[open]') && dailyProgress(snapshot).date !== visibleDate) updatePage();
}

window.addEventListener('focus', refreshDailyView);
window.setInterval(refreshDailyView, 30_000);

window.addEventListener('storage', (event) => {
  if (account || (event.key !== STORAGE_KEY && event.key !== null) || !initialized) return;
  if (localChanges) return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === lastSaved) return;
    snapshot = parseSnapshot(raw);
    lastSaved = raw;
    activateDeck(snapshot.activeDeck);
    updateStorageNotice();
    updatePage();
    announce('已同步另一窗口保存的进度。');
  } catch {
    updateStorageNotice('另一窗口的进度无法读取，本页可继续练习。');
  }
});

for (const id of ['import-button', 'mobile-import']) document.getElementById(id).addEventListener('click', openImport);
document.querySelector('#close-import').addEventListener('click', () => {
  if (!importForm.querySelector('[type="submit"]').disabled) dialog.close();
});
dialog.addEventListener('cancel', (event) => {
  if (importForm.querySelector('[type="submit"]').disabled) event.preventDefault();
});
importForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = document.querySelector('#import-file');
  const file = input.files[0];
  const submit = importForm.querySelector('[type="submit"]');
  if (!file || submit.disabled) return;
  submit.disabled = true;
  importError.textContent = '';
  try {
    const bytes = await file.arrayBuffer();
    const csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(csv));
    const id = `csv-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
    const name = snapshot.imports[id]?.name ?? (file.name.replace(/\.csv$/i, '').trim() || '导入词库');
    const imported = makeDeck(id, name, csv);
    if (!dialog.open || input.files[0] !== file) return;
    const next = { ...snapshot, activeDeck: id, practiceKind: 'normal', imports: { ...snapshot.imports, [id]: { name, csv } } };
    if (!await persist(next)) {
      importError.textContent = '无法保存新词库，请检查浏览器存储是否可用。';
      return;
    }
    snapshot = next;
    if (account) accountWanted = accountSaved;
    deckCache.set(id, imported);
    activateDeck(id);
    dialog.close();
    navigate('practice', true);
    announce(`已导入 ${imported.eligible.length} 个可练习词。`);
  } catch (error) {
    if (dialog.open && input.files[0] === file) {
      importError.textContent = error instanceof TypeError ? '无法读取文件，请选择 UTF-8 编码的 CSV。' : error.message;
    }
  } finally {
    submit.disabled = false;
  }
});

async function initialize() {
  const session = accountRequest('auth/me').catch(() => null);
  try {
    const response = await fetch(new URL('../gre-words1300.csv', import.meta.url));
    if (!response.ok) throw new Error('词库文件无法读取');
    deckCache.set(BUILTIN_ID, makeDeck(BUILTIN_ID, 'GRE 词库', await response.text()));
  } catch {
    view.innerHTML = '<div class="loading" role="alert"><p>无法载入 GRE 词库。请确认 CSV 在项目根目录，并通过本地服务打开 LexiStep。</p><button class="outline-button" type="button" id="retry-load">重试</button></div>';
    view.querySelector('#retry-load').addEventListener('click', () => location.reload());
    return;
  }
  const initial = await session;
  account = initial?.user ?? null;
  updateStorageNotice();
  if (account) {
    accountRevision = initial.revision;
    accountSaved = initial.snapshot ? JSON.stringify(initial.snapshot) : null;
    snapshot = parseSnapshot(accountSaved);
    window.addEventListener('beforeunload', (event) => {
      if (accountWanted === null || accountWanted === accountSaved) return;
      event.preventDefault();
      event.returnValue = true;
    });
    window.addEventListener('online', () => { void flushAccountProgress(); });
  } else {
    try {
      lastSaved = localStorage.getItem(STORAGE_KEY);
      snapshot = parseSnapshot(lastSaved);
    } catch {
      updateStorageNotice('无法读取已保存的进度，本页从当前词库开始练习。');
    }
  }
  activateDeck(snapshot.activeDeck);
  initialized = true;
  updatePage(!location.hash || location.hash === '#practice');
  if (!initial) {
    document.querySelector('#account-button').title = '账号服务暂时不可用，刷新页面重试';
    return;
  }
  setupAccountUi({
    initial,
    flushProgress: flushAccountProgress,
    canMigrate: () => !hasStudy(snapshot) && !!guestStudy(),
    async migrate() {
      const guest = !hasStudy(snapshot) && guestStudy();
      if (!guest) return false;
      const next = { ...guest, plan: snapshot.plan ?? guest.plan,
        daily: snapshot.plan && snapshot.plan.timeZone !== guest.plan?.timeZone ? snapshot.daily : guest.daily };
      if (!await persistAccount(next)) return false;
      snapshot = next;
      accountWanted = accountSaved;
      activateDeck(snapshot.activeDeck);
      updatePage();
      return true;
    },
  });
}

initialize();
