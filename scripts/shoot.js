'use strict';

const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright-core');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'screenshots');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const URL = process.env.APP_URL || 'http://127.0.0.1:8787/';
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1600, height: 1200 }, deviceScaleFactor: 1 });
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(
    () => {
      const app = document.getElementById('app');
      return app && !app.hidden && (document.querySelectorAll('.stock-row').length > 0 || !document.getElementById('emptyState')?.hidden);
    },
    { timeout: 30000 },
  );
  await page.waitForTimeout(700);

  const info = await page.evaluate(() => ({
    rows: document.querySelectorAll('.stock-row').length,
    sectors: document.querySelectorAll('.sector-row').length,
    ladder: document.querySelectorAll('.l-stock[data-code]').length,
    statCards: document.querySelectorAll('.stat-card').length,
    date: document.getElementById('dateSelect')?.value,
    status: document.getElementById('statusText')?.textContent,
    firstRow: document.querySelector('.stock-row')?.innerText,
  }));
  console.log('INFO', JSON.stringify(info, null, 2));
  await page.screenshot({ path: path.join(OUT, 'desktop-home.png'), fullPage: true });
  console.log('SHOT desktop-home');

  // Detail drawer
  await page.locator('.stock-row').first().click();
  await page.waitForSelector('#drawer.open .d-head', { timeout: 20000 });
  await page.waitForSelector('#klineSvg', { timeout: 20000 });
  await page.waitForTimeout(500);
  const detail = await page.evaluate(() => ({
    name: document.querySelector('.d-name')?.innerText,
    klineCandles: document.querySelectorAll('#klineSvg rect').length,
    factorRows: document.querySelectorAll('.factor-row').length,
    limitRows: document.querySelectorAll('.limit-table tbody tr').length,
    mfBars: document.querySelectorAll('.mf-bar').length,
  }));
  console.log('DETAIL', JSON.stringify(detail, null, 2));
  await page.screenshot({ path: path.join(OUT, 'desktop-detail.png'), fullPage: false });
  console.log('SHOT desktop-detail');

  // Trend mode
  await page.locator('#drawerClose').click();
  await page.waitForTimeout(300);
  await page.locator('.mode-tab[data-mode="trend"]').click();
  await page.waitForTimeout(1400);
  const trend = await page.evaluate(() => ({
    rows: document.querySelectorAll('.stock-row').length,
    title: document.getElementById('boardTitle')?.textContent,
    head: document.getElementById('tableHead')?.innerText,
    firstRow: document.querySelector('.stock-row')?.innerText,
  }));
  console.log('TREND', JSON.stringify(trend, null, 2));
  await page.screenshot({ path: path.join(OUT, 'desktop-trend.png'), fullPage: false });

  // Weight panel
  await page.locator('#weightsBtn').click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, 'desktop-weights.png'), fullPage: false });

  // Mobile
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  mobile.on('pageerror', (err) => errors.push(`mobile pageerror: ${err.message}`));
  await mobile.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await mobile.waitForSelector('.stock-row', { timeout: 30000 });
  await mobile.waitForTimeout(800);
  await mobile.screenshot({ path: path.join(OUT, 'mobile-home.png'), fullPage: true });
  console.log('SHOT mobile-home');
  await mobile.locator('.stock-row').first().click();
  await mobile.waitForSelector('#drawer.open .d-head', { timeout: 20000 });
  await mobile.waitForTimeout(500);
  await mobile.screenshot({ path: path.join(OUT, 'mobile-detail.png'), fullPage: false });
  console.log('SHOT mobile-detail');

  console.log('ERRORS', JSON.stringify(errors, null, 2));
  await browser.close();
})().catch((err) => {
  console.error('FAIL', err.stack || err.message);
  process.exit(1);
});
