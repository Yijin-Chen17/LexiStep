import { isCorrect, makeChoices, normalizeAnswer, personalMeaning, readVocabulary } from '../vocabulary/vocabulary.ts';
import { isAnswerMode, isCardMode, BUILTIN_ID, STORAGE_KEY, PLAN_DEFAULTS, PLAN_LIMITS, createSnapshot, parseSnapshot, validatePlan } from '../../../shared/study-snapshot.ts';
import {
  beginLearning, completeLegacyCheckpoints, dailyAllowance, dailyProgress, deckLearnedCount, deckSections, initializeReviewHistory, learningAllowance, newPrompt, pruneReviewRound,
  refillLearning, restoreProgress, settleDailyQuestion, settleLearning, startRound, wordForPractice,
} from '../vocabulary/study.ts';
import { accountRequest, AccountRequestError, setupAccountUi } from './account-ui.ts';
import { dueReviews, recallEstimate, reviewLoad, studyDay } from '../vocabulary/review.ts';
import { rememberWord, selectLearningWord } from '../vocabulary/learning.ts';
import { indexWords, searchWords } from '../vocabulary/list.ts';
import { cardLabels, mountCard, openSprint } from '../vocabulary/flashcards.ts';
import { openSpellingChallenge } from '../vocabulary/spelling.ts';
import { openDailyQuiz, settleQuiz } from '../vocabulary/quiz.ts';
import { greRouteInfo } from '../gre/routes.ts';
import { greStorage, hasGuestGreData, migrateGuestGreData } from '../gre/storage.ts';
import { pushGreDeleteBank, syncGreAccount } from '../gre/sync.ts';
import { evaluateCheckin, recordGreDaily, renderCheckinHistory, showCheckinModal } from './checkin.ts';
import { attachPronunciation, canPronounce, preloadPronunciation, stopPronunciation } from './pronunciation.ts';
import { setupTheme } from './theme.ts';

import type { AnswerMode, DailyCheckin, StudySnapshot } from '../../../shared/study-snapshot.ts';
import { errorMessage, isRecord } from '../../../shared/validation.ts';
import type { StudyRound, VocabularyProgress, WordFeedback } from '../vocabulary/study.ts';
import type { VocabularyDeck, VocabularyWord } from '../vocabulary/vocabulary.ts';
import type { AccountUser } from './account-ui.ts';
import { downloadBlob, element, showPage } from '../dom.ts';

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
const listQueries = { vocabulary: '', review: '' };
type VocabFilter = 'all' | 'unlearned' | 'learning' | 'learned' | 'due' | 'mistake' | 'difficult' | 'custom';
let vocabFilter: VocabFilter = 'all';
type UnitFilter = 'all' | 'pending' | 'done';
let unitFilter: UnitFilter = 'all';
let justImportedWordDeck: string | null = null;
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
    item.offset || (Array.isArray(item.difficult) && item.difficult.length) || isRecord(item.learning) || isRecord(item.learnedToday) ||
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
  listQueries.vocabulary = listQueries.review = '';
  vocabFilter = 'all';
}

function csvCell(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function downloadVocabularyCsv(filename: string, words: readonly VocabularyWord[]) {
  const lines = ['word,definition', ...words.map((word) => `${csvCell(word.term)},${csvCell(word.lines.join('\n'))}`)];
  const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, filename);
}

function dateFromStudyDay(day: number) {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

function studyStatsSummary(now = Date.now()) {
  const day = dailyProgress(snapshot, now);
  const history: Record<string, { normal: number; review: number }> = { ...(snapshot.history ?? {}) };
  if (day.normal > 0 || day.review > 0) history[day.date] = { normal: day.normal, review: day.review };
  const activeDates = new Set([
    ...Object.entries(history).filter(([, count]) => count.normal > 0 || count.review > 0).map(([date]) => date),
    ...Object.keys(snapshot.checkins ?? {}),
  ]);
  const activeDaysSet = new Set([...activeDates].map((date) => studyDay(date)));
  const todayNum = studyDay(day.date);
  let cursor = activeDaysSet.has(todayNum) ? todayNum : activeDaysSet.has(todayNum - 1) ? todayNum - 1 : -1;
  let streak = 0;
  while (cursor >= 0 && activeDaysSet.has(cursor)) {
    streak += 1;
    cursor -= 1;
  }
  const recentDays = Array.from({ length: 7 }, (_, idx) => {
    const num = todayNum - (6 - idx);
    const date = dateFromStudyDay(num);
    const counts = history[date] ?? { normal: 0, review: 0 };
    return { date, label: date.slice(5), normal: counts.normal, review: counts.review, total: counts.normal + counts.review };
  });
  let totalMastered = 0;
  for (const [id, entry] of Object.entries(snapshot.decks)) {
    let sourceDeck;
    try { sourceDeck = getDeck(id); } catch { continue; }
    if (!sourceDeck || !isRecord(entry)) continue;
    const restored = id === deck.id ? progress : restoreProgress(entry, sourceDeck);
    totalMastered += deckLearnedCount(restored, sourceDeck);
  }
  return { studyDays: activeDates.size, streak, totalMastered, recentDays };
}

function currentCheckinState(includeSamples = false, now = Date.now()) {
  const day = dailyProgress(snapshot, now);
  const today = studyDay(day.date);
  const due = snapshot.plan ? reviewLoad(snapshot.decks, today).due : 0;
  const learned = includeSamples ? [...quizTerms(day.date).values()] : [];
  return evaluateCheckin(snapshot, due, learned, now);
}

function userDisplayLabel() {
  return account?.nickname || account?.username || '学习者';
}

function openCheckin(record: DailyCheckin) {
  showCheckinModal(record, userDisplayLabel());
}

function performCheckin() {
  const state = currentCheckinState(true);
  if (!state.eligible && !state.existing) return;
  let record = state.existing;
  if (!record || state.canRefresh) {
    record = state.buildCheckin();
    snapshot.checkins = { ...(snapshot.checkins ?? {}), [state.date]: record };
    void persist();
    if (currentPage === 'words') {
      renderWords();
      element(view, '#words-checkin-btn').focus({ preventScroll: true });
    }
  }
  if (record) openCheckin(record);
}

function prepareStudyProgress() {
  let changed = false;
  const now = Date.now();
  for (const [id, saved] of Object.entries(snapshot.decks)) {
    if (!isRecord(saved)) continue;
    const hasCheckpoints = isRecord(saved.learning) && Array.isArray(saved.learning.items) &&
      saved.learning.items.some((item: unknown) => isRecord(item) && item.stage === 'checkpoint');
    if (Array.isArray(saved.memory) && !hasCheckpoints) continue;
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
    changed = completeLegacyCheckpoints(snapshot, entry, sourceDeck, now) || changed;
  }
  if (changed) persist();
}

function nextReviewDeck(today: number) {
  const current = dueReviews(progress, today, 1)[0];
  let selected = current ? deck.id : null;
  let lowestRecall = current ? recallEstimate(current, today) : Infinity;
  for (const [id, entry] of Object.entries(snapshot.decks)) {
    if (id === deck.id) continue;
    const first = dueReviews(entry, today, 1)[0];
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
  if (gre || page !== currentPage) window.scrollTo(0, 0);
  if (moveFocus) stopPronunciation();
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
  if (snapshot.plan) prepareStudyProgress();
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
  visibleDate = dailyProgress(snapshot).date;
  if (gre) {
    const { signal } = greMount = new AbortController();
    view.innerHTML = '<p class="loading" role="status">正在打开 GRE 刷题…</p>';
    void import('../gre/page.ts').then(({ mountGre }) => {
      signal.throwIfAborted();
      return mountGre(view, route, {
        accountId: account?.id,
        navigate,
        signal,
        onGreAttempt(info) {
          recordGreDaily(snapshot, info);
          void persist();
        },
        getCheckinInfo() {
          const state = currentCheckinState();
          return {
            answered: state.gre.answered,
            goal: state.greGoal,
            eligible: state.eligible,
            checkedIn: !!state.existing,
            canRefresh: state.canRefresh,
            onSetGoal(goal) {
              snapshot.greGoal = Math.max(1, Math.min(PLAN_LIMITS.greGoal, Math.round(goal) || PLAN_DEFAULTS.greGoal));
              void persist();
            },
            onCheckin: performCheckin,
            renderHistory: (row) => renderCheckinHistory(row, snapshot.checkins, openCheckin),
          };
        },
      });
    }).catch((error) => {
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
  const importedNotice = words ? justImportedWordDeck : null;
  if (words) justImportedWordDeck = null;
  view.innerHTML = `<section class="list-page"><header class="page-intro"><div><h1>${words ? '我的单词本' : '我的题库'}</h1><p class="page-subtitle">管理已添加的${words ? '单词本' : '题库'}。</p></div><a class="outline-button" href="#${words ? 'public-words' : 'public-banks'}">浏览公共资料</a></header>
    ${importedNotice ? `<div class="library-banner" role="status"><p>已添加「${importedNotice.replace(/[<>&]/g, '')}」并设为当前词库。</p><a class="primary-button" href="#words">去背单词</a></div>` : ''}
    <div class="gre-bank-list" id="personal-list"></div><p id="personal-status" role="status"></p></section>`;
  const list = element(view, '#personal-list');
  const status = element(view, '#personal-status');
  const store = greStorage(account?.id);
  const banks = words ? [] : await store.listBanks();
  if (activeRoute !== page) return;
  if (words) {
    const allDecks = [{ id: BUILTIN_ID, name: 'GRE 词库（内置）', builtin: true },
      ...Object.entries(snapshot.imports).map(([id, item]) => ({ id, name: item.name, builtin: false }))];
    for (const entry of allDecks) {
      let sourceDeck: VocabularyDeck | undefined;
      try { sourceDeck = getDeck(entry.id); } catch { sourceDeck = undefined; }
      const saved = sourceDeck ? (entry.id === deck.id ? progress : restoreProgress(snapshot.decks[entry.id], sourceDeck)) : null;
      const learnedCount = saved ? saved.offset + (saved.learning?.items.filter((item) => item.stage === 'mastered').length ?? 0) : 0;
      const row = document.createElement('article'); row.className = 'gre-bank-row';
      const info = document.createElement('div');
      const name = document.createElement('h3'); name.textContent = `${entry.name}${entry.id === deck.id ? ' · 当前使用中' : ''}`;
      const detail = document.createElement('p');
      detail.textContent = sourceDeck
        ? `${sourceDeck.eligible.length} 个可练习词 · 已学 ${learnedCount} 词 · ${saved?.mistakes.length ?? 0} 个错题`
        : '词库格式异常';
      info.append(name, detail);
      const buttons = document.createElement('div'); buttons.className = 'gre-actions';
      if (entry.id !== deck.id && sourceDeck) {
        const useBtn = document.createElement('button'); useBtn.className = 'outline-button'; useBtn.type = 'button'; useBtn.textContent = '设为当前';
        useBtn.onclick = () => { snapshot.practiceKind = 'normal'; activateDeck(entry.id); void persist(); void renderPersonalLibrary('my-words'); };
        buttons.append(useBtn);
      }
      if (sourceDeck) {
        const exportBtn = document.createElement('button'); exportBtn.className = 'outline-button'; exportBtn.type = 'button'; exportBtn.textContent = '导出 CSV';
        exportBtn.onclick = () => downloadVocabularyCsv(`${entry.name}.csv`, sourceDeck.words.map((word) => saved ? wordForPractice(saved, word) : word));
        const open = document.createElement('button'); open.className = 'outline-button'; open.type = 'button'; open.textContent = '查看词库';
        open.onclick = () => { activateDeck(entry.id); void persist(); navigate('vocabulary'); };
        buttons.append(exportBtn, open);
      }
      if (!entry.builtin) {
        const remove = document.createElement('button'); remove.className = 'text-button'; remove.type = 'button'; remove.textContent = '删除';
        remove.onclick = async () => {
          if (!confirm(`删除「${entry.name}」及其学习记录？此操作无法撤销。`)) return;
          remove.disabled = true;
          try {
            const imports = { ...snapshot.imports }; const decks = { ...snapshot.decks };
            delete imports[entry.id]; delete decks[entry.id];
            const next: StudySnapshot = { ...snapshot, imports, decks, activeDeck: snapshot.activeDeck === entry.id ? BUILTIN_ID : snapshot.activeDeck, practiceKind: 'normal' };
            if (!await persist(next)) throw new Error('无法保存删除操作，请重试。');
            snapshot = next; if (account) accountWanted = accountSaved;
            deckCache.delete(entry.id); activateDeck(snapshot.activeDeck);
            await renderPersonalLibrary(page);
          } catch (error) { status.textContent = errorMessage(error); remove.disabled = false; }
        };
        buttons.append(remove);
      }
      row.append(info, buttons); list.append(row);
    }
    return;
  }
  const entries = banks.map(bank => ({ id: bank.bank_id, name: bank.title }));
  if (!entries.length) list.textContent = '暂无题库。';
  for (const entry of entries) {
    const row = document.createElement('article'); row.className = 'gre-bank-row';
    const name = document.createElement('h3'); name.textContent = entry.name;
    const buttons = document.createElement('div'); buttons.className = 'gre-actions';
    const open = document.createElement('button'); open.className = 'outline-button'; open.type = 'button'; open.textContent = '打开';
    open.onclick = () => navigate(`gre/bank/${entry.id}`);
    const remove = document.createElement('button'); remove.className = 'text-button'; remove.type = 'button'; remove.textContent = '删除';
    remove.onclick = async () => {
      if (!confirm(`删除「${entry.name}」及其学习记录？此操作无法撤销。`)) return;
      remove.disabled = true;
      try {
        await store.deleteBank(entry.id);
        await pushGreDeleteBank(account?.id, entry.id);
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

function studyDateLabel(date: string) {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', month: 'long', day: 'numeric', weekday: 'long' })
    .format(new Date(`${date}T00:00:00Z`));
}

function renderHome() {
  const day = dailyProgress(snapshot);
  const answered = snapshot.greDaily?.date === day.date ? snapshot.greDaily.answered : 0;
  view.innerHTML = `<div class="hub-page home-page">
    <header class="home-hero">
      <div class="home-heading"><time datetime="${day.date}">${studyDateLabel(day.date)}</time><h1>学习工作台</h1></div>
      <section class="home-summary" aria-labelledby="home-summary-title">
        <h2 id="home-summary-title">今日进度</h2>
        <dl>
          <div><dt>新学单词</dt><dd>${day.normal}</dd></div>
          <div><dt>复习单词</dt><dd>${day.review}</dd></div>
          <div><dt>GRE 作答</dt><dd>${answered}</dd></div>
        </dl>
      </section>
    </header>
    <div class="home-modules">
      <section class="module-entry" aria-labelledby="words-title">
        <span class="module-icon">${icon('book')}</span>
        <div><h2 id="words-title">背单词</h2><p>学习新词、安排间隔复习，完成今日检测。</p></div>
        <a class="primary-button" href="#words">${snapshot.plan ? '进入背单词' : '设置学习计划'}${icon('arrow-right')}</a>
      </section>
      <section class="module-entry module-entry-gre" aria-labelledby="gre-title">
        <span class="module-icon">${icon('practice')}</span>
        <div><h2 id="gre-title">GRE 刷题</h2><p>从 PDF 或题包建立题库，按题型练习或重练错题。</p></div>
        <a class="outline-button" href="#gre">进入刷题${icon('arrow-right')}</a>
      </section>
    </div>
  </div>`;
}

function unitSizeForPlan() {
  return snapshot.plan?.unitSize ?? PLAN_DEFAULTS.unitSize;
}

function startNextLearning(now = Date.now()) {
  if (progress.learning) return beginLearning(snapshot, progress, deck, now);
  const nextSection = deckSections(progress, deck, unitSizeForPlan()).find((section) => section.learned < section.total);
  if (!nextSection) return null;
  return beginLearning(snapshot, progress, deck, now, { range: { start: nextSection.start, end: nextSection.end } });
}

function startSprint(filtered?: readonly VocabularyWord[]) {
  const today = dailyProgress(snapshot).date;
  const difficult = new Set(progress.difficult);
  const mistakes = new Set(progress.mistakes.map((mistake) => mistake.id));
  const learned = new Set(progress.learnedToday?.date === today ? progress.learnedToday.ids : []);
  const studied = new Set(progress.memory?.map((record) => record.id));
  const all = Object.keys(progress.meanings).length
    ? deck.eligible.map((word) => wordForPractice(progress, word)) : deck.eligible;
  const learning = new Set(progress.learning?.items.filter((item) => item.stage !== 'mastered').map((item) => item.id));
  const pools = [
    { label: '待巩固', words: all.filter((word) => difficult.has(word.id)) },
    { label: '今日学会', words: all.filter((word) => learned.has(word.id)) },
    { label: '错题本', words: all.filter((word) => mistakes.has(word.id)) },
    { label: '学习中', words: all.filter((word) => learning.has(word.id)) },
    { label: '尚未学会', words: all.filter((word) => !studied.has(word.id)) },
    { label: '当前词库', words: all },
  ];
  if (filtered) pools.unshift({ label: '当前筛选结果', words: filtered.filter((word) => word.keys.size) });
  return openSprint(view, pools, (word, known) => {
    const wasDifficult = difficult.has(word.id);
    if (wasDifficult === !known) return;
    if (known) difficult.delete(word.id);
    else difficult.add(word.id);
    progress.difficult = [...difficult];
    persist();
    const count = view.querySelector('#sprint-count');
    if (count) count.textContent = `待巩固 ${difficult.size} 词`;
  });
}

function renderWords() {
  const plan = snapshot.plan;
  if (!plan) return renderPlanSettings(true);
  preloadPronunciation();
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
  const unitSize = unitSizeForPlan();
  const sections = deckSections(progress, deck, unitSize);
  const learnedCount = deckLearnedCount(progress, deck);
  const remainingWords = Math.max(0, deck.eligible.length - learnedCount);
  const canLearn = plan.reviews > 0 && dailyAllowance(snapshot, 'normal', now) > 0 && (!!pending || !!newLeft);
  const deckDone = remainingWords === 0;
  const activeSection = pending?.range ? sections.find((section) => section.start === pending.range!.start && section.end === pending.range!.end) : undefined;
  const newCaption = day.normal >= plan.newWords ? '今日新词目标已完成'
    : !plan.reviews ? '复习上限为 0，已暂停安排新词'
    : pending ? (activeSection ? `继续第 ${activeSection.index + 1} 板块（第 ${activeSection.start + 1}–${activeSection.end} 词）` : '继续练习当前批次的单词')
    : !newLeft ? '今日新词额度已分配或复习安排较满'
    : deckDone ? '当前词库已学完' : `还可学习 ${Math.min(newLeft, remainingWords)} 个新词`;
  const reviewCaption = !plan.reviews ? '已暂停每日复习'
    : !due ? '今天没有到期单词' : due > reviewLeft ? `${due} 个到期，今天还可复习 ${withinLimit} 个` : `${due} 个到期待复习`;
  const checkin = evaluateCheckin(snapshot, due, [...learned.values()], now);
  const remNew = Math.max(0, plan.newWords - day.normal);
  const remRev = due > 0 ? Math.max(0, Math.min(due, plan.reviews - day.review)) : 0;
  const checkinSubtitle = checkin.existing
    ? `已获得 ${checkin.existing.badge} 证明（连续 ${checkin.existing.streak} 天）`
    : checkin.eligible
    ? '今日计划已达标，立即打卡生成学习完成证明！'
    : `还差 ${[remNew && `${remNew} 个新词`, remRev && `${remRev} 个复习`].filter(Boolean).join(' · ') || '复习待清零'}（或刷满 ${checkin.greGoal} 道 GRE 题）即可打卡`;
  view.innerHTML = `<div class="hub-page study-dashboard">
    <header class="hub-heading page-intro"><div><h1>背单词</h1><p><time datetime="${day.date}">${studyDateLabel(day.date)}</time></p></div>
      <a class="outline-button" href="#settings">${icon('settings')}学习设置</a></header>
    <div class="day-grid">
      <section class="day-panel day-panel-new" aria-labelledby="new-label">
        <div class="day-label">${icon('book')}<h2 id="new-label">学习新词</h2></div>
        <p class="day-number">${day.normal} <span>/ ${plan.newWords} 词</span></p>
        <progress aria-label="今日新词进度" max="${plan.newWords}" value="${Math.min(day.normal, plan.newWords)}"></progress>
        <p class="day-caption">${newCaption}</p>
        <button class="primary-button" type="button" data-action="${deckDone ? 'restart-dashboard' : 'study-new'}" ${canLearn ? '' : 'disabled'}>${deckDone ? '重新学习词库' : pending ? '继续学习' : '学习新词'}</button>
      </section>
      <section class="day-panel day-panel-review" aria-labelledby="review-label">
        <div class="day-label">${icon('review')}<h2 id="review-label">间隔复习</h2></div>
        <p class="day-number">${day.review} <span>/ ${plan.reviews} 词</span></p>
        <progress aria-label="今日复习进度" max="${plan.reviews || 1}" value="${Math.min(day.review, plan.reviews)}"></progress>
        <p class="day-caption">${reviewCaption}</p>
        <button class="outline-button" type="button" data-action="review" ${reviewDeck ? '' : 'disabled'}>${reviewDeck && reviewDeck !== deck.id ? '复习其他词库' : '开始复习'}</button>
      </section>
      <section class="day-panel" aria-labelledby="quiz-label">
        <div class="day-label">${icon('practice')}<h2 id="quiz-label">今日检测</h2></div>
        <p class="day-number">${tested} <span>/ ${learned.size} 词</span></p>
        <progress aria-label="今日检测进度" max="${learned.size || 1}" value="${tested}"></progress>
        <p class="day-caption">${learned.size ? '检测今天学会的词，每词一次。' : '学会第一个词后即可开始。'}</p>
        <button class="outline-button" type="button" data-action="quiz" ${learned.size ? '' : 'disabled'}>${tested >= learned.size && learned.size ? '查看检测结果' : tested ? '继续检测' : '开始检测'}</button>
      </section>
    </div>
    <section class="sprint-entry"><div><h2>闪卡快练</h2>
      <p>看英想中、看中想英或听音回忆 · <span id="sprint-count">待巩固 ${progress.difficult.length} 词</span></p></div>
      <button class="outline-button" id="start-sprint" type="button">开始快练</button></section>
    <section class="checkin-banner${checkin.existing ? ' is-checked' : checkin.eligible ? ' is-ready' : ''}" aria-labelledby="words-checkin-label">
      <span class="checkin-icon">${icon('check')}</span>
      <div class="checkin-banner-copy">
        <h2 id="words-checkin-label">${checkin.existing ? '今日已打卡' : checkin.eligible ? '今日目标已达成' : '今日打卡'}</h2>
        <p id="words-checkin-status"></p>
      </div>
      <button type="button" id="words-checkin-btn" class="${checkin.canRefresh || (checkin.eligible && !checkin.existing) ? 'primary-button' : 'outline-button'}" ${checkin.eligible || checkin.existing ? '' : 'disabled'}>${checkin.existing && !checkin.canRefresh ? '查看完成证明' : checkin.canRefresh ? '更新完成证明' : checkin.eligible ? '立即打卡' : '待达标解锁'}</button>
    </section>
    <section class="stats-panel" aria-labelledby="stats-heading">
      <h2 id="stats-heading">学习统计</h2>
      <div class="stats-kpis">
        <div><span>累计学习</span><strong id="stat-days"></strong></div>
        <div><span>连续学习</span><strong id="stat-streak"></strong></div>
        <div><span>已掌握</span><strong id="stat-mastered"></strong></div>
        <a href="#review" class="stats-mistake-link"><span>错题本 ${icon('arrow-right')}</span><strong id="stat-mistakes"></strong></a>
      </div>
      <div class="stats-chart-heading">
        <h3>近 7 天学习记录</h3>
        <div class="stats-legend" aria-hidden="true"><span class="is-new">新词</span><span class="is-review">复习</span></div>
      </div>
      <div class="stats-chart" id="stats-chart" role="img"></div>
      <div class="checkin-history-row" id="checkin-history-row" hidden></div>
    </section>
    <section class="active-book" aria-labelledby="active-book-label"><div><h2 id="active-book-label">当前词库</h2><p id="active-book-name"></p></div>
      <a class="outline-button" href="#vocabulary">查看词库</a></section>
    <section class="deck-units" aria-labelledby="units-heading">
      <div class="units-head">
        <div>
          <h2 id="units-heading">词库板块</h2>
          <p class="units-subtitle">共 ${sections.length} 个板块 · 每板块 ${unitSize} 词，可直接任选后面的板块开始背诵</p>
        </div>
        <div class="units-controls">
          <div class="gre-filter-pills" id="unit-filter-pills" role="group" aria-label="板块筛选"></div>
          <label class="unit-size-label">每板块词数 <select id="unit-size-select" aria-label="每板块词数"></select></label>
        </div>
      </div>
      <div class="unit-grid" id="unit-grid"></div>
    </section>
  </div>`;
  element(view, '#start-sprint').onclick = () => startSprint();
  const stats = studyStatsSummary(now);
  element(view, '#stat-days').textContent = `${stats.studyDays} 天`;
  element(view, '#stat-streak').textContent = `${stats.streak} 天`;
  element(view, '#stat-mastered').textContent = `${stats.totalMastered} 词`;
  element(view, '#stat-mistakes').textContent = `${progress.mistakes.length} 词`;
  element(view, '#words-checkin-status').textContent = checkinSubtitle;
  const maxTotal = Math.max(1, ...stats.recentDays.map((item) => item.total));
  const chart = element(view, '#stats-chart');
  chart.setAttribute('aria-label', `近 7 天学习记录。${stats.recentDays.map(({ label, normal, review }) =>
    `${label} 新词 ${normal}，复习 ${review}`).join('。')}`);
  for (const item of stats.recentDays) {
    const col = document.createElement('div');
    col.className = 'stats-bar-col';
    col.title = `${item.date}：新词 ${item.normal}，复习 ${item.review}`;
    const value = document.createElement('span');
    value.className = 'stats-bar-value';
    value.textContent = item.total ? String(item.total) : '';
    const track = document.createElement('div');
    track.className = 'stats-bar-track';
    const fill = document.createElement('div');
    fill.className = 'stats-bar-fill';
    fill.style.height = `${item.total ? Math.max(8, Math.round((item.total / maxTotal) * 100)) : 0}%`;
    for (const [kind, count] of [['new', item.normal], ['review', item.review]] as const) {
      if (!count) continue;
      const segment = document.createElement('span');
      segment.className = `is-${kind}`;
      segment.style.flexGrow = String(count);
      fill.append(segment);
    }
    track.append(fill);
    const label = document.createElement('span');
    label.className = item.date === day.date ? 'stats-bar-label is-today' : 'stats-bar-label';
    label.textContent = item.label;
    col.append(value, track, label);
    chart.append(col);
  }
  element(view, '#words-checkin-btn').addEventListener('click', performCheckin);
  renderCheckinHistory(element(view, '#checkin-history-row'), snapshot.checkins, openCheckin);
  element(view, '#active-book-name').textContent = `${deck.name} · 已学会 ${learnedCount} / ${deck.eligible.length} 个词`;

  const activePlan = plan;
  const sizeSelect = element<HTMLSelectElement>(view, '#unit-size-select');
  const presets = [...new Set([20, 30, 50, 100, 150, 200, unitSize])].sort((a, b) => a - b);
  for (const size of presets) sizeSelect.add(new Option(`${size} 词`, String(size)));
  sizeSelect.value = String(unitSize);
  sizeSelect.addEventListener('change', () => {
    const nextSize = Number(sizeSelect.value);
    const updatedPlan = validatePlan({ ...activePlan, unitSize: nextSize });
    if (!updatedPlan) return;
    snapshot.plan = updatedPlan;
    void persist();
    renderWords();
  });

  function renderUnitCards() {
    const pendingCount = sections.filter((s) => s.learned < s.total).length;
    const doneCount = sections.length - pendingCount;
    const pillsWrap = element(view, '#unit-filter-pills');
    const pills: [UnitFilter, string][] = [
      ['all', `全部 (${sections.length})`],
      ['pending', `未学完 (${pendingCount})`],
      ['done', `已完成 (${doneCount})`],
    ];
    pillsWrap.replaceChildren(...pills.map(([key, label]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gre-filter-pill';
      btn.textContent = label;
      btn.setAttribute('aria-pressed', String(unitFilter === key));
      btn.addEventListener('click', () => { unitFilter = key; renderUnitCards(); });
      return btn;
    }));

    const filtered = sections.filter((section) =>
      unitFilter === 'pending' ? section.learned < section.total
      : unitFilter === 'done' ? section.learned === section.total : true);
    const grid = element(view, '#unit-grid');
    if (!filtered.length) {
      grid.innerHTML = '<p class="empty-state">当前筛选下没有板块。</p>';
      return;
    }
    grid.replaceChildren(...filtered.map((section) => {
      const finished = section.learned === section.total;
      const card = document.createElement('article');
      card.className = `unit-card${section.active ? ' is-active' : ''}${finished ? ' is-done' : ''}`;
      const head = document.createElement('div');
      head.className = 'unit-card-head';
      const title = document.createElement('h3');
      title.textContent = `第 ${section.index + 1} 板块`;
      const badge = document.createElement('span');
      badge.className = `unit-badge${section.active ? ' is-active' : finished ? ' is-done' : ''}`;
      badge.textContent = section.active ? '正在学习' : finished ? '已学完' : section.learned > 0 ? '进行中' : '未开始';
      head.append(title, badge);

      const rangeText = document.createElement('p');
      rangeText.className = 'unit-range';
      rangeText.textContent = `第 ${section.start + 1}–${section.end} 词 · ${section.firstTerm} … ${section.lastTerm}`;

      const bar = document.createElement('progress');
      bar.max = section.total;
      bar.value = section.learned;

      const foot = document.createElement('div');
      foot.className = 'unit-card-foot';
      const countText = document.createElement('span');
      countText.textContent = `${section.learned} / ${section.total} 词`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = section.active || !finished ? 'outline-button' : 'text-button';
      btn.textContent = section.active ? '继续本板块' : finished ? '重背本板块' : '开始本板块';
      const quotaAvailable = activePlan.reviews > 0 && dailyAllowance(snapshot, 'normal', now) > 0 && (section.active ? !!pending : !!newLeft || !!pending);
      btn.disabled = !quotaAvailable;
      btn.addEventListener('click', () => {
        if (!section.active && pending && pending.items.some((item) => item.stage !== 'mastered')) {
          const activeLabel = activeSection ? `第 ${activeSection.index + 1} 板块` : '当前批次';
          const count = pending.items.filter((item) => item.stage !== 'mastered').length;
          if (!window.confirm(`${activeLabel}还有 ${count} 个词正在记忆中，切换到第 ${section.index + 1} 板块将替换当前待学批次，继续吗？`)) return;
        }
        snapshot.practiceKind = 'normal';
        if (!beginLearning(snapshot, progress, deck, Date.now(), { range: { start: section.start, end: section.end }, restart: finished })) {
          renderWords();
          return;
        }
        persist();
        navigate('practice', true);
      });
      foot.append(countText, btn);
      card.append(head, rangeText, bar, foot);
      return card;
    }));
  }
  renderUnitCards();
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
      <div class="plan-field"><div><label for="repetitions">每词连续答对次数</label><p id="repetitions-hint">达到次数后记为学会，并安排间隔复习。修改后从下一批新词生效。</p></div>
        <input id="repetitions" type="number" value="${plan.repetitions ?? PLAN_DEFAULTS.repetitions}" min="1" max="${PLAN_LIMITS.repetitions}" step="1" required aria-describedby="repetitions-hint"></div>
      <div class="plan-field"><div><label for="unit-size">每板块词数</label><p id="unit-size-hint">按该数量把词库分成若干学习板块，可直接选择背诵后面的板块。</p></div>
        <input id="unit-size" type="number" value="${plan.unitSize ?? PLAN_DEFAULTS.unitSize}" min="${PLAN_LIMITS.minUnitSize}" max="${PLAN_LIMITS.unitSize}" step="1" required aria-describedby="unit-size-hint"></div>
      <div class="plan-field"><div><label for="default-mode">默认答题方式</label><p id="default-mode-hint">闪卡先回想再自评，计入学习与复习。今日检测默认使用中文输入或选择题。</p></div>
        <select id="default-mode" name="mode" aria-describedby="default-mode-hint"><option value="text">中文输入</option><option value="choice">选择释义</option>
          ${Object.entries(cardLabels).map(([id, label]) => `<option value="${id}" ${id === 'listen' && !canPronounce() ? 'disabled' : ''}>闪卡 · ${label}</option>`).join('')}</select></div>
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
  if (!canPronounce()) {
    element(view, '#default-mode-hint').append(' 当前浏览器无法播放语音，听音模式会自动使用看英想中。');
  }
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = element<HTMLButtonElement>(form, '[type="submit"]');
    if (submit.disabled) return;
    const nextPlan = validatePlan({ newWords: element<HTMLInputElement>(form, '#daily-new').valueAsNumber,
      reviews: element<HTMLInputElement>(form, '#daily-reviews').valueAsNumber, mode: mode.value, timeZone,
      repetitions: element<HTMLInputElement>(form, '#repetitions').valueAsNumber,
      unitSize: element<HTMLInputElement>(form, '#unit-size').valueAsNumber });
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
      window.scrollTo(0, 0);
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
  stopPronunciation();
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
    if (!plan.reviews) return renderCompletion('学习暂告一段落', '复习上限为 0，已暂停新词学习。');
    if (!dailyAllowance(snapshot, 'normal', now)) {
      const pending = progress.learning ? '未完成的词会保留在当前批次。' : '';
      return renderCompletion('今日新词目标已完成', `今天已学会 ${day.normal} 个新词。${pending}`,
        `${quizTerms(day.date).size ? '<a class="primary-button" href="#quiz">今日检测</a>' : ''}
        <a class="outline-button" href="#words">返回背单词</a>`);
    }
    const batch = progress.learning;
    if (!batch) {
      const available = learningAllowance(snapshot, now);
      const done = deckLearnedCount(progress, deck) >= deck.eligible.length;
      const next = available ? `<button class="primary-button" type="button" data-action="${done ? 'restart-dashboard' : 'study-new'}">${done ? '重新学习词库' : '学习下一批'}</button>` : '';
      return renderCompletion(done ? '本词库已学完' : '可以休息一下',
        available ? '继续学习，或回到背单词首页选择其他板块与今日检测。' : '今日新词额度已分配，或复习安排较满。',
        `${next}<a class="outline-button" href="#words">返回背单词</a>`);
    }
    if (refillLearning(snapshot, progress, deck, now)) persist();
    const item = selectLearningWord(batch, now);
    if (!item) {
      const next = Math.min(...batch.items.filter((word) => word.stage !== 'mastered').map((word) => word.dueTime));
      renderCompletion('等待下一次回想', '下一题将在 <span id="recall-countdown"></span> 秒后出现。也可以返回首页，稍后继续。');
      const countdown = element(view, '#recall-countdown');
      function updateCountdown() {
        const remaining = next - Date.now();
        if (remaining <= 0) return renderPractice(true);
        countdown.textContent = String(Math.ceil(remaining / 1000));
        learningTimer = window.setTimeout(updateCountdown, remaining % 1000 || 1000);
      }
      updateCountdown();
      return;
    }
    const base = deck.byId.get(item.id);
    if (!base) return renderCompletion('词库中找不到当前单词', '返回背单词首页后可以重新选择词库。');
    const word = wordForPractice(progress, base);
    const sectionTag = batch.range ? `第 ${Math.floor(batch.range.start / unitSizeForPlan()) + 1} 板块 · ` : '';
    if (item.stage === 'intro') {
      view.innerHTML = `<div class="practice-page"><div class="exercise">
        ${sectionTag ? `<p class="practice-stage">${sectionTag}新词初看</p>` : ''}
        <h1 class="word" id="word" lang="en" tabindex="-1"></h1>
        <div class="practice-intro"><div class="definition" id="definition"></div>
          <div class="answer-actions"><button class="primary-button" type="button" data-action="remember">记住了，开始练习</button></div>
        </div></div></div>`;
      setPromptTitle(word);
      element(view, '#definition').append(...definitionLines(word));
      const remember = element(view, '[data-action="remember"]');
      remember.addEventListener('click', () => {
        stopPronunciation();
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
    const label = `${sectionTag}连续答对 ${item.streak} / ${batch.target}`;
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
  attachPronunciation(title, word.term);
  title.style.setProperty('--word-length', String(Math.max(1, word.term.length)));
}

function renderWordPrompt(round: StudyRound, word: VocabularyWord, flow: WordFlow, status: string, candidates: VocabularyWord[], focusAnswer: boolean) {
  if (isCardMode(round.mode) && flow !== 'quiz' && !round.feedback) {
    const mode = round.mode === 'listen' && !canPronounce() ? 'card' : round.mode;
    view.innerHTML = `<div class="practice-page practice-${flow}"><div class="exercise">
      <p class="practice-stage">${cardLabels[mode]} · ${status}</p><div class="recall-card"></div></div>
      ${renderPracticeOptions(round, flow)}</div>`;
    mountCard(element(view, '.recall-card'), word, mode, (known) => {
      if (activePrompt() !== round || round.feedback) return;
      round.feedback = { source: 'card', automatic: false, manual: known, selected: null };
      moveToNext();
    });
    return;
  }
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
  if (round.feedback) return '';
  return `<footer class="practice-footer"><details class="practice-options">
    <summary>练习选项</summary>
    <div class="practice-options-panel">
      <div class="practice-option-actions" role="group" aria-label="答题方式">
        <button type="button" data-mode="text" aria-pressed="${round.mode === 'text'}">${icon('practice')}中文输入</button>
        <button type="button" data-mode="choice" aria-pressed="${round.mode === 'choice'}">${icon('grid')}选择释义</button>
      </div>
      ${flow === 'quiz' ? '' : `<div class="practice-option-actions" role="group" aria-label="闪卡自评">
        ${Object.entries(cardLabels).map(([id, label]) => `<button type="button" data-mode="${id}" ${id === 'listen' && !canPronounce() ? 'disabled' : ''} aria-pressed="${round.mode === id}">${label}</button>`).join('')}
      </div>`}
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
      ${feedback ? renderFeedback(feedback, flow, canSave) : `<div class="answer-actions">
        <button type="button" class="outline-button" data-action="show">${icon('eye')}查看释义（算错）</button>
      </div>`}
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
    : (feedback.source === 'shown' ? '已查看释义，本题算错' : (feedback.automatic ? '选择正确' : '选择有误'));
  const effective = feedback.manual ?? feedback.automatic;
  const status = effective ? '' : 'is-wrong';
  const label = feedback.manual === null ? automaticLabel : effective ? '已手动判为正确' : '已手动判为错误';
  return `<section class="feedback ${status}" aria-labelledby="feedback-title">
    <h3 class="feedback-title" id="feedback-title">${icon(feedback.source === 'shown' ? 'eye' : effective ? 'check' : 'close')}${label}</h3>
    <p class="submitted-answer" id="submitted-answer" hidden></p>
    ${flow !== 'quiz' || !feedback.automatic ? '<p class="definition-heading">词库释义</p><div class="definition" id="definition"></div>' : ''}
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
  const target = view.querySelector<HTMLElement>('.card-flip:not([hidden]), .card-back:not([hidden]) .card-answer, #answer, [data-action="next"], [data-action="remember"], [data-choice]:not(:disabled)') ?? view.querySelector<HTMLElement>('#word');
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
  const today = studyDay(dailyProgress(snapshot).date);
  const due = review ? reviewLoad(snapshot.decks, today).due : 0;
  const canReview = review && due > 0 && dailyAllowance(snapshot, 'review') > 0;
  view.innerHTML = `<div class="list-page">
    <div class="page-intro"><div><h1>${review ? '错题本' : '词库'}</h1><p class="page-subtitle" id="list-summary"></p></div>
      <div class="gre-actions">
        <button class="outline-button" type="button" id="list-sprint">闪卡快练</button>
        <button class="outline-button" type="button" id="open-spelling">拼词挑战</button>
        <button class="outline-button" type="button" id="export-list-csv">${review ? '导出错题 CSV' : '导出词库 CSV'}</button>
        ${review ? canReview ? '<button class="primary-button" type="button" data-action="review">开始到期复习</button>' : '<a class="outline-button" href="#words">查看复习计划</a>' : '<button class="outline-button" type="button" data-action="import">导入词库</button>'}
      </div>
    </div>
    <div class="list-controls">
      <label class="control search-control"><span class="field-label">搜索${review ? '错题' : '词库'}</span><span class="search-input">${icon('search')}<input id="search" type="search" placeholder="输入英文或中文"></span></label>
      ${review ? '' : '<label class="control"><span class="field-label">筛选状态</span><select id="vocab-filter"><option value="all">全部单词</option><option value="unlearned">未学习</option><option value="learning">学习中</option><option value="learned">已学会</option><option value="due">今日待复习</option><option value="mistake">错题</option><option value="difficult">快练待巩固</option><option value="custom">有个人释义</option></select></label><label class="control"><span class="field-label">当前词库</span><select id="deck-select"></select></label>'}
    </div>
    <div id="list-results"></div>
  </div>`;
  element(view, '#list-summary').textContent = review
    ? `${deck.name} · ${progress.mistakes.length} 个错题词`
    : `${deck.words.length.toLocaleString('zh-CN')} 个词 · ${deck.eligible.length.toLocaleString('zh-CN')} 个可练习`;
  const search = element<HTMLInputElement>(view, '#search');
  const list = review ? 'review' : 'vocabulary';
  const results = element(view, '#list-results');
  const byMistake = new Map(progress.mistakes.map((item) => [item.id, item]));
  const memoryMap = new Map((progress.memory ?? []).map((item) => [item.id, item]));
  const learningSet = new Set((progress.learning?.items ?? []).filter((item) => item.stage !== 'mastered').map((item) => item.id));
  const source = review
    ? [...progress.mistakes].sort((a, b) => b.lastAt - a.lastAt).map(({ id }) => deck.byId.get(id)).filter((word): word is VocabularyWord => !!word)
    : deck.words;
  let index = indexWords(source, progress);
  let items: VocabularyWord[] = [];
  search.value = listQueries[list];
  search.addEventListener('input', () => {
    listQueries[list] = search.value;
    applyFilters();
  });
  const filterSelect = view.querySelector<HTMLSelectElement>('#vocab-filter');
  if (filterSelect) {
    filterSelect.value = vocabFilter;
    filterSelect.addEventListener('change', () => {
      vocabFilter = filterSelect.value as VocabFilter;
      applyFilters();
    });
  }
  let difficult = new Set(progress.difficult);
  element(view, '#list-sprint').onclick = () => {
    startSprint(items).addEventListener('close', () => {
      difficult = new Set(progress.difficult);
      if (!review && vocabFilter === 'difficult') applyFilters();
    }, { once: true });
  };
  element(view, '#open-spelling').onclick = () => openSpellingChallenge(view, items);
  element(view, '#export-list-csv').addEventListener('click', () => {
    if (!items.length) return;
    downloadVocabularyCsv(`${deck.name}-${review ? '错题' : '词库'}.csv`, items);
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
  function matchesStatus(word: VocabularyWord) {
    const memory = memoryMap.get(word.id);
    switch (vocabFilter) {
      case 'unlearned': return !memory && !learningSet.has(word.id) && !!word.keys.size;
      case 'learning': return learningSet.has(word.id);
      case 'learned': return !!memory && !learningSet.has(word.id);
      case 'due': return !!memory && memory.dueDay <= today;
      case 'mistake': return byMistake.has(word.id);
      case 'difficult': return difficult.has(word.id);
      case 'custom': return Object.hasOwn(progress.meanings, word.id) && !!progress.meanings[word.id].length;
      default: return true;
    }
  }

  function applyFilters(pageIndex = 0) {
    items = searchWords(index, search.value);
    if (!review && vocabFilter !== 'all') items = items.filter(matchesStatus);
    element<HTMLButtonElement>(view, '#export-list-csv').disabled = !items.length;
    const canPractice = items.some((word) => word.senses.length);
    element<HTMLButtonElement>(view, '#open-spelling').disabled = !canPractice;
    element<HTMLButtonElement>(view, '#list-sprint').disabled = !canPractice;
    if (items.length) {
      showPage(results, items, pageIndex, (rows, current) => renderWordTable(rows, review, today, byMistake, memoryMap, learningSet, () => {
        index = indexWords(source, progress);
        applyFilters(current);
      }));
      return;
    }
    const emptyReview = review && !progress.mistakes.length;
    results.innerHTML = `<p class="empty-state" role="status">${emptyReview ? '当前词库暂时没有错题。' : '没有找到匹配的单词。'}</p>
      ${emptyReview ? '<a class="outline-button empty-link" href="#practice">返回练习</a>' : '<button class="outline-button empty-link" type="button">清除筛选</button>'}`;
    results.querySelector('button')?.addEventListener('click', () => {
      search.value = listQueries[list] = '';
      if (filterSelect) filterSelect.value = vocabFilter = 'all';
      applyFilters();
      search.focus();
    });
  }
  applyFilters();
}

function wordStatusText(word: VocabularyWord, today: number, memoryMap: ReadonlyMap<string, { dueDay: number }>, learningSet: ReadonlySet<string>) {
  if (!word.keys.size) return '缺释义（跳过）';
  if (learningSet.has(word.id)) return '学习中';
  const mem = memoryMap.get(word.id);
  if (!mem) return '未学习';
  if (mem.dueDay <= today) return '今日待复习';
  const diff = mem.dueDay - today;
  return `${diff} 天后复习`;
}

function renderWordTable(rows: readonly VocabularyWord[], review: boolean, today: number,
  byMistake: ReadonlyMap<string, { count: number }>, memoryMap: ReadonlyMap<string, { dueDay: number }>,
  learningSet: ReadonlySet<string>, refresh: () => void) {
  const table = document.createElement('table');
  table.className = 'word-table';
  table.innerHTML = `<thead><tr><th scope="col">英文</th><th scope="col">中文释义与个人释义</th><th scope="col">${review ? '状态 / 错次' : '学习状态'}</th></tr></thead><tbody></tbody>`;
  const body = element<HTMLTableSectionElement>(table, 'tbody');
  for (const word of rows) {
    const baseWord = deck.byId.get(word.id) ?? word;
    const customList = Object.hasOwn(progress.meanings, word.id) ? progress.meanings[word.id] : [];
    const row = body.insertRow();
    const term = row.insertCell();
    term.textContent = word.term;
    term.className = 'table-term';
    term.lang = 'en';

    const defCell = row.insertCell();
    const definition = document.createElement('div');
    definition.className = 'definition';
    definition.append(...definitionLines(baseWord));
    defCell.append(definition);

    if (customList.length) {
      const customWrap = document.createElement('div');
      customWrap.className = 'custom-meanings';
      for (const item of customList) {
        const chip = document.createElement('span');
        chip.className = 'custom-meaning-chip';
        const text = document.createElement('span');
        text.textContent = `个人释义：${item}`;
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'custom-meaning-remove';
        del.title = '删除该个人释义';
        del.setAttribute('aria-label', `删除个人释义 ${item}`);
        del.textContent = '×';
        del.addEventListener('click', () => {
          const nextList = (progress.meanings[word.id] ?? []).filter((entry) => entry !== item);
          if (nextList.length) progress.meanings[word.id] = nextList;
          else delete progress.meanings[word.id];
          persist();
          refresh();
        });
        chip.append(text, del);
        customWrap.append(chip);
      }
      defCell.append(customWrap);
    }

    if (baseWord.keys.size || customList.length) {
      const addWrap = document.createElement('div');
      addWrap.className = 'custom-meaning-add';
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'text-button custom-meaning-trigger';
      toggleBtn.textContent = '+ 个人释义';
      const inlineForm = document.createElement('form');
      inlineForm.className = 'custom-meaning-form';
      inlineForm.hidden = true;
      inlineForm.innerHTML = '<input type="text" maxlength="120" placeholder="输入中文释义" aria-label="新增个人中文释义"><button type="submit" class="outline-button">保存</button><button type="button" class="text-button">取消</button><span class="custom-meaning-error"></span>';
      const input = element<HTMLInputElement>(inlineForm, 'input');
      const err = element(inlineForm, '.custom-meaning-error');
      const cancelBtn = element<HTMLButtonElement>(inlineForm, 'button[type="button"]');
      toggleBtn.addEventListener('click', () => { toggleBtn.hidden = true; inlineForm.hidden = false; input.focus(); });
      cancelBtn.addEventListener('click', () => { inlineForm.hidden = true; toggleBtn.hidden = false; err.textContent = ''; });
      inlineForm.addEventListener('submit', (event) => {
        event.preventDefault();
        const cleaned = personalMeaning(input.value);
        if (!cleaned) { err.textContent = '请输入含中文的有效释义（不超过 120 字）。'; return; }
        if (word.keys.has(normalizeAnswer(cleaned))) { err.textContent = '该释义已存在。'; return; }
        progress.meanings = { ...progress.meanings, [word.id]: [...customList, cleaned] };
        persist();
        refresh();
      });
      addWrap.append(toggleBtn, inlineForm);
      defCell.append(addWrap);
    }

    const statusCell = row.insertCell();
    const statusText = wordStatusText(baseWord, today, memoryMap, learningSet);
    statusCell.textContent = review ? `${statusText} · 错 ${byMistake.get(word.id)?.count ?? 0} 次` : statusText;
  }
  return table;
}

function changeMode(mode: AnswerMode) {
  const round = activePrompt();
  if (!round || round.feedback) return;
  if (round.mode === mode) {
    element<HTMLDetailsElement>(view, '.practice-options').open = false;
    focusPractice();
    return;
  }
  stopPronunciation();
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
  if (changed) {
    stopPronunciation();
    window.scrollTo(0, 0);
    persist();
  }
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
  normal: () => {
    if (!snapshot.plan) return navigate('words');
    snapshot.practiceKind = 'normal';
    startNextLearning(Date.now());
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
};

view.addEventListener('click', (event) => {
  const control = event.target instanceof Element ? event.target.closest('button') : null;
  if (!control || event.detail > 1) return;
  const { mode, choice, judge, action } = control.dataset;
  if (isAnswerMode(mode)) changeMode(mode);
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
  if (route === 'practice') actions.normal();
  else if (route === 'quiz') actions.quiz();
  else navigate(route);
});

window.addEventListener('popstate', () => { activeRoute = typeof history.state?.route === 'string' ? history.state.route : 'home'; updatePage(activeRoute === 'practice' || activeRoute === 'quiz'); });
window.addEventListener('hashchange', () => { activeRoute = location.hash.slice(1) || 'home'; history.replaceState({ route: activeRoute }, '', location.pathname + location.search); updatePage(activeRoute === 'practice' || activeRoute === 'quiz'); });

function refreshDailyView() {
  if (!initialized || composing || document.querySelector('dialog[open]')) return;
  const greHub = activeRoute === 'gre';
  const wordsDailyPage = snapshot.plan && ['words', 'practice', 'quiz', 'review', 'vocabulary'].includes(currentPage);
  if ((!greHub && !wordsDailyPage && currentPage !== 'home') || dailyProgress(snapshot).date === visibleDate) return;
  if (greHub) greMount?.abort();
  updatePage();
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
    if (activeRoute === 'gre') greMount?.abort();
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
    window.addEventListener('online', () => {
      void flushAccountProgress();
      if (account) void syncGreAccount(account.id, greStorage(account.id)).catch(() => {});
    });
    void syncGreAccount(initial.user.id, greStorage(initial.user.id)).catch(() => {});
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
      justImportedWordDeck = name;
      navigate('my-words');
      updatePage();
    },
    flushProgress: flushAccountProgress,
    canMigrate: () => !hasStudy(snapshot) && !!guestStudy(),
    canMigrateAsync: () => hasGuestGreData(),
    async migrate() {
      let migrated = false;
      const guest = !hasStudy(snapshot) && guestStudy();
      if (guest) {
        const next = { ...guest, plan: snapshot.plan ?? guest.plan,
          daily: snapshot.plan && snapshot.plan.timeZone !== guest.plan?.timeZone ? snapshot.daily : guest.daily };
        if (!await persistAccount(next)) return false;
        snapshot = next;
        accountWanted = accountSaved;
        activateDeck(snapshot.activeDeck);
        migrated = true;
      }
      if (account) {
        const greResult = await migrateGuestGreData(account.id);
        if (greResult.banks > 0 || greResult.drafts > 0) {
          migrated = true;
          void syncGreAccount(account.id, greStorage(account.id)).catch(() => {});
        }
      }
      if (migrated) updatePage();
      return migrated;
    },
  });
  updatePage(!location.hash || location.hash === '#practice');
}

setupTheme();
initialize();
