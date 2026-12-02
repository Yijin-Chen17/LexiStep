import { isCorrect, makeChoices, normalizeAnswer, personalMeaning, readVocabulary } from '../vocabulary/vocabulary.ts';
import { BUILTIN_ID, STORAGE_KEY, PLAN_DEFAULTS, PLAN_LIMITS, createSnapshot, parseSnapshot, validatePlan } from '../../../shared/study-snapshot.ts';
import {
  beginLearning, dailyAllowance, dailyProgress, initializeReviewHistory, learningAllowance, newPrompt, pruneReviewRound,
  refillLearning, restoreProgress, settleDailyQuestion, settleLearning, startRound, wordForPractice,
} from '../vocabulary/study.ts';
import { accountRequest, AccountRequestError, setupAccountUi } from './account-ui.ts';
import { dueReviews, recallEstimate, reviewLoad, studyDay } from '../vocabulary/review.ts';
import { rememberWord, selectLearningWord } from '../vocabulary/learning.ts';
import { openDailyQuiz, settleQuiz } from '../vocabulary/quiz.ts';
import { greRouteInfo, mountGre } from '../gre/page.ts';
import { greStorage } from '../gre/storage.ts';

import type { AnswerMode, StudySnapshot } from '../../../shared/study-snapshot.ts';
import { errorMessage, isRecord } from '../../../shared/validation.ts';
import type { StudyRound, VocabularyProgress, WordFeedback } from '../vocabulary/study.ts';
import type { VocabularyDeck, VocabularyWord } from '../vocabulary/vocabulary.ts';
import type { AccountUser } from './account-ui.ts';
import { element } from '../dom.ts';

function hasKey<T extends object>(value: T, key: string | undefined): key is Extract<keyof T, string> {
  return key !== undefined && Object.hasOwn(value, key);
}

const view = element(document, '#view');
const notice = element(document, '#storage-notice');
const dialog = element<HTMLDialogElement>(document, '#import-dialog');
const importForm = element<HTMLFormElement>(document, '#import-form');
const importError = element(document, '#import-error');
const fullscreen = element<HTMLButtonElement>(document, '#fullscreen');
const app = element(document, '.app');
const practiceExit = element<HTMLAnchorElement>(document, '#practice-exit');
const deckCache = new Map<string, VocabularyDeck>();
const pageNames = { home: '首页', words: '背单词', practice: '单词学习', quiz: '今日检测', vocabulary: '词库', review: '错题本', settings: '学习设置', 'account-settings': '设置与偏好', 'admin-users': '用户管理', 'admin-books': '公共资料管理', library: '公共资料库', 'my-words': '我的单词本', 'my-banks': '我的题库', 'public-words': '公共单词本', 'public-banks': '公共题库' };
const pageSize = 20;
let snapshot = createSnapshot();
let lastSaved: string | null = null;
let account: AccountUser | null = null;
let accountUi: ReturnType<typeof setupAccountUi> | undefined;
let accountRevision = 0;
let accountSaved: string | null = null;
let accountWanted: string | null = null;
let accountQueue = Promise.resolve(true);
let progress: VocabularyProgress;
let deck: VocabularyDeck;
let initialized = false;
let localChanges = false;
let currentPage = '';
let activeRoute = location.hash.slice(1) || (typeof history.state?.route === 'string' ? history.state.route : 'home');
history.replaceState({ route: activeRoute }, '', location.pathname + location.search);
let listPage = 0;
let query = '';
let composing = false;
let compositionEndedAt = -Infinity;
let roundSequence = 0;
let visibleDate = '';
let savingPlan = false;
let greMount: AbortController | undefined;
let greRoute = '';
let learningTimer: number | undefined;
let quizRound: StudyRound | null = null;
type WordFlow = 'learn' | 'review' | 'quiz';

function icon(name: string) {
  return `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

function announce(message: string | null) {
  element(document, '#announce').textContent = message;
}

function updateStorageNotice(message = '') {
  notice.hidden = !message;
  notice.textContent = message;
  element(document, '#storage-label').textContent = message ? '进度暂存在此页面' : account ? '进度同步至账号' : '游客进度保存在本机';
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

function persistAccount(next: StudySnapshot) {
  if (!account) return Promise.resolve(false);
  const accountId = account.id;
  const serialized = JSON.stringify(next);
  const isCurrent = next === snapshot;
  if (isCurrent) accountWanted = serialized;
  accountQueue = accountQueue.then(async () => {
    if (isCurrent && serialized !== accountWanted) return true;
    if (serialized === accountSaved) return true;
    try {
      const result = await accountRequest('progress', { method: 'PUT', body: {
        accountId, revision: accountRevision, snapshot: JSON.parse(serialized),
      } });
      accountRevision = result.revision;
      accountSaved = serialized;
      updateStorageNotice();
      return true;
    } catch (error) {
      const stale = error instanceof AccountRequestError && (error.status === 401 || error.status === 409);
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

function hasStudy(data: StudySnapshot) {
  return Object.keys(data.imports).length > 0 || Object.values(data.decks).some((item) => isRecord(item) && (
    item.offset || isRecord(item.learning) || isRecord(item.learnedToday) ||
    (isRecord(item.meanings) && Object.keys(item.meanings).length) || (Array.isArray(item.mistakes) && item.mistakes.length) ||
    (isRecord(item.normal) && (item.normal.input || item.normal.feedback)) ||
    (isRecord(item.review) && Array.isArray(item.review.results) && item.review.results.length)
  ));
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

function makeDeck(id: string, name: string, csv: string): VocabularyDeck {
  const words = readVocabulary(csv);
  return { id, name, words, eligible: words.filter((word) => word.keys.size), byId: new Map(words.map((word) => [word.id, word])) };
}

async function vocabularyId(csv: string) {
  if (!globalThis.crypto?.subtle) return `csv-${(await accountRequest('shared/digest', { method: 'POST', body: { csv } })).digest}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(csv));
  return `csv-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

function getDeck(id: string) {
  const imported = snapshot.imports[id];
  if (!deckCache.has(id) && imported) deckCache.set(id, makeDeck(id, imported.name, imported.csv));
  return deckCache.get(id);
}

function activateDeck(id: string) {
  let selected: VocabularyDeck | undefined;
  try {
    selected = getDeck(id);
  } catch {
    announce('已保存的词库无法读取，已载入 GRE 词库。');
  }
  const fallback = deckCache.get(BUILTIN_ID);
  if (!fallback) throw new Error('内置词库尚未载入。');
  deck = selected ?? fallback;
  if (deck.id !== id) snapshot.practiceKind = 'normal';
  snapshot.activeDeck = deck.id;
  progress = restoreProgress(snapshot.decks[deck.id], deck);
  snapshot.decks[deck.id] = progress;
  if (!progress.review) snapshot.practiceKind = 'normal';
  query = '';
  listPage = 0;
}

function prepareReviewHistory() {
  let changed = false;
  const now = Date.now();
  for (const [id, saved] of Object.entries(snapshot.decks)) {
    if (!isRecord(saved) || Array.isArray(saved.memory)) continue;
    let sourceDeck;
    try {
      sourceDeck = getDeck(id);
    } catch {
      continue;
    }
    if (!sourceDeck) continue;
    const entry = id === deck.id ? progress : restoreProgress(saved, sourceDeck);
    snapshot.decks[id] = entry;
    changed = initializeReviewHistory(snapshot, entry, sourceDeck, now) || changed;
  }
  if (changed) persist();
}

function nextReviewDeck(today: number) {
  const current = dueReviews(progress, today)[0];
  let selected = current ? deck.id : null;
  let lowestRecall = current ? recallEstimate(current, today) : Infinity;
  for (const [id, entry] of Object.entries(snapshot.decks)) {
    if (id === deck.id) continue;
    const first = dueReviews(entry, today)[0];
    if (!first) continue;
    const recall = recallEstimate(first, today);
    if (recall < lowestRecall) {
      lowestRecall = recall;
      selected = id;
    }
  }
  return selected;
}

function navigate(page: string, focusAnswer = false) {
  if (savingPlan) return;
  if (activeRoute !== page) history.pushState({ route: page }, '', location.pathname + location.search);
  activeRoute = page;
  updatePage(focusAnswer);
}

function updatePage(focusAnswer = false) {
  if (!initialized || savingPlan) return;
  window.clearTimeout(learningTimer);
  const route = activeRoute;
  const gre = greRouteInfo(route);
  if (gre && greRoute === route && greMount && !greMount.signal.aborted) return;
  greMount?.abort();
  greMount = undefined;
  greRoute = gre ? route : '';
  const localPage = hasKey(pageNames, route) ? route : 'home';
  const page = gre ? 'gre' : localPage;
  const moveFocus = !!currentPage && page !== currentPage;
  if (gre || page !== currentPage) {
    window.scrollTo(0, 0);
    listPage = 0;
  }
  currentPage = page;
  const accountPage = page === 'account-settings' || page === 'admin-users' || page === 'admin-books' || page === 'library' || page === 'public-words' || page === 'public-banks';
  const personalLibrary = page === 'my-words' || page === 'my-banks';
  buttonAccountActive(page === 'account-settings');
  const inside = page !== 'home' && !gre && !accountPage && !personalLibrary;
  const setup = inside && !snapshot.plan;
  const practice = (page === 'practice' || page === 'quiz') && !setup;
  const focused = practice || !!gre?.practice;
  if (!focused && app.classList.contains('is-practicing')) {
    document.documentElement.classList.remove('focus-layout');
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  }
  app.classList.toggle('is-practicing', focused);
  practiceExit.hidden = !focused;
  practiceExit.href = gre?.back ?? '#words';
  if (snapshot.plan) prepareReviewHistory();
  const title = gre ? 'GRE 刷题' : setup ? '初始学习设置' : page === 'practice' && snapshot.practiceKind === 'review' ? '复习' : pageNames[localPage];
  element(document, '#page-name').textContent = title;
  document.title = `LexiStep · ${title}`;
  element(document, '#module-nav').hidden = !inside || setup;
  element(document, '#sidebar-deck').hidden = !inside || setup;
  element(document, '#mobile-import').hidden = !inside || setup || practice;
  if (page === 'my-words' || page === 'my-banks') element<HTMLDetailsElement>(document, '#my-library-nav').open = true;
  if (page === 'public-words' || page === 'public-banks') element<HTMLDetailsElement>(document, '#public-library-nav').open = true;
  updateFullscreen();
  for (const link of document.querySelectorAll<HTMLAnchorElement>('.nav-link')) {
    if (link.dataset.page === (setup ? 'words' : page)) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  visibleDate = snapshot.plan ? dailyProgress(snapshot).date : '';
  if (gre) {
    const { signal } = greMount = new AbortController();
    view.innerHTML = '<p class="loading" role="status">正在打开 GRE 刷题…</p>';
    void mountGre(view, route, { accountId: account?.id, navigate, signal }).catch((error) => {
      if (signal.aborted) return;
      view.innerHTML = '<div class="loading" role="alert"><p></p><a class="outline-button" href="#gre">返回 GRE 题库</a></div>';
      element(view, 'p').textContent = errorMessage(error);
    });
    return;
  }
  updateSidebar();
  if (personalLibrary) { void renderPersonalLibrary(page); return; }
  if (accountPage) { accountUi?.openPage(page, view); return; }
  if (!inside) renderHome();
  else if (setup || page === 'settings') renderPlanSettings(setup);
  else if (page === 'words') renderWords();
  else if (practice) renderPractice(focusAnswer);
  else renderList(page);
  const heading = moveFocus && view.querySelector<HTMLElement>('.hub-heading h1');
  if (heading) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
}

async function renderPersonalLibrary(page: 'my-words' | 'my-banks') {
  const words = page === 'my-words';
  view.innerHTML = `<section class="list-page"><header class="page-intro"><div><h1>${words ? '我的单词本' : '我的题库'}</h1><p class="page-subtitle">管理已添加的${words ? '单词本' : '题库'}。</p></div><a class="outline-button" href="#${words ? 'public-words' : 'public-banks'}">浏览公共资料</a></header><div class="gre-bank-list" id="personal-list"></div><p id="personal-status" role="status"></p></section>`;
  const list = element(view, '#personal-list');
  const status = element(view, '#personal-status');
  const store = greStorage(account?.id);
  const banks = words ? [] : await store.listBanks();
  if (activeRoute !== page) return;
  const entries = words ? Object.entries(snapshot.imports).map(([id, item]) => ({ id, name: item.name })) : banks.map(bank => ({ id: bank.bank_id, name: bank.title }));
  if (!entries.length) list.textContent = words ? '暂无单词本。内置 GRE 词库可在背单词中使用。' : '暂无题库。';
  for (const entry of entries) {
    const row = document.createElement('article'); row.className = 'gre-bank-row';
    const name = document.createElement('h3'); name.textContent = entry.name;
    const buttons = document.createElement('div'); buttons.className = 'gre-actions';
    const open = document.createElement('button'); open.className = 'outline-button'; open.type = 'button'; open.textContent = '打开';
    open.onclick = () => { if (words) { activateDeck(entry.id); void persist(); navigate('vocabulary'); } else navigate(`gre/bank/${entry.id}`); };
    const remove = document.createElement('button'); remove.className = 'text-button'; remove.type = 'button'; remove.textContent = '删除';
    remove.onclick = async () => {
      if (!confirm(`删除「${entry.name}」及其学习记录？此操作无法撤销。`)) return;
      remove.disabled = true;
      try {
        if (words) {
          const imports = { ...snapshot.imports }; const decks = { ...snapshot.decks };
          delete imports[entry.id]; delete decks[entry.id];
          const next: StudySnapshot = { ...snapshot, imports, decks, activeDeck: snapshot.activeDeck === entry.id ? BUILTIN_ID : snapshot.activeDeck, practiceKind: 'normal' };
          if (!await persist(next)) throw new Error('无法保存删除操作，请重试。');
          snapshot = next; if (account) accountWanted = accountSaved;
          deckCache.delete(entry.id); activateDeck(snapshot.activeDeck);
        } else await store.deleteBank(entry.id);
        await renderPersonalLibrary(page);
      } catch (error) { status.textContent = errorMessage(error); remove.disabled = false; }
    };
    buttons.append(open, remove); row.append(name, buttons); list.append(row);
  }
}

function buttonAccountActive(active: boolean) {
  element(document, '#account-button').classList.toggle('is-active', active);
}

function updateSidebar() {
  element(document, '#deck-title').textContent = deck.name;
  element(document, '#deck-count').textContent = `${deck.eligible.length.toLocaleString('zh-CN')} 个可练习词`;
  const badge = element(document, '#nav-review-count');
  badge.hidden = !progress.mistakes.length;
  badge.textContent = String(progress.mistakes.length);
}

function beginReview() {
  if (!snapshot.plan) return null;
  const now = Date.now();
  const today = studyDay(dailyProgress(snapshot, now).date);
  const round = startRound(progress, 'review', deck, `${now}-${++roundSequence}`, false, dailyAllowance(snapshot, 'review', now), today);
  if (round) round.mode = snapshot.plan.mode;
  return round;
}

function quizTerms(date: string) {
  const terms = new Map<string, VocabularyWord>();
  for (const [id, saved] of Object.entries(snapshot.decks)) {
    if (!isRecord(saved) || !isRecord(saved.learnedToday) || saved.learnedToday.date !== date) continue;
    let sourceDeck;
    try { sourceDeck = getDeck(id); } catch { continue; }
    if (!sourceDeck) continue;
    const source = id === deck.id ? progress : restoreProgress(saved, sourceDeck);
    for (const wordId of source.learnedToday?.ids ?? []) {
      const base = sourceDeck.byId.get(wordId);
      if (!base) continue;
      const word = wordForPractice(source, base);
      const prior = terms.get(word.id);
      terms.set(word.id, prior ? { ...prior, keys: new Set([...prior.keys, ...word.keys]),
        lines: [...new Set([...prior.lines, ...word.lines])], senses: [...prior.senses, ...word.senses] } : word);
    }
  }
  return terms;
}

function rate(correct: number, answered: number) {
  return answered ? `${Math.round(100 * correct / answered)}%` : '—';
}

function renderHome() {
  view.innerHTML = `<div class="hub-page">
    <header class="hub-heading"><div><span class="hub-eyebrow">YOUR LEARNING SPACE</span><h1>今天也向前一步</h1><p>选择一个学习模块，继续积累你的每一天。</p></div><span class="hub-date">${new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date())}</span></header>
    <div class="hub-section-heading"><div><h2>学习模块</h2><p>按照自己的节奏开始</p></div><span>2 个模块</span></div>
    <section class="module-entry" aria-labelledby="words-title">
      <span class="module-icon">${icon('book')}</span>
      <div class="module-entry-content">
        <span class="module-category">VOCABULARY</span><h2 id="words-title">背单词</h2>
        <p>制定每日计划，通过间隔复习记住更多单词。</p>
      </div>
      <a class="primary-button" href="#words">${snapshot.plan ? '进入背单词' : '设置学习计划'}</a>
    </section>
    <section class="module-entry" aria-labelledby="gre-title">
      <span class="module-icon">${icon('practice')}</span>
      <div class="module-entry-content"><span class="module-category">PRACTICE</span><h2 id="gre-title">GRE 刷题</h2><p>导入题本、按题型练习，把错题变成进步。</p></div>
      <a class="primary-button" href="#gre">进入刷题</a>
    </section>
    <div class="hub-note"><span>${icon('check')}</span><p><strong>一点一滴，都是进步</strong><br>你的学习进度会在这里持续记录。</p></div>
  </div>`;
}

function renderWords() {
  const plan = snapshot.plan;
  if (!plan) return renderPlanSettings(true);
  const now = Date.now();
  const day = dailyProgress(snapshot, now);
  const newLeft = learningAllowance(snapshot, now);
  const learned = quizTerms(day.date);
  const quiz = isRecord(snapshot.quiz) && snapshot.quiz.date === day.date && isRecord(snapshot.quiz.round) ? snapshot.quiz.round : null;
  const tested = quiz && Array.isArray(quiz.results) ? quiz.results.length : 0;
  const reviewLeft = dailyAllowance(snapshot, 'review', now);
  const today = studyDay(day.date);
  const due = reviewLoad(snapshot.decks, today).due;
  const withinLimit = Math.min(due, reviewLeft);
  const reviewDeck = withinLimit ? nextReviewDeck(today) : null;
  const pending = progress.learning;
  const canLearn = plan.reviews > 0 && dailyAllowance(snapshot, 'normal', now) > 0 && (!!pending || !!newLeft);
  const deckDone = progress.offset >= deck.eligible.length;
  const newCaption = day.normal >= plan.newWords ? '今日新词目标已完成'
    : !plan.reviews ? '复习上限为 0，已暂停安排新词'
    : pending ? '继续当前批次的记忆与复测'
    : !newLeft ? '今日新词额度已分配或复习安排较满'
    : deckDone ? '当前词库已学完' : `还可学习 ${Math.min(newLeft, deck.eligible.length - progress.offset)} 个新词`;
  const reviewCaption = !plan.reviews ? '已暂停每日复习'
    : !due ? '今天没有到期单词' : due > reviewLeft ? `${due} 个到期，今天还可复习 ${withinLimit} 个` : `${due} 个到期待复习`;
  view.innerHTML = `<div class="hub-page">
    <header class="hub-heading page-intro"><div><h1>背单词</h1><p>今日学习</p></div>
      <a class="outline-button" href="#settings">${icon('settings')}学习设置</a></header>
    <div class="day-grid">
      <section class="day-panel" aria-labelledby="new-label">
        <div class="day-label">${icon('book')}<h2 id="new-label">学习</h2></div>
        <p class="day-number">${day.normal} <span>/ ${plan.newWords} 词</span></p>
        <progress aria-label="今日新词进度" max="${plan.newWords}" value="${Math.min(day.normal, plan.newWords)}"></progress>
        <p class="day-caption">${newCaption}</p>
        <button class="primary-button" type="button" data-action="${deckDone ? 'restart-dashboard' : 'study-new'}" ${canLearn ? '' : 'disabled'}>${deckDone ? '重新学习词库' : pending ? '继续学习' : '学习新词'}</button>
        <div class="day-review">
          <div class="day-label">${icon('review')}<h3>间隔复习</h3></div>
          <p class="day-number">${day.review} <span>/ ${plan.reviews} 词</span></p>
          <progress aria-label="今日复习进度" max="${plan.reviews || 1}" value="${Math.min(day.review, plan.reviews)}"></progress>
          <p class="day-caption">${reviewCaption}</p>
          <button class="outline-button" type="button" data-action="review" ${reviewDeck ? '' : 'disabled'}>${reviewDeck && reviewDeck !== deck.id ? '复习其他词库' : '开始复习'}</button>
        </div>
      </section>
      <section class="day-panel" aria-labelledby="quiz-label">
        <div class="day-label">${icon('practice')}<h2 id="quiz-label">今日检测</h2></div>
        <p class="day-number">${tested} <span>/ ${learned.size} 词</span></p>
        <progress aria-label="今日检测进度" max="${learned.size || 1}" value="${tested}"></progress>
        <p class="day-caption">${learned.size ? '检测今天学会的词，每词一次。' : '学会第一个词后即可开始。'}</p>
        <button class="outline-button" type="button" data-action="quiz" ${learned.size ? '' : 'disabled'}>${tested >= learned.size && learned.size ? '查看检测结果' : tested ? '继续检测' : '开始检测'}</button>
      </section>
    </div>
    <section class="active-book" aria-labelledby="active-book-label"><div><h2 id="active-book-label">当前词库</h2><p id="active-book-name"></p></div>
      <a class="outline-button" href="#vocabulary">查看词库</a></section>
  </div>`;
  element(view, '#active-book-name').textContent = `${deck.name} · 已学会 ${progress.offset + (progress.learning?.items.filter((item) => item.stage === 'mastered').length ?? 0)} / ${deck.eligible.length} 个词`;
}

function renderPlanSettings(first: boolean) {
  const plan = snapshot.plan ?? PLAN_DEFAULTS;
  view.innerHTML = `<div class="hub-page plan-page">
    <header class="hub-heading"><h1>${first ? '设置每日学习计划' : '学习设置'}</h1>
      <p>${first ? '设定每天的新词目标和复习上限。之后可在学习设置中调整。' : '保存后，新的每日额度立即生效。已完成的数量和当前练习会保留。'}</p></header>
    <form id="plan-form" class="plan-form">
      <div class="plan-field"><div><label for="daily-new">每日新词</label><p id="daily-new-hint">每天最多安排 ${PLAN_LIMITS.newWords} 个新词。复习安排较满时会减少新词。</p></div>
        <input id="daily-new" name="newWords" type="number" value="${plan.newWords}" min="1" max="${PLAN_LIMITS.newWords}" step="1" required aria-describedby="daily-new-hint"></div>
      <div class="plan-field"><div><label for="daily-reviews">每日复习上限</label><p id="daily-reviews-hint">安排到期日时会参考这个数量。填 0 可暂停复习和新词。</p></div>
        <input id="daily-reviews" name="reviews" type="number" value="${plan.reviews}" min="0" max="${PLAN_LIMITS.reviews}" step="1" required aria-describedby="daily-reviews-hint"></div>
      <div class="plan-field"><div><label for="repetitions">每词连续答对次数</label><p id="repetitions-hint">达到次数后安排一次延迟复测。修改后从下一批新词生效。</p></div>
        <input id="repetitions" type="number" value="${plan.repetitions ?? PLAN_DEFAULTS.repetitions}" min="1" max="${PLAN_LIMITS.repetitions}" step="1" required aria-describedby="repetitions-hint"></div>
      <div class="plan-field"><div><label for="default-mode">默认答题方式</label><p id="default-mode-hint">开始新一轮时使用。作答前仍可在练习中切换。</p></div>
        <select id="default-mode" name="mode" aria-describedby="default-mode-hint"><option value="text">中文输入</option><option value="choice">选择释义</option></select></div>
      <p class="plan-time" id="plan-time"></p>
      <p id="plan-error" class="answer-error" role="alert"></p>
      <div class="plan-actions"><a class="text-button" href="#${first ? 'home' : 'words'}">${first ? '返回首页' : '取消'}</a>
        <button class="primary-button" type="submit">${first ? '保存并进入背单词' : '保存设置'}</button></div>
    </form>
  </div>`;
  const timeZone = snapshot.plan?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  element(view, '#plan-time').textContent = `每天 00:00 重置额度 · ${timeZone}`;
  const form = element<HTMLFormElement>(view, '#plan-form');
  const mode = element<HTMLSelectElement>(form, '#default-mode');
  mode.value = plan.mode;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = element<HTMLButtonElement>(form, '[type="submit"]');
    if (submit.disabled) return;
    const nextPlan = validatePlan({ newWords: element<HTMLInputElement>(form, '#daily-new').valueAsNumber,
      reviews: element<HTMLInputElement>(form, '#daily-reviews').valueAsNumber, mode: mode.value, timeZone, repetitions: element<HTMLInputElement>(form, '#repetitions').valueAsNumber });
    const error = element(form, '#plan-error');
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
      const heading = element(view, '.hub-heading h1');
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    else updatePage();
    announce('学习设置已保存。');
  });
}

function wordFlow(): WordFlow {
  return currentPage === 'quiz' ? 'quiz' : snapshot.practiceKind === 'review' ? 'review' : 'learn';
}

function activePrompt() {
  const flow = wordFlow();
  return flow === 'quiz' ? quizRound : flow === 'review' ? progress.review : progress.learning?.prompt ?? null;
}

function renderCompletion(title: string, detail: string, actions = '<a class="primary-button" href="#words">返回背单词</a>') {
  view.innerHTML = `<div class="practice-page"><div class="exercise completion">
    <h1 id="completion-title" tabindex="-1">${title}</h1><p>${detail}</p>
    <div class="answer-actions">${actions}</div>
  </div></div>`;
  element(view, '#completion-title').focus({ preventScroll: true });
}

function renderPractice(focusAnswer = false) {
  window.clearTimeout(learningTimer);
  const plan = snapshot.plan;
  if (!plan) return renderPlanSettings(true);
  const flow = wordFlow();
  const now = Date.now();
  const day = dailyProgress(snapshot, now);
  visibleDate = day.date;
  composing = false;
  if (flow === 'learn') {
    if (!plan.reviews || !dailyAllowance(snapshot, 'normal', now)) {
      return renderCompletion('学习暂告一段落', plan.reviews ? '已达到今日新词目标。未完成的词会保留在当前批次。' : '复习上限为 0，已暂停新词学习。');
    }
    const batch = progress.learning;
    if (!batch) {
      const available = learningAllowance(snapshot, now);
      const done = progress.offset >= deck.eligible.length;
      const next = available ? `<button class="primary-button" type="button" data-action="${done ? 'restart-dashboard' : 'study-new'}">${done ? '重新学习词库' : '学习下一批'}</button>` : '';
      return renderCompletion(done ? '本词库已学完' : '可以休息一下',
        available ? '继续学习，或回到背单词首页开始今日检测。' : '今日新词额度已分配，或复习安排较满。',
        `${next}<a class="outline-button" href="#words">返回背单词</a>`);
    }
    if (refillLearning(snapshot, progress, deck, now)) persist();
    const item = selectLearningWord(batch, now);
    if (!item) {
      const next = Math.min(...batch.items.filter((word) => word.stage !== 'mastered').map((word) => word.dueTime));
      const seconds = Math.max(1, Math.ceil((next - now) / 1000));
      renderCompletion('等待下一次回想', `下一题最多 ${seconds} 秒后出现。也可以返回首页，稍后继续。`);
      learningTimer = window.setTimeout(() => renderPractice(true), Math.max(1, next - now));
      return;
    }
    const base = deck.byId.get(item.id);
    if (!base) return renderCompletion('词库中找不到当前单词', '返回背单词首页后可以重新选择词库。');
    const word = wordForPractice(progress, base);
    if (item.stage === 'intro') {
      view.innerHTML = `<div class="practice-page"><div class="exercise">
        <h1 class="word" id="word" lang="en" tabindex="-1"></h1>
        <div class="practice-intro"><div class="definition" id="definition"></div>
          <div class="answer-actions"><button class="primary-button" type="button" data-action="remember">记住了，开始练习</button></div>
        </div></div></div>`;
      setPromptTitle(word);
      element(view, '#definition').append(...definitionLines(word));
      const remember = element(view, '[data-action="remember"]');
      remember.addEventListener('click', () => {
        rememberWord(batch, item, Date.now());
        persist();
        renderPractice(true);
      }, { once: true });
      if (focusAnswer) remember.focus({ preventScroll: true });
      return;
    }
    if (!batch.prompt) {
      batch.prompt = newPrompt(`${now}-${++roundSequence}`, [word.id], batch.mode);
      persist();
    }
    const label = item.stage === 'checkpoint' ? '延迟复测' : `连续答对 ${item.streak} / ${batch.target}`;
    return renderWordPrompt(batch.prompt, word, flow, label, deck.eligible, focusAnswer);
  }

  if (flow === 'quiz') {
    const terms = quizTerms(day.date);
    const before = JSON.stringify(snapshot.quiz);
    quizRound = openDailyQuiz(snapshot, terms, now);
    if (quizRound && before !== JSON.stringify(snapshot.quiz)) persist();
    if (!quizRound) return renderCompletion('今日暂无检测题', '学会第一个词后，就可以检测今天学过的词。');
    const { queue, results } = quizRound;
    const word = terms.get(queue[results.length]);
    if (word) return renderWordPrompt(quizRound, word, flow, `${results.length + 1} / ${queue.length}`,
      [...terms.values(), ...deck.eligible], focusAnswer);
    const correct = results.filter(Boolean).length;
    renderCompletion('今日检测完成', `答对 ${correct} / ${results.length} 词 · 正确率 ${rate(correct, results.length)}`);
    const missed = queue.filter((_, index) => results[index] === false).map((id) => terms.get(id)?.term);
    if (missed.length) {
      const list = document.createElement('p');
      list.className = 'quiz-missed';
      list.textContent = `未答对 ${missed.join('、')}`;
      element(view, '.answer-actions').before(list);
    }
    return;
  }

  const today = studyDay(day.date);
  const allowance = dailyAllowance(snapshot, 'review', now);
  if (pruneReviewRound(progress, today)) persist();
  const previous = progress.review;
  const round = previous ?? beginReview();
  if (!previous && round) persist();
  const base = allowance && round ? deck.byId.get(round.queue[round.results.length]) : undefined;
  if (base && round) {
    return renderWordPrompt(round, wordForPractice(progress, base), flow,
      `${day.review} / ${plan.reviews} 词 · 正确率 ${rate(round.results.filter(Boolean).length, round.results.length)}`, deck.eligible, focusAnswer);
  }
  const answered = round?.results.length ?? 0;
  const detail = answered ? `本轮答对 ${round?.results.filter(Boolean).length} / ${answered} 词` : '返回背单词首页查看学习计划。';
  const more = allowance && reviewLoad(snapshot.decks, today).due
    ? '<button class="primary-button" type="button" data-action="review">继续复习</button>' : '';
  renderCompletion(!allowance ? '已达到今日复习上限' : more ? '本轮复习完成' : '今日到期单词已复习完', detail,
    `${more}<a class="outline-button" href="#words">返回背单词</a>`);
}

function setPromptTitle(word: VocabularyWord) {
  const title = element(view, '#word');
  title.textContent = word.term;
  title.style.setProperty('--word-size', `${Math.min(8, 110 / Math.max(1, word.term.length))}vw`);
}

function renderWordPrompt(round: StudyRound, word: VocabularyWord, flow: WordFlow, status: string, candidates: VocabularyWord[], focusAnswer: boolean) {
  if (round.mode === 'choice' && round.choices === null && !round.feedback) {
    round.choices = makeChoices(word, candidates);
    persist();
  }
  const choices = round.choices;
  const feedback = round.feedback;
  const usingChoices = round.mode === 'choice' && !!choices?.length;
  view.innerHTML = `<div class="practice-page practice-${flow}">
    ${renderExercise(round, usingChoices, flow, word, status)}${renderPracticeOptions(round, flow)}
  </div>`;
  setPromptTitle(word);
  const input = view.querySelector<HTMLInputElement>('#answer');
  if (input) {
    input.value = round.input;
    input.addEventListener('input', () => {
      round.input = input.value;
      element(view, '#answer-error').textContent = '';
      input.removeAttribute('aria-invalid');
      persist();
    });
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => {
      composing = false;
      compositionEndedAt = performance.now();
    });
    element(view, '#answer-form').addEventListener('submit', (event) => {
      event.preventDefault();
      if (composing) return;
      if (!normalizeAnswer(input.value)) {
        element(view, '#answer-error').textContent = '请输入中文释义。';
        input.setAttribute('aria-invalid', 'true');
        input.focus({ preventScroll: true });
        return;
      }
      round.input = input.value;
      showFeedback(round, { source: 'text', automatic: isCorrect(round.input, word), manual: null, selected: null });
    });
  }
  if (usingChoices && choices) {
    view.querySelectorAll('[data-choice]').forEach((button, index) => {
      element(button, '.choice-label').textContent = choices[index].label;
    });
  }
  if (feedback) fillFeedback(round, word, feedback);
  if (focusAnswer) focusPractice();
}

function renderPracticeOptions(round: StudyRound, flow: WordFlow) {
  if (flow === 'quiz' && round.feedback) return '';
  const canSpeak = 'speechSynthesis' in window;
  return `<footer class="practice-footer"><details class="practice-options">
    <summary>练习选项</summary>
    <div class="practice-options-panel">
      ${round.feedback ? '' : `<div class="practice-option-actions" role="group" aria-label="答题方式">
        <button type="button" data-mode="text" aria-pressed="${round.mode === 'text'}">${icon('practice')}中文输入</button>
        <button type="button" data-mode="choice" aria-pressed="${round.mode === 'choice'}">${icon('grid')}选择释义</button>
      </div>`}
      ${flow !== 'quiz' && (!round.feedback || canSpeak) ? `<div class="practice-option-actions">
        ${canSpeak ? `<button type="button" data-action="speak">${icon('volume')}播放发音</button>` : ''}
        ${round.feedback ? '' : `<button type="button" data-action="show">${icon('eye')}查看答案</button>`}
      </div>` : ''}
    </div>
  </details></footer>`;
}

function renderExercise(round: StudyRound, usingChoices: boolean, flow: WordFlow, word: VocabularyWord, status: string) {
  const feedback = round.feedback;
  const form = `<form id="answer-form" novalidate>
    ${round.mode === 'choice' ? '<p class="mode-note">当前词库的可区分释义较少，本题使用中文输入。</p>' : ''}
    <label class="sr-only" for="answer">输入中文释义</label>
    <div class="answer-line"><input id="answer" type="text" placeholder="输入中文释义" autocomplete="off" spellcheck="false" aria-describedby="answer-error">
    <button type="submit" class="answer-submit" aria-label="检查答案" title="检查答案（Enter）"><span aria-hidden="true">↵</span></button></div>
    <p class="answer-error" id="answer-error" aria-live="polite"></p>
  </form>`;
  const canSave = flow === 'learn' && !!personalMeaning(round.input) && !isCorrect(round.input, word);
  return `<div class="exercise">
    <p class="practice-stage">${status}</p>
    <h1 class="word" id="word" lang="en" tabindex="-1"></h1>
    <div class="answer-panel">
      ${feedback && flow === 'quiz' ? '' : usingChoices ? renderChoices(round) : feedback ? '' : form}
      ${feedback ? renderFeedback(feedback, flow, canSave) : ''}
    </div>
  </div>`;
}

function renderChoices({ choices, feedback }: StudyRound) {
  return `<p class="field-label" id="choices-label">选择对应的中文释义</p><ol class="choice-list" aria-labelledby="choices-label">${(choices ?? []).map((choice, index) => {
    const marked = feedback && (choice.correct || index === feedback.selected);
    const cssClass = marked ? (choice.correct ? ' is-correct' : ' is-wrong') : '';
    const label = marked ? `<span class="choice-status">${choice.correct ? '正确答案' : '你的选择'}</span>` : '';
    return `<li><button type="button" class="choice${cssClass}" data-choice="${index}"${feedback ? ' disabled' : ''}>
      <span class="choice-key">${index + 1}</span><span class="choice-label"></span>${label}</button></li>`;
  }).join('')}</ol>`;
}

function renderFeedback(feedback: WordFeedback, flow: WordFlow, canSave: boolean) {
  const canJudge = feedback.source === 'text' && (flow !== 'quiz' || !feedback.automatic);
  const automaticLabel = feedback.source === 'text'
    ? (feedback.automatic ? '匹配词库释义' : '未匹配词库释义')
    : (feedback.source === 'shown' ? '已查看答案' : (feedback.automatic ? '选择正确' : '选择有误'));
  const effective = feedback.manual ?? feedback.automatic;
  const status = feedback.source === 'shown' ? 'is-shown' : feedback.automatic ? '' : 'is-wrong';
  return `<section class="feedback ${status}" aria-labelledby="feedback-title">
    <h3 class="feedback-title" id="feedback-title">${icon(feedback.source === 'shown' ? 'eye' : feedback.automatic ? 'check' : 'close')}${automaticLabel}</h3>
    <p class="submitted-answer" id="submitted-answer" hidden></p>
    ${flow !== 'quiz' || canJudge ? '<p class="definition-heading">词库释义</p><div class="definition" id="definition"></div>' : ''}
    <div class="feedback-actions">
      ${canJudge ? `<div class="judge" role="group" aria-label="人工判断">
        <p>本题判定 <strong>${effective ? '正确' : '错误'}</strong>${feedback.manual === null ? ' · 自动' : ' · 人工'}</p>
        <div class="judge-buttons"><button type="button" class="outline-button" data-judge="true" aria-pressed="${feedback.manual === true}">算对</button>
        <button type="button" class="outline-button" data-judge="false" aria-pressed="${feedback.manual === false}">算错</button></div>
        ${canSave && feedback.source === 'text' && feedback.manual === true
          ? `<label class="meaning-toggle"><input type="checkbox" role="switch" id="save-meaning" ${feedback.saveMeaning ? 'checked' : ''}>加入我的释义</label>` : ''}
      </div>` : ''}
      <button type="button" class="primary-button" data-action="next">下一题</button>
    </div>
  </section>`;
}

function fillFeedback(round: StudyRound, word: VocabularyWord, feedback: WordFeedback) {
  const submitted = element(view, '#submitted-answer');
  const answer = feedback.source === 'text' ? round.input : feedback.source === 'choice' ? round.choices?.[feedback.selected]?.label : undefined;
  if (answer) {
    submitted.hidden = false;
    submitted.textContent = `你的答案 ${answer}`;
  }
  view.querySelector('#definition')?.append(...definitionLines(word));
}

function definitionLines(word: VocabularyWord) {
  return (word.lines.length ? word.lines : ['缺少释义']).map((line) => {
    const element = document.createElement('p');
    element.textContent = line;
    if (!word.keys.size) element.className = 'table-note';
    return element;
  });
}

function focusPractice() {
  const target = view.querySelector<HTMLElement>('#answer, [data-action="next"], [data-action="remember"], [data-choice]:not(:disabled)') ?? view.querySelector<HTMLElement>('#word');
  target?.focus();
}

function showFeedback(round: StudyRound | null, feedback: WordFeedback) {
  if (!round || round.feedback) return;
  round.feedback = feedback;
  persist();
  renderPractice(true);
  announce(element(view, '#feedback-title').textContent);
}

function selectChoice(index: number) {
  const round = activePrompt();
  const choice = view.querySelector(`[data-choice="${index}"]:not(:disabled)`);
  if (choice && round?.choices?.[index]) showFeedback(round, { source: 'choice', automatic: round.choices[index].correct, manual: null, selected: index });
}

function renderList(page: string) {
  const review = page === 'review';
  const due = review ? reviewLoad(snapshot.decks, studyDay(dailyProgress(snapshot).date)).due : 0;
  const canReview = review && due > 0 && dailyAllowance(snapshot, 'review') > 0;
  view.innerHTML = `<div class="list-page">
    <div class="page-intro"><div><h1>${review ? '错题本' : '词库'}</h1><p class="page-subtitle" id="list-summary"></p></div>
      ${review ? canReview ? '<button class="primary-button" type="button" data-action="review">开始到期复习</button>' : '<a class="outline-button" href="#words">查看复习计划</a>' : '<button class="outline-button" type="button" data-action="import">导入词库</button>'}
    </div>
    <div class="list-controls">
      <label class="control search-control"><span class="field-label">搜索${review ? '错题' : '词库'}</span><span class="search-input">${icon('search')}<input id="search" type="search" placeholder="输入英文或中文"></span></label>
      ${review ? '' : '<label class="control"><span class="field-label">当前词库</span><select id="deck-select"></select></label>'}
    </div>
    <div id="list-results"></div>
  </div>`;
  element(view, '#list-summary').textContent = review
    ? `${deck.name} · ${progress.mistakes.length} 个错题词`
    : `${deck.words.length.toLocaleString('zh-CN')} 个词 · ${deck.eligible.length.toLocaleString('zh-CN')} 个可练习`;
  const search = element<HTMLInputElement>(view, '#search');
  search.value = query;
  search.addEventListener('input', () => {
    query = search.value;
    listPage = 0;
    renderRows();
  });
  const selector = view.querySelector<HTMLSelectElement>('#deck-select');
  if (selector) {
    selector.append(new Option('GRE 词库（内置）', BUILTIN_ID));
    for (const [id, imported] of Object.entries(snapshot.imports)) selector.append(new Option(imported.name, id));
    selector.value = deck.id;
    selector.addEventListener('change', () => {
      snapshot.practiceKind = 'normal';
      activateDeck(selector.value);
      persist();
      updatePage();
      view.querySelector<HTMLSelectElement>('#deck-select')?.focus({ preventScroll: true });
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
  const items = source.filter((word): word is VocabularyWord => !!word).map((word) => wordForPractice(progress, word))
    .filter((word) => (word.id.includes(searchTerm) || word.lines.some((line) => line.normalize('NFKC').toLowerCase().includes(searchTerm))));
  const results = element(view, '#list-results');
  if (!items.length) {
    results.innerHTML = `<p class="empty-state" role="status">${review && !source.length ? '当前词库暂时没有错题。' : '没有找到匹配的单词。'}</p>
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
  const body = element<HTMLTableSectionElement>(results, 'tbody');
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
    if (review) row.insertCell().textContent = String(byMistake.get(word.id)?.count ?? 0);
  }
}

function changeMode(mode: AnswerMode) {
  const round = activePrompt();
  if (!round || round.feedback) return;
  if (round.mode === mode) {
    element<HTMLDetailsElement>(view, '.practice-options').open = false;
    focusPractice();
    return;
  }
  round.mode = mode;
  if (wordFlow() === 'learn' && progress.learning) progress.learning.mode = mode;
  persist();
  renderPractice(true);
}

function moveToNext() {
  const flow = wordFlow();
  const round = activePrompt();
  if (!round?.feedback) return;
  const now = Date.now();
  let changed = false;
  if (flow === 'quiz') {
    if (round.id === dailyProgress(snapshot, now).date) changed = settleQuiz(round);
  } else if (flow === 'learn' && progress.learning) {
    const item = selectLearningWord(progress.learning, now);
    const word = item && deck.byId.get(item.id);
    if (item && word) changed = settleLearning(snapshot, progress, item, word, now, deck);
  } else if (flow === 'review') {
    changed = settleDailyQuestion(snapshot, progress, 'review', round.id, round.results.length, now);
  }
  if (changed) persist();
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
  if (['practice', 'quiz'].includes(currentPage) && !dialog.open) focusPractice();
});

document.addEventListener('fullscreenchange', () => {
  updateFullscreen();
  if (['practice', 'quiz'].includes(currentPage) && !dialog.open && document.activeElement === document.body) focusPractice();
});

const actions = {
  show: () => showFeedback(activePrompt(), { source: 'shown', automatic: false, manual: null, selected: null }),
  next: moveToNext,
  speak: () => {
    const word = view.querySelector<HTMLElement>('#word')?.textContent;
    if (!word) return;
    const speech = new SpeechSynthesisUtterance(word);
    speech.lang = 'en-US';
    speechSynthesis.cancel();
    speechSynthesis.speak(speech);
    element<HTMLDetailsElement>(view, '.practice-options').open = false;
    focusPractice();
  },
  normal: () => {
    if (!snapshot.plan) return navigate('words');
    snapshot.practiceKind = 'normal';
    beginLearning(snapshot, progress, deck, Date.now());
    persist();
    navigate('practice', true);
  },
  'study-new': () => actions.normal(),
  'restart-dashboard': () => {
    if (!beginLearning(snapshot, progress, deck, Date.now(), true)) return updatePage();
    actions.normal();
  },
  quiz: () => navigate('quiz', true),
  review: () => {
    if (!dailyAllowance(snapshot, 'review')) return updatePage();
    const today = studyDay(dailyProgress(snapshot).date);
    const selected = nextReviewDeck(today);
    if (!selected) return updatePage();
    if (selected !== deck.id) activateDeck(selected);
    if (deck.id !== selected) return updatePage();
    if (pruneReviewRound(progress, today)) persist();
    const round = progress.review;
    if ((!round || round.results.length === round.queue.length) && !beginReview()) return;
    snapshot.practiceKind = 'review';
    persist();
    navigate('practice', true);
  },
  import: openImport,
  previous: () => turnListPage(-1),
  more: () => turnListPage(1),
};

function turnListPage(direction: number) {
  listPage += direction;
  renderRows();
  const action = direction > 0 ? 'more' : 'previous';
  const target = view.querySelector<HTMLButtonElement>(`[data-action="${action}"]:not(:disabled)`) ?? view.querySelector<HTMLButtonElement>('.pagination button:not(:disabled)');
  target?.focus();
}

view.addEventListener('click', (event) => {
  const control = event.target instanceof Element ? event.target.closest('button') : null;
  if (!control || event.detail > 1) return;
  const { mode, choice, judge, action } = control.dataset;
  if (mode === 'text' || mode === 'choice') changeMode(mode);
  else if (choice !== undefined) selectChoice(Number(choice));
  else if (judge !== undefined) {
    const feedback = activePrompt()?.feedback;
    if (feedback?.source !== 'text' || (wordFlow() === 'quiz' && feedback.automatic)) return;
    feedback.manual = judge === 'true';
    if (feedback.manual === false) delete feedback.saveMeaning;
    persist();
    renderPractice(true);
    view.querySelector<HTMLElement>('#save-meaning')?.focus({ preventScroll: true });
    announce(`本题已人工判定为${feedback.manual ? '正确' : '错误'}。`);
  } else if (hasKey(actions, action)) actions[action]();
});

view.addEventListener('change', (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.id !== 'save-meaning' || wordFlow() !== 'learn') return;
  const feedback = activePrompt()?.feedback;
  if (feedback?.source !== 'text' || feedback.manual !== true) return;
  feedback.saveMeaning = input.checked;
  persist();
});

document.addEventListener('keydown', (event) => {
  if (document.querySelector('dialog[open]')) return;
  const options = view.querySelector<HTMLDetailsElement>('.practice-options[open]');
  if (event.key === 'Escape' && options && !event.isComposing && !composing) {
    event.preventDefault();
    options.open = false;
    element(options, 'summary').focus();
    return;
  }
  if (event.key === 'Escape' && document.documentElement.classList.contains('focus-layout')) {
    document.documentElement.classList.remove('focus-layout');
    updateFullscreen();
    if (['practice', 'quiz'].includes(currentPage)) focusPractice();
  }
  if (!['practice', 'quiz'].includes(currentPage) || !progress || event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented) return;
  if (event.isComposing || composing) return;
  if (event.key === 'Enter' && (event.keyCode === 229 || event.repeat || performance.now() - compositionEndedAt < 35)) {
    event.preventDefault();
    return;
  }
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
  if (!options && /^[1-4]$/.test(event.key) && !event.repeat && view.querySelector('[data-choice]:not(:disabled)')) {
    event.preventDefault();
    selectChoice(Number(event.key) - 1);
  }
  if (event.key === 'Enter' && !target?.closest('button, a, summary')) {
    const next = view.querySelector<HTMLElement>('[data-action="next"]');
    if (next) { event.preventDefault(); moveToNext(); }
  }
});

document.addEventListener('click', (event) => {
  const options = view.querySelector<HTMLDetailsElement>('.practice-options[open]');
  if (!(event.target instanceof Element)) return;
  if (options && !options.contains(event.target)) options.open = false;
  if (savingPlan && event.target.closest('a[href^="#"]')) {
    event.preventDefault();
    return;
  }
  const link = event.target.closest<HTMLAnchorElement>('a[href^="#"]');
  if (!link || !initialized || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const route = link.getAttribute('href')!.slice(1);
  if (route === 'practice') actions.normal(); else navigate(route);
});

window.addEventListener('popstate', () => { activeRoute = typeof history.state?.route === 'string' ? history.state.route : 'home'; updatePage(activeRoute === 'practice'); });
window.addEventListener('hashchange', () => { activeRoute = location.hash.slice(1) || 'home'; history.replaceState({ route: activeRoute }, '', location.pathname + location.search); updatePage(activeRoute === 'practice'); });

function refreshDailyView() {
  if (snapshot.plan && ['words', 'practice', 'quiz', 'review'].includes(currentPage) && !composing &&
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

for (const id of ['import-button', 'mobile-import']) element(document, `#${id}`).addEventListener('click', openImport);
element(document, '#close-import').addEventListener('click', () => {
  if (!element<HTMLButtonElement>(importForm, '[type="submit"]').disabled) dialog.close();
});
dialog.addEventListener('cancel', (event) => {
  if (element<HTMLButtonElement>(importForm, '[type="submit"]').disabled) event.preventDefault();
});
importForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = element<HTMLInputElement>(document, '#import-file');
  const file = input.files?.[0];
  const submit = element<HTMLButtonElement>(importForm, '[type="submit"]');
  if (!file || submit.disabled) return;
  submit.disabled = true;
  importError.textContent = '';
  try {
    const bytes = await file.arrayBuffer();
    const csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const id = await vocabularyId(csv);
    const name = snapshot.imports[id]?.name ?? (file.name.replace(/\.csv$/i, '').trim() || '导入词库');
    const imported = makeDeck(id, name, csv);
    if (!dialog.open || input.files?.[0] !== file) return;
    const next: StudySnapshot = { ...snapshot, activeDeck: id, practiceKind: 'normal', imports: { ...snapshot.imports, [id]: { name, csv } } };
    if (!await persist(next)) {
      importError.textContent = '无法保存新词库，请检查浏览器存储是否可用。';
      return;
    }
    snapshot = next;
    if (account) accountWanted = accountSaved;
    deckCache.set(id, imported);
    activateDeck(id);
    dialog.close();
    actions.normal();
    announce(`已导入 ${imported.eligible.length} 个可练习词。`);
  } catch (error) {
    if (dialog.open && input.files?.[0] === file) {
      importError.textContent = error instanceof TypeError ? '无法读取文件，请选择 UTF-8 编码的 CSV。' : errorMessage(error);
    }
  } finally {
    submit.disabled = false;
  }
});

async function initialize() {
  const session = accountRequest('auth/me').catch(() => null);
  try {
    const response = await fetch('/gre-words1300.csv');
    if (!response.ok) throw new Error('词库文件无法读取');
    deckCache.set(BUILTIN_ID, makeDeck(BUILTIN_ID, 'GRE 词库', await response.text()));
  } catch {
    view.innerHTML = '<div class="loading" role="alert"><p>无法载入 GRE 词库。请确认 client/public 中有词库文件，并通过本地服务打开 LexiStep。</p><button class="outline-button" type="button" id="retry-load">重试</button></div>';
    element(view, '#retry-load').addEventListener('click', () => location.reload());
    return;
  }
  const initial = await session;
  account = initial?.user ?? null;
  updateStorageNotice();
  if (initial?.user) {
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
  if (!initial) {
    element(document, '#account-button').title = '账号服务暂时不可用，刷新页面重试';
    updatePage(!location.hash || location.hash === '#practice');
    return;
  }
  accountUi = setupAccountUi({
    initial,
    navigate,
    async importVocabulary(name, csv) {
      const id = await vocabularyId(csv);
      const imported = makeDeck(id, name, csv);
      const next: StudySnapshot = { ...snapshot, activeDeck: id, practiceKind: 'normal', imports: { ...snapshot.imports, [id]: { name, csv } } };
      if (!await persist(next)) throw new Error('无法保存词库，请重试。');
      snapshot = next;
      if (account) accountWanted = accountSaved;
      deckCache.set(id, imported);
      activateDeck(id);
      navigate('my-words');
      updatePage();
    },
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
  updatePage(!location.hash || location.hash === '#practice');
}

initialize();
