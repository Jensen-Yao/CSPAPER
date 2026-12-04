// Canvas 与 SVG 共用色板。与 styles.css 的 --chart-* 同步。
export const CHART_LIGHT = ['#1461d4', '#23747e', '#386e4a', '#86601c', '#a14c5e', '#536ba7', '#795ba1', '#687946']
export const CHART_DARK = ['#77acff', '#6fc5cc', '#83c79e', '#ddb573', '#e894a8', '#9aafea', '#c3a4ed', '#aaba7c']

export const isDarkUI = (): boolean => document.documentElement.getAttribute('data-theme') === 'dark'

export const chart8 = (): string[] => (isDarkUI() ? CHART_DARK : CHART_LIGHT)

/** 分类名 → 稳定索引色（同分类永远同色，浅深主题自适应） */
export const catColor = (cats: string[], c: string): string => {
  const pal = chart8()
  return pal[Math.max(0, cats.indexOf(c)) % pal.length]
}
