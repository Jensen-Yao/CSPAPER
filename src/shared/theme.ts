export type ResolvedTheme = 'light' | 'dark'
export type Theme = ResolvedTheme | 'system'

export const DEFAULT_THEME: Theme = 'light'
export const BRAND_BLUE = '#1461d4'

// Match the renderer's shell and text tokens while Chromium is starting up.
export const DESKTOP_WINDOW_COLORS: Record<ResolvedTheme, { color: string; symbolColor: string }> = {
  light: { color: '#f2f6fc', symbolColor: '#13233b' },
  dark: { color: '#152235', symbolColor: '#e8f0ff' }
}
