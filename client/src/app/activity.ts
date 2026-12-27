import type { DailyCheckin, StudySnapshot } from '../../../shared/study-snapshot.ts';
import { element } from '../dom.ts';
import { studyDay } from '../vocabulary/review.ts';

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];

function dateAt(day: number) {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

export function calendarMonth(month: string) {
  const first = studyDay(`${month}-01`);
  const next = new Date(first * 86_400_000);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const end = next.getTime() / 86_400_000;
  return {
    previous: dateAt(first - 1).slice(0, 7),
    next: dateAt(end).slice(0, 7),
    offset: (new Date(first * 86_400_000).getUTCDay() + 6) % 7,
    dates: Array.from({ length: end - first }, (_, index) => dateAt(first + index)),
  };
}

// Counts on a certificate reflect when it was issued. Later practice on the same date
// can increase the totals, so merge by maximum rather than summing duplicate sources.
export function activitySummary(snapshot: StudySnapshot, today: string) {
  const active = new Set<string>();
  function getDay(date: string) {
    const checkin = snapshot.checkins?.[date];
    const words = snapshot.daily?.date === date ? snapshot.daily : snapshot.history?.[date];
    const gre = snapshot.greDaily?.date === date ? snapshot.greDaily : snapshot.greHistory?.[date];
    const normal = Math.max(words?.normal ?? 0, checkin?.vocab.normal ?? 0);
    const review = Math.max(words?.review ?? 0, checkin?.vocab.review ?? 0);
    const answered = Math.max(gre?.answered ?? 0, checkin?.gre.answered ?? 0);
    const speaking = Math.max(snapshot.speakingHistory?.[date] ?? 0, checkin?.speaking ?? 0);
    return { date, normal, review, answered, ...(speaking ? { speaking } : {}), checkin, total: normal + review, label: date.slice(5) };
  }
  const dates = new Set([
    ...Object.keys(snapshot.history ?? {}), ...Object.keys(snapshot.greHistory ?? {}), ...Object.keys(snapshot.speakingHistory ?? {}),
    ...Object.keys(snapshot.checkins ?? {}), snapshot.daily?.date, snapshot.greDaily?.date,
  ]);
  for (const date of dates) {
    if (!date || date > today) continue;
    const day = getDay(date);
    if (day.total || day.answered || day.speaking || day.checkin) active.add(date);
  }
  const now = studyDay(today);
  let cursor = active.has(today) ? now : now - 1;
  let streak = 0;
  while (active.has(dateAt(cursor--))) streak++;
  const recentDays = Array.from({ length: 7 }, (_, idx) => getDay(dateAt(now - 6 + idx)));
  return { getDay, today, active, studyDays: active.size, streak, recentDays };
}

type Activity = ReturnType<typeof activitySummary>;
type Day = ReturnType<Activity['getDay']>;

function summary(day: Day) {
  return `新学 ${day.normal} 词 · 复习 ${day.review} 词 · GRE ${day.answered} 题` + (day.speaking ? ` · 口语 ${day.speaking} 次` : '');
}

function dayButton(activity: Activity, day: Day, week: boolean) {
  const button = document.createElement('button');
  button.type = 'button';
  const today = day.date === activity.today;
  const studied = activity.active.has(day.date);
  const future = day.date > activity.today;
  const state = day.checkin ? '已打卡' : studied ? '已学习，未打卡' : future ? '尚未开始' : '未打卡';
  button.className = 'activity-day';
  button.classList.toggle('is-active', studied);
  button.classList.toggle('is-checked', !!day.checkin);
  if (today) button.setAttribute('aria-current', 'date');
  button.disabled = !(studied || today);
  button.title = `${day.date} · ${state}${studied ? ' · ' + summary(day) : ''}`;
  button.setAttribute('aria-label', button.title);
  const label = document.createElement('span');
  label.textContent = week && today ? '今天' : String(Number(day.date.slice(8)));
  const mark = document.createElement('span');
  mark.textContent = day.checkin ? '✓' : studied ? '•' : '';
  mark.setAttribute('aria-hidden', 'true');
  button.append(label, mark);
  return button;
}

export function renderWeek(row: HTMLElement, activity: Activity, open: (date: string) => void) {
  for (const day of activity.recentDays) {
    const button = dayButton(activity, day, true);
    button.onclick = () => open(day.date);
    row.append(button);
  }
}

export function showActivityCalendar(activity: Activity, open: (record: DailyCheckin) => void, initial = activity.today) {
  const dialog = document.createElement('dialog');
  dialog.className = 'activity-dialog';
  dialog.setAttribute('aria-labelledby', 'calendar-title');
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="calendar-title">打卡日历</h2>
    <button type="button" class="text-button" id="calendar-close">关闭</button></div>
    <div class="calendar-navigation"><button class="outline-button" id="calendar-back" type="button">上月</button>
      <strong aria-live="polite"></strong><button class="outline-button" id="calendar-forward" type="button">下月</button></div>
    <div class="calendar-grid" aria-hidden="true">${weekdays.map((w) => `<span>${w}</span>`).join('')}</div>
    <div class="calendar-grid" id="calendar-days"></div>
    <p id="calendar-stats"></p>
    <div class="calendar-detail" aria-live="polite"><strong></strong><p></p>
      <button type="button" class="outline-button" id="calendar-proof">查看当日证明</button></div>`;
  const grid = element(dialog, '#calendar-days');
  const prev = element<HTMLButtonElement>(dialog, '#calendar-back');
  const next = element<HTMLButtonElement>(dialog, '#calendar-forward');
  const firstMonth = [...activity.active, activity.today].sort()[0].slice(0, 7);
  function select(day: Day, button?: HTMLButtonElement) {
    grid.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
    button?.setAttribute('aria-pressed', 'true');
    const detail = element(dialog, '.calendar-detail');
    const record = day.checkin;
    element(detail, 'strong').textContent = `${day.date} · ${record ? '已打卡' : '未打卡'}`;
    element(detail, 'p').textContent = summary(day);
    const proof = element<HTMLButtonElement>(detail, '#calendar-proof');
    proof.hidden = !record;
    proof.onclick = () => record && open(record);
  }
  function render(month: string, date?: string) {
    const info = calendarMonth(month);
    prev.disabled = month <= firstMonth;
    next.disabled = month >= activity.today.slice(0, 7);
    prev.onclick = () => render(info.previous);
    next.onclick = () => render(info.next);
    element(dialog, '.calendar-navigation strong').textContent = `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`;
    grid.replaceChildren();
    const active = info.dates.filter((d) => activity.active.has(d));
    const target = date ?? active.at(-1) ?? info.dates[0];
    let checked = 0;
    for (const d of info.dates) {
      const day = activity.getDay(d);
      if (day.checkin) checked++;
      const button = dayButton(activity, day, false);
      if (!grid.childElementCount) button.style.gridColumnStart = String(info.offset + 1);
      if (!button.disabled) button.setAttribute('aria-pressed', 'false');
      button.onclick = () => select(day, button);
      grid.append(button);
      if (d === target) select(day, button.disabled ? undefined : button);
    }
    element(dialog, '#calendar-stats').textContent = `本月学习 ${active.length} 天 · 打卡 ${checked} 天　✓ 已打卡　• 仅学习`;
  }
  render(initial.slice(0, 7), initial);
  element(dialog, '#calendar-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();
}
