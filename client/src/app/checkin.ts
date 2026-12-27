import { greCounts, HISTORY_LIMIT, PLAN_DEFAULTS } from '../../../shared/study-snapshot.ts';
import type { DailyCheckin, GreDailyStats, StudySnapshot } from '../../../shared/study-snapshot.ts';
import { isRecord } from '../../../shared/validation.ts';
import { downloadBlob, element } from '../dom.ts';
import { studyDay } from '../vocabulary/review.ts';
import { dailyProgress } from '../vocabulary/study.ts';
import type { VocabularyWord } from '../vocabulary/vocabulary.ts';

const DAILY_QUOTES: readonly { en: string; zh: string; word: string }[] = [
  { en: 'Perseverance turns daunting lexicons into second nature.', zh: '恒心能把令人生畏的词海化作第二天性。', word: 'perseverance · 坚毅' },
  { en: 'Clarity of thought begins with precision in words.', zh: '清晰的思考，始于对词义的精准把握。', word: 'precision · 精确' },
  { en: 'Small, consistent increments compound into mastery.', zh: '微小的持续积累，终将复利为真正的精通。', word: 'increment · 递增' },
  { en: 'Discernment grows every time you test what you recall.', zh: '每一次主动回想，都在锤炼更敏锐的辨析力。', word: 'discernment · 洞察力' },
  { en: 'Steady cadence outlasts bursts of fleeting zeal.', zh: '稳健的节奏，胜过转瞬即逝的热情冲刺。', word: 'cadence · 节奏' },
  { en: 'Every missed question is a map to sharper reasoning.', zh: '每一道错题，都是通往更严密推理的路标。', word: 'reasoning · 推理' },
  { en: 'Eloquence is built one deliberate repetition at a time.', zh: '精准的表达力，源于一次次有意识的复现。', word: 'eloquence · 雄辩' },
];

function greDailyForDate(snapshot: StudySnapshot, date: string): GreDailyStats {
  const saved = snapshot.greDaily;
  if (saved?.date === date) return saved;
  const archived = snapshot.greHistory?.[date];
  const proof = snapshot.checkins?.[date]?.gre;
  if (proof && proof.answered >= (archived?.answered ?? 0)) return { date, ...proof };
  return { date, banks: [], ...(archived ?? { answered: 0, correct: 0, durationMs: 0 }) };
}

export function recordGreDaily(snapshot: StudySnapshot, entry: { bankTitle: string; correct: boolean; durationMs: number }, now = Date.now()): GreDailyStats {
  const current = greDailyForDate(snapshot, dailyProgress(snapshot, now).date);
  const previous = snapshot.greDaily;
  if (previous?.answered && previous.date !== current.date) {
    const history = { ...snapshot.greHistory, [previous.date]: greCounts(previous) };
    delete history[current.date];
    snapshot.greHistory = Object.fromEntries(Object.entries(history).sort(([a], [b]) => a.localeCompare(b)).slice(-HISTORY_LIMIT));
  }
  const banks = current.banks.includes(entry.bankTitle)
    ? current.banks
    : [...current.banks, entry.bankTitle].slice(0, 20);
  const next: GreDailyStats = {
    date: current.date,
    answered: current.answered + 1,
    correct: current.correct + Number(entry.correct),
    durationMs: current.durationMs + Math.max(0, Math.round(entry.durationMs)),
    banks,
  };
  snapshot.greDaily = next;
  return next;
}

export function recordSpeaking(snapshot: StudySnapshot, seconds: number, now = Date.now()) {
  if (!Number.isFinite(seconds) || seconds < 10) return false;
  const date = dailyProgress(snapshot, now).date;
  const count = Math.max(snapshot.speakingHistory?.[date] ?? 0, snapshot.checkins?.[date]?.speaking ?? 0);
  const entries = { ...snapshot.speakingHistory, [date]: count + 1 };
  snapshot.speakingHistory = Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)).slice(-HISTORY_LIMIT));
  return true;
}

export function checkinStreak(checkins: Readonly<Record<string, DailyCheckin>> | undefined, date: string) {
  if (!checkins) return 1;
  let cursor = studyDay(date) - 1;
  let streak = 1;
  while (Number.isFinite(cursor)) {
    const previous = checkins[new Date(cursor * 86_400_000).toISOString().slice(0, 10)];
    if (!previous) break;
    // Once every retained record is consecutive, the oldest proof carries the earlier streak.
    if (streak === HISTORY_LIMIT) return streak + previous.streak;
    streak += 1;
    cursor -= 1;
  }
  return streak;
}

export function resolveDailyBadge(checkin: Pick<DailyCheckin, 'modes' | 'streak' | 'vocab' | 'gre'>) {
  const both = checkin.modes.includes('vocab') && checkin.modes.includes('gre');
  const greAcc = checkin.gre.answered ? checkin.gre.correct / checkin.gre.answered : 0;
  if (both && greAcc >= 0.85) return '词题双绝 · Grand Lexicon Scholar';
  if (both) return '双线全勤 · Dual-Track Finisher';
  if (checkin.streak >= 14) return '坚毅攀登者 · Ironclad Climber';
  if (checkin.streak >= 7) return '步履不停 · Seven-Day Ascent';
  if (checkin.modes.includes('vocab') && checkin.vocab.quizTotal > 0 && checkin.vocab.quizCorrect === checkin.vocab.quizTotal) {
    return '零失误记忆 · Flawless Recall';
  }
  if (checkin.modes.includes('vocab')) return '词汇筑基者 · Lexicon Builder';
  if (checkin.modes.includes('speaking')) return '开口练习者 · Confident Speaker';
  if (greAcc >= 0.8) return '逻辑破局者 · Logic Tactician';
  return '刷题突破者 · Practice Pathfinder';
}

export function certificateCode(checkin: Pick<DailyCheckin, 'date' | 'streak' | 'vocab' | 'gre' | 'speaking'>) {
  const seed = `${checkin.date}-${checkin.streak}-${checkin.vocab.normal}-${checkin.vocab.review}-${checkin.gre.answered}`
    + (checkin.speaking ? `-${checkin.speaking}` : '');
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const suffix = (hash >>> 0).toString(16).toUpperCase().padStart(4, '0').slice(-4);
  return `LS-${checkin.date.replace(/-/g, '')}-${suffix}`;
}

function quoteIndex(date: string) {
  let sum = 0;
  for (let i = 0; i < date.length; i += 1) sum += date.charCodeAt(i) * (i + 1);
  return sum % DAILY_QUOTES.length;
}

function formatDurationText(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m} 分 ${String(s).padStart(2, '0')} 秒`;
}

function checkinQuizResults(snapshot: StudySnapshot, date: string, terms: readonly VocabularyWord[]) {
  const saved = snapshot.quiz;
  if (!isRecord(saved) || saved.date !== date || !isRecord(saved.round)) return [];
  const { queue, results } = saved.round;
  if (!Array.isArray(results)) return [];
  // Deleting a deck leaves the saved quiz untouched until it is reopened. Some
  // dashboard callers skip loading word definitions, so fall back to stored IDs.
  const ids = new Set(terms.map(word => word.id));
  if (Array.isArray(queue) && !ids.size) {
    for (const deck of Object.values(snapshot.decks)) {
      if (!isRecord(deck) || !isRecord(deck.learnedToday) || deck.learnedToday.date !== date ||
          !Array.isArray(deck.learnedToday.ids)) continue;
      for (const id of deck.learnedToday.ids) if (typeof id === 'string') ids.add(id);
    }
  }
  return results.filter((value, i): value is boolean =>
    typeof value === 'boolean' && (!Array.isArray(queue) || ids.has(queue[i])));
}

export function evaluateCheckin(snapshot: StudySnapshot, dueReviewsCount: number, learnedTodayTerms: readonly VocabularyWord[], now = Date.now()) {
  const day = dailyProgress(snapshot, now);
  const gre = greDailyForDate(snapshot, day.date);
  const greGoal = snapshot.greGoal ?? PLAN_DEFAULTS.greGoal;
  const vocabDone = !!snapshot.plan && day.normal >= snapshot.plan.newWords &&
    (dueReviewsCount === 0 || day.review >= snapshot.plan.reviews);
  const greDone = gre.answered >= greGoal;
  const existing = snapshot.checkins?.[day.date] ?? null;
  const speaking = Math.max(snapshot.speakingHistory?.[day.date] ?? 0, existing?.speaking ?? 0);
  const eligible = vocabDone || greDone || speaking > 0;

  const quizResults = checkinQuizResults(snapshot, day.date, learnedTodayTerms);
  const quizTotal = quizResults.length;
  const quizCorrect = quizResults.filter(Boolean).length;

  const modes: DailyCheckin['modes'] = [];
  if (speaking) modes.push('speaking');
  if (vocabDone || existing?.modes.includes('vocab')) modes.push('vocab');
  if (greDone || existing?.modes.includes('gre')) modes.push('gre');

  const canRefresh = !!existing && (
    modes.length > existing.modes.length ||
    speaking > (existing.speaking ?? 0) ||
    gre.answered > existing.gre.answered ||
    day.normal > existing.vocab.normal ||
    day.review > existing.vocab.review ||
    quizTotal > existing.vocab.quizTotal
  );

  function buildCheckin(): DailyCheckin {
    const sampleTerms = learnedTodayTerms.slice(0, 5).map((word) => {
      const def = word.senses[0]?.meaning ?? word.lines[0] ?? '';
      return def ? `${word.term} · ${def}` : word.term;
    });
    const finalSample = sampleTerms.length ? sampleTerms : (existing?.vocab.sampleTerms ?? []);
    const streak = existing?.streak ?? checkinStreak(snapshot.checkins, day.date);
    const savedVocab = existing?.vocab;
    const useSavedQuiz = savedVocab && savedVocab.quizTotal >= quizTotal;
    const vocab = {
      normal: Math.max(day.normal, savedVocab?.normal ?? 0),
      review: Math.max(day.review, savedVocab?.review ?? 0),
      quizTotal: useSavedQuiz ? savedVocab.quizTotal : quizTotal,
      quizCorrect: useSavedQuiz ? savedVocab.quizCorrect : quizCorrect,
      sampleTerms: finalSample,
    };
    const greStats = existing && existing.gre.answered >= gre.answered ? existing.gre : {
      answered: gre.answered, correct: gre.correct, durationMs: gre.durationMs, banks: gre.banks,
    };
    const draft = { modes, streak, vocab, gre: greStats, ...(speaking ? { speaking } : {}) };
    return {
      date: day.date,
      checkedAt: new Date(now).toISOString(),
      ...draft,
      badge: resolveDailyBadge(draft),
    };
  }

  const newLeft = Math.max(0, (snapshot.plan?.newWords ?? 0) - day.normal);
  const reviewLeft = Math.max(0, Math.min(dueReviewsCount, (snapshot.plan?.reviews ?? 0) - day.review));
  const greLeft = Math.max(0, greGoal - gre.answered);
  const remaining = [newLeft && `新学 ${newLeft} 词`, reviewLeft && `复习 ${reviewLeft} 词`].filter(Boolean).join('、');
  const subtitle = existing
    ? `连续打卡 ${existing.streak} 天 · ${canRefresh ? '有新的学习成果，可以更新证明' : existing.badge}`
    : eligible ? `${[vocabDone && '背单词', greDone && 'GRE 刷题', speaking && '雅思口语'].filter(Boolean).join('、')}已达标，可以领取学习完成证明。`
    : snapshot.plan?.reviews ? `再${remaining}，或再答 ${greLeft} 道 GRE 题即可打卡。口语作答满 10 秒也可打卡。`
    : `再答 ${greLeft} 道 GRE 题、${snapshot.plan ? '恢复并完成' : '设置并完成'}词汇计划或口语作答满 10 秒即可打卡。`;
  return { date: day.date, day, gre, greGoal, speaking, vocabDone, greDone, eligible, existing, canRefresh, buildCheckin, subtitle, reviewLeft };
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function renderCertificatePng(checkin: DailyCheckin, userLabel: string, quote: { en: string; zh: string; word: string }) {
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 760;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建图片');

  // Background gradient (Oxford Slate)
  const bg = ctx.createLinearGradient(0, 0, 1200, 760);
  bg.addColorStop(0, '#11141B');
  bg.addColorStop(1, '#182235');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1200, 760);

  // Subtle ambient glow
  const glow = ctx.createRadialGradient(980, 140, 20, 980, 140, 420);
  glow.addColorStop(0, 'rgba(56, 189, 248, 0.16)');
  glow.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 1200, 760);

  // Outer frame border
  drawRoundedRect(ctx, 36, 36, 1128, 688, 28);
  ctx.fillStyle = 'rgba(24, 28, 38, 0.92)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.35)';
  ctx.stroke();

  // Inner subtle hairline
  drawRoundedRect(ctx, 50, 50, 1100, 660, 20);
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.18)';
  ctx.stroke();

  // Header brand
  ctx.fillStyle = '#38BDF8';
  ctx.font = '700 18px Inter, system-ui, sans-serif';
  ctx.fillText('LEXISTEP · DAILY COMPLETION PROOF', 84, 108);

  ctx.fillStyle = '#EDF0F5';
  ctx.font = '700 38px Inter, PingFang SC, sans-serif';
  ctx.fillText('学习完成证明', 84, 156);

  ctx.fillStyle = '#A3ACBE';
  ctx.font = '500 18px Inter, PingFang SC, sans-serif';
  ctx.fillText(`${checkin.date}  ·  ${userLabel}  ·  凭证 ${certificateCode(checkin)}`, 84, 194, 800);

  // Streak & Badge pill
  drawRoundedRect(ctx, 84, 218, 750, 46, 12);
  ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.35)';
  ctx.stroke();
  ctx.fillStyle = '#FBBF24';
  ctx.font = '600 19px Inter, PingFang SC, sans-serif';
  ctx.fillText(`★ 连续打卡 ${checkin.streak} 天  ·  ${checkin.badge}` + (checkin.speaking ? ` · 雅思口语 ${checkin.speaking} 次` : ''), 104, 248, 710);

  // Circular Seal on top right
  ctx.save();
  ctx.translate(1010, 160);
  ctx.rotate(-0.18);
  ctx.beginPath();
  ctx.arc(0, 0, 74, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(245, 158, 11, 0.10)';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#F59E0B';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 62, 0, Math.PI * 2);
  ctx.lineWidth = 1.2;
  ctx.setLineDash([4, 4]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#FBBF24';
  ctx.font = '700 13px Inter, sans-serif';
  ctx.fillText('LEXISTEP', 0, -20);
  ctx.font = '700 20px Inter, sans-serif';
  ctx.fillText('VERIFIED', 0, 6);
  ctx.font = '600 13px monospace';
  ctx.fillText(checkin.date, 0, 30);
  ctx.restore();

  // Two summary cards
  const cards = [
    {
      x: 84,
      title: '背单词成果',
      main: `新学 ${checkin.vocab.normal} 词 · 复习 ${checkin.vocab.review} 词`,
      sub: checkin.vocab.quizTotal
        ? `今日检测：${checkin.vocab.quizCorrect} / ${checkin.vocab.quizTotal}（${Math.round(100 * checkin.vocab.quizCorrect / checkin.vocab.quizTotal)}%）`
        : checkin.vocab.sampleTerms.length ? `今日掌握 · ${checkin.vocab.sampleTerms.slice(0, 3).map((t) => t.split(' · ')[0]).join(' / ')}`
        : checkin.modes.includes('vocab') ? '已完成今日词汇计划' : '今日词汇计划未达标',
      done: checkin.modes.includes('vocab'),
    },
    {
      x: 616,
      title: 'GRE 刷题成果',
      main: checkin.gre.answered ? `完成 ${checkin.gre.answered} 题 · 正确 ${checkin.gre.correct} 题` : '今日暂未刷题',
      sub: checkin.gre.answered
        ? `正确率 ${Math.round(100 * checkin.gre.correct / checkin.gre.answered)}% · 用时 ${formatDurationText(checkin.gre.durationMs)}`
        : '词汇达标同样可点亮今日打卡',
      done: checkin.modes.includes('gre'),
    },
  ];
  for (const card of cards) {
    drawRoundedRect(ctx, card.x, 296, 500, 176, 18);
    ctx.fillStyle = '#212634';
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = card.done ? 'rgba(56, 189, 248, 0.36)' : '#2B3142';
    ctx.stroke();
    ctx.fillStyle = card.done ? '#38BDF8' : '#A3ACBE';
    ctx.font = '600 17px Inter, PingFang SC, sans-serif';
    ctx.fillText(`${card.title}${card.done ? '  ✓ 已达标' : ''}`, card.x + 26, 336);
    ctx.fillStyle = '#EDF0F5';
    ctx.font = '700 26px Inter, PingFang SC, sans-serif';
    ctx.fillText(card.main, card.x + 26, 386, 448);
    ctx.fillStyle = '#A3ACBE';
    ctx.font = '400 17px Inter, PingFang SC, sans-serif';
    ctx.fillText(card.sub.slice(0, 38), card.x + 26, 434, 448);
  }

  // Quote box
  drawRoundedRect(ctx, 84, 506, 1032, 160, 18);
  ctx.fillStyle = 'rgba(2, 132, 199, 0.08)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
  ctx.stroke();
  ctx.fillStyle = '#FBBF24';
  ctx.font = '600 16px Inter, PingFang SC, sans-serif';
  ctx.fillText(`今日词签  ·  ${quote.word}`, 112, 546);
  ctx.fillStyle = '#EDF0F5';
  ctx.font = '600 22px Georgia, serif';
  ctx.fillText(`“${quote.en}”`, 112, 592);
  ctx.fillStyle = '#A3ACBE';
  ctx.font = '400 18px Inter, PingFang SC, sans-serif';
  ctx.fillText(quote.zh, 112, 634);

  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
}

export function renderCheckinHistory(row: HTMLElement, checkins: StudySnapshot['checkins'], open: (record: DailyCheckin) => void) {
  const recent = Object.values(checkins ?? {}).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 7);
  row.hidden = !recent.length;
  row.replaceChildren();
  if (!recent.length) return;
  const label = document.createElement('span');
  label.className = 'checkin-history-label';
  label.textContent = '近期打卡证明';
  row.append(label);
  for (const item of recent) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'checkin-history-pill';
    button.textContent = `✓ ${item.date.slice(5)}`;
    button.title = `${item.date} · ${item.badge}`;
    button.setAttribute('aria-label', `查看 ${item.date} 的学习证明`);
    button.addEventListener('click', () => open(item));
    row.append(button);
  }
}

export function showCheckinModal(checkin: DailyCheckin, userLabel: string) {
  document.querySelector('.checkin-dialog')?.remove();
  const dialog = document.createElement('dialog');
  dialog.className = 'checkin-dialog';
  dialog.setAttribute('aria-labelledby', 'checkin-cert-title');
  let qIndex = quoteIndex(checkin.date);
  const certId = certificateCode(checkin);
  const vocabQuizRate = checkin.vocab.quizTotal ? `${Math.round(100 * checkin.vocab.quizCorrect / checkin.vocab.quizTotal)}%` : '—';
  const greAcc = checkin.gre.answered ? `${Math.round(100 * checkin.gre.correct / checkin.gre.answered)}%` : '—';

  dialog.innerHTML = `
    <div class="checkin-cert">
      <div class="checkin-cert-top">
        <div>
          <span class="checkin-eyebrow">LEXISTEP · DAILY COMPLETION PROOF</span>
          <h2 id="checkin-cert-title" tabindex="-1" autofocus>学习完成证明</h2>
          <p class="checkin-meta"></p>
        </div>
        <div class="checkin-seal" aria-hidden="true">
          <span>LEXISTEP</span>
          <strong>VERIFIED</strong>
          <small>${checkin.date}</small>
        </div>
      </div>

      <div class="checkin-badge-row">
        <span class="checkin-streak-pill">★ 连续打卡 ${checkin.streak} 天</span>
        <span class="checkin-rank-pill"></span>
        ${checkin.modes.includes('vocab') ? '<span class="checkin-mode-pill">✓ 背单词计划达成</span>' : ''}
        ${checkin.modes.includes('gre') ? '<span class="checkin-mode-pill">✓ 刷题计划达成</span>' : ''}
        ${checkin.speaking ? `<span class="checkin-mode-pill">✓ 雅思口语 ${checkin.speaking} 次</span>` : ''}
      </div>

      <div class="checkin-stats-grid">
        <section class="checkin-stat-box">
          <h3>背单词完成情况</h3>
          <p class="checkin-stat-main">新学 <strong>${checkin.vocab.normal}</strong> 词 · 复习 <strong>${checkin.vocab.review}</strong> 词</p>
          <p class="checkin-stat-sub">今日检测：${checkin.vocab.quizTotal ? `${checkin.vocab.quizCorrect} / ${checkin.vocab.quizTotal}（${vocabQuizRate}）` : '暂未检测'}</p>
          ${checkin.vocab.sampleTerms.length ? '<div class="checkin-word-chips" id="checkin-words"></div>' : ''}
        </section>
        <section class="checkin-stat-box">
          <h3>GRE 刷题完成情况</h3>
          <p class="checkin-stat-main">${checkin.gre.answered ? `作答 <strong>${checkin.gre.answered}</strong> 题 · 对 <strong>${checkin.gre.correct}</strong> 题` : '今日暂未提交 GRE 题'}</p>
          <p class="checkin-stat-sub">${checkin.gre.answered ? `正确率 ${greAcc} · 累计用时 ${formatDurationText(checkin.gre.durationMs)}` : '完成任意每日计划即可获得证明'}</p>
          ${checkin.gre.banks.length ? `<p class="checkin-stat-banks" id="checkin-banks"></p>` : ''}
        </section>
      </div>

      <blockquote class="checkin-quote">
        <div class="checkin-quote-head">
          <span id="checkin-quote-word"></span>
          <button type="button" class="text-button" id="checkin-next-quote">换一句</button>
        </div>
        <p class="checkin-quote-en" id="checkin-quote-en"></p>
        <p class="checkin-quote-zh" id="checkin-quote-zh"></p>
      </blockquote>

      <p id="checkin-export-status" role="status" hidden></p>
      <textarea aria-label="打卡战报" rows="5" readonly hidden></textarea>
      <div class="dialog-actions checkin-actions">
        <button type="button" class="outline-button" id="checkin-copy">复制战报</button>
        <button type="button" class="primary-button" id="checkin-download">保存证明图片 (PNG)</button>
        <button type="button" class="outline-button" id="checkin-close">关闭</button>
      </div>
    </div>
  `;

  element(dialog, '.checkin-meta').textContent = `${checkin.date} · ${userLabel} · 编号 ${certId}`;
  element(dialog, '.checkin-rank-pill').textContent = checkin.badge;

  const wordsWrap = dialog.querySelector('#checkin-words');
  if (wordsWrap) {
    for (const entry of checkin.vocab.sampleTerms) {
      const chip = document.createElement('span');
      chip.className = 'checkin-word-chip';
      chip.textContent = entry;
      wordsWrap.append(chip);
    }
  }
  const banksEl = dialog.querySelector('#checkin-banks');
  if (banksEl) banksEl.textContent = `练习题库：${checkin.gre.banks.join('、')}`;

  function renderQuote() {
    const q = DAILY_QUOTES[qIndex % DAILY_QUOTES.length];
    dialog.querySelector('#checkin-quote-word')!.textContent = `今日词签 · ${q.word}`;
    dialog.querySelector('#checkin-quote-en')!.textContent = `“${q.en}”`;
    dialog.querySelector('#checkin-quote-zh')!.textContent = q.zh;
  }
  renderQuote();

  dialog.querySelector('#checkin-next-quote')?.addEventListener('click', () => {
    qIndex = (qIndex + 1) % DAILY_QUOTES.length;
    renderQuote();
  });
  const status = element(dialog, '#checkin-export-status');
  const fallback = element<HTMLTextAreaElement>(dialog, 'textarea');
  dialog.querySelector('#checkin-download')?.addEventListener('click', async () => {
    try {
      const blob = await renderCertificatePng(checkin, userLabel, DAILY_QUOTES[qIndex % DAILY_QUOTES.length]);
      if (!blob) throw new Error('无法导出图片');
      downloadBlob(blob, `lexistep-checkin-${checkin.date}.png`);
      status.hidden = true;
    } catch {
      status.hidden = false;
      status.textContent = '当前浏览器无法导出图片，请复制战报或截图保存。';
    }
  });
  const copyBtn = dialog.querySelector<HTMLButtonElement>('#checkin-copy')!;
  copyBtn.addEventListener('click', async () => {
    const q = DAILY_QUOTES[qIndex % DAILY_QUOTES.length];
    const summary = [
      `【LexiStep 每日学习打卡】${checkin.date}（${certId}）`,
      `称号：${checkin.badge} · 连续打卡 ${checkin.streak} 天`,
      `背单词：新学 ${checkin.vocab.normal} 词，复习 ${checkin.vocab.review} 词`,
      checkin.vocab.quizTotal ? `今日检测答对 ${checkin.vocab.quizCorrect} / ${checkin.vocab.quizTotal} 词` : '',
      checkin.gre.answered ? `GRE 刷题：作答 ${checkin.gre.answered} 题，正确率 ${greAcc}` : '',
      checkin.speaking ? `雅思口语：达标 ${checkin.speaking} 次` : '',
      `“${q.en}” — ${q.zh}`,
    ].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(summary);
      fallback.hidden = status.hidden = true;
      copyBtn.textContent = '✓ 已复制';
      setTimeout(() => { copyBtn.textContent = '复制战报'; }, 2000);
    } catch {
      fallback.hidden = status.hidden = false;
      status.textContent = '浏览器未允许自动复制，请手动复制以下战报。';
      fallback.value = summary;
      fallback.select();
    }
  });
  dialog.querySelector('#checkin-close')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
