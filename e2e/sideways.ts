import type { Page } from '@playwright/test'

/**
 * Everything on the page a finger can drag sideways: the page itself and every box wider than its own window
 * (owner, 04.12.2026: «страницы катаются налево и направо»). Empty when nothing moves.
 */
export function sideways(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = []
    const root = document.documentElement
    if (root.scrollWidth > root.clientWidth) found.push(`page +${root.scrollWidth - root.clientWidth}`)
    for (const element of document.querySelectorAll('body *')) {
      const style = getComputedStyle(element)
      if (!/auto|scroll/.test(style.overflowX) || element.scrollWidth <= element.clientWidth + 1 || !element.getClientRects().length) continue
      found.push(`${element.tagName.toLowerCase()}.${String(element.getAttribute('class') ?? '').split(/\s+/).slice(0, 2).join('.')} ${element.clientWidth}→${element.scrollWidth}`)
    }
    return found
  })
}
