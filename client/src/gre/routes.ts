const idPattern = '[a-zA-Z0-9_-]{1,96}';
export const bankRoute = new RegExp(`^gre/bank/(${idPattern})$`);
export const draftRoute = new RegExp(`^gre/draft/(${idPattern})$`);
export const practiceRoute = new RegExp(`^gre/practice/(${idPattern})/(${idPattern})$`);

export function greRouteInfo(route: string) {
  const [path] = route.split('?', 2);
  if (path !== 'gre' && !path.startsWith('gre/')) return null;
  const practice = practiceRoute.exec(path);
  return { practice: !!practice, back: practice ? `#gre/bank/${practice[1]}` : '#gre' };
}
