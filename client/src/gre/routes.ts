import { BANK_CATEGORIES, type BankCategory } from '../../../shared/gre-bank.ts';

export const categoryRoutes = { gre: 'exams', 'ielts-reading': 'ielts', 'ielts-listening': 'ielts/listening' } as const;

export function hubCategory(route: string): BankCategory | undefined {
  if (route === 'gre') return 'gre';
  return (Object.keys(categoryRoutes) as BankCategory[]).find(key => categoryRoutes[key] === route);
}

export function categoryOptions(category?: BankCategory) {
  return Object.entries(BANK_CATEGORIES).map(([id, name]) =>
    `<option value="${id}"${id === category ? ' selected' : ''}>${name}</option>`).join('');
}

export function examNavigation(active: BankCategory | 'speaking' | 'writing') {
  const ielts = active !== 'gre';
  const link = (route: string, label: string, current: boolean) =>
    `<a href="#${route}"${current ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<div class="exam-navigation">
    <nav aria-label="考试分类">${link(categoryRoutes.gre, 'GRE', !ielts)}${link(categoryRoutes['ielts-reading'], '雅思 IELTS', ielts)}</nav>
    ${ielts ? `<nav aria-label="雅思专项">
      ${link(categoryRoutes['ielts-reading'], '阅读', active === 'ielts-reading')}
      ${link(categoryRoutes['ielts-listening'], '听力', active === 'ielts-listening')}
      ${link('ielts/writing', '写作', active === 'writing')}
      ${link('speaking', '口语', active === 'speaking')}
    </nav>` : ''}
  </div>`;
}

const idPattern = '[a-zA-Z0-9_-]{1,96}';
export const bankRoute = new RegExp(`^gre/bank/(${idPattern})$`);
export const draftRoute = new RegExp(`^gre/draft/(${idPattern})$`);
export const practiceRoute = new RegExp(`^gre/practice/(${idPattern})/(${idPattern})$`);

export function greRouteInfo(route: string) {
  const [path] = route.split('?', 2);
  if (path === 'ielts/writing') return { title: '雅思写作', navPage: 'ielts-writing', practice: false, back: '#ielts' };
  const category = hubCategory(path);
  if (!category && !path.startsWith('gre/')) return null;
  const practice = practiceRoute.exec(path);
  const title = path === 'gre/import' ? '导入题包' : path === 'gre/pdf' ? '导入 PDF'
    : draftRoute.test(path) ? '校对 PDF 题目' : bankRoute.test(path) ? '练习设置'
      : practice ? '答题与报告' : category && category !== 'gre' ? BANK_CATEGORIES[category] : 'GRE 题库';
  return { title, navPage: category ?? 'exams', practice: !!practice, back: practice ? `#gre/bank/${practice[1]}` : '#exams' };
}
