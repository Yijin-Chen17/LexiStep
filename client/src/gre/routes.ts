const idPattern = '[a-zA-Z0-9_-]{1,96}';
export const bankRoute = new RegExp(`^gre/bank/(${idPattern})$`);
export const draftRoute = new RegExp(`^gre/draft/(${idPattern})$`);
export const practiceRoute = new RegExp(`^gre/practice/(${idPattern})/(${idPattern})$`);

export function greRouteInfo(route: string) {
  const [path] = route.split('?', 2);
  if (path !== 'gre' && !path.startsWith('gre/')) return null;
  const practice = practiceRoute.exec(path);
  const title = path === 'gre/import' ? '导入题包' : path === 'gre/pdf' ? '导入 PDF'
    : draftRoute.test(path) ? '校对 PDF 题目' : bankRoute.test(path) ? '练习设置'
      : practice ? '答题与报告' : 'GRE 刷题';
  return { title, practice: !!practice, back: practice ? `#gre/bank/${practice[1]}` : '#gre' };
}
