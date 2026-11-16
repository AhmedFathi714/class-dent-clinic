import type { Page } from '@playwright/test'

function installSafeBrowserTimer() {
  const maxBrowserTimerDelayMs = 2_147_000_000
  const originalSetTimeout = window.setTimeout.bind(window)
  window.setTimeout = (handler: TimerHandler, delay = 0, ...args: unknown[]) => originalSetTimeout(
    handler,
    Math.min(Math.max(Number(delay) || 0, 0), maxBrowserTimerDelayMs),
    ...args,
  )
}

export async function setHistoricalBusinessClock(page: Page, instant: Date) {
  await page.clock.setFixedTime(instant)
  await page.addInitScript(installSafeBrowserTimer)
  await page.evaluate(installSafeBrowserTimer)
}
