// Browser-Tests (npm run test:browser), Beschreibung: docs/ARCHITECTURE.md, „Browser-Tests“
import { defineConfig } from '@playwright/test';

const { CI, LEGGIO_FIREFOX, LEGGIO_CHROMIUM } = process.env;
// Kleiner Laptop mit 200 % Skalierung
const screen = { viewport: { width: 1440, height: 780 }, deviceScaleFactor: 2, locale: 'de-DE' };

export default defineConfig({
  testDir: 'test/browser',
  testMatch: '*.spec.mjs',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 2,
  forbidOnly: !!CI,
  reporter: CI ? [['list'], ['github']] : 'list',
  use: { ...screen, actionTimeout: 15_000, screenshot: 'only-on-failure' },
  projects: [
    // Das installierte Firefox, kein eigens gebautes: so, wie es auf dem Rechner läuft
    { name: 'firefox', use: { browserName: 'firefox', channel: 'moz-firefox', launchOptions: { executablePath: LEGGIO_FIREFOX || undefined } } },
    { name: 'edge', use: { browserName: 'chromium', channel: LEGGIO_CHROMIUM ? undefined : 'msedge', launchOptions: { executablePath: LEGGIO_CHROMIUM || undefined } } },
  ],
});
