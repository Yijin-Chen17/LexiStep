export function element<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const match = root.querySelector<T>(selector);
  if (!match) throw new Error(`找不到界面元素 ${selector}`);
  return match;
}
