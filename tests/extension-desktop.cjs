const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {chromium} = require('/Users/jaffy/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

(async () => {
  const temp = await fs.mkdtemp('/tmp/capture-desktop-test-');
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end('<title>Capture Fixture</title><body style="margin:0;background:#347bf6"><h1>Capture Fixture</h1><div id="counter"></div><script>let i=0;setInterval(()=>document.getElementById("counter").textContent=i++,100)</script>');
  });
  let context;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const extensionPath = path.resolve('extension');
    context = await chromium.launchPersistentContext(path.join(temp, 'profile'), {
      headless: false,
      executablePath: '/Users/jaffy/Library/Caches/ms-playwright/chromium-1187/chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      viewport: null,
      args: [
        '--window-size=1000,787',
        '--disable-extensions-except=' + extensionPath,
        '--load-extension=' + extensionPath,
        '--auto-select-tab-capture-source-by-title=Capture Fixture'
      ],
      ignoreDefaultArgs: ['--disable-extensions']
    });

    const source = context.pages()[0];
    await source.goto('chrome://extensions-internals');
    const extensions = JSON.parse(await source.locator('body').innerText());
    const extension = extensions.find(item => item.name === 'Capture Studio');
    assert.ok(extension, 'Capture Studio should be loaded in the test profile');

    const origin = 'chrome-extension://' + extension.id;
    await source.goto('http://127.0.0.1:' + server.address().port);
    const popup = await context.newPage();
    await popup.goto(origin + '/popup.html');
    await source.bringToFront();
    const windows = () => popup.evaluate(async () => (await chrome.windows.getAll()).map(window => window.id));
    const initialWindows = await windows();
    const initialPages = context.pages().map(page => page.url());

    const started = await popup.evaluate(async () => {
      const [tab] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
      return chrome.runtime.sendMessage({
        action: 'record-start',
        tabId: tab.id,
        windowId: tab.windowId,
        settings: {mode: 'desktop', quality: '720', fps: '30', bitrate: '5', format: 'webm', countdown: '0'}
      });
    });
    assert.equal(started.started, true, JSON.stringify(started));
    await popup.waitForFunction(async () => {
      const state = await chrome.runtime.sendMessage({action: 'record-status'});
      if (state.phase === 'error') throw new Error(state.error);
      return state.phase === 'recording';
    });
    assert.deepEqual(await windows(), initialWindows, 'Desktop recording should not create a helper window');
    assert.deepEqual(context.pages().map(page => page.url()), initialPages, 'Desktop recording should not create a helper tab');
    assert.equal(await popup.evaluate(async () => (await chrome.runtime.getContexts({contextTypes: ['OFFSCREEN_DOCUMENT']})).length), 1);

    await source.waitForTimeout(1400);
    await popup.evaluate(() => chrome.runtime.sendMessage({action: 'record-stop'}));
    await popup.waitForFunction(async () => {
      const state = await chrome.runtime.sendMessage({action: 'record-status'});
      if (state.phase === 'error') throw new Error(state.error);
      return state.phase === 'complete';
    });
    const library = await context.newPage();
    await library.goto(origin + '/index.html?view=library');
    await library.locator('#libraryGrid video').waitFor();
    const item = await library.evaluate(async () => {
      const {captureOperation} = await import('./assets/js/capture-store.js');
      const [item] = await captureOperation('getAll');
      return {size: item.blob.size, width: item.meta.width, height: item.meta.height, duration: item.duration};
    });
    assert.ok(item.size > 1000);
    console.log(JSON.stringify({passed: true, item, checks: ['native sharing picker provides a stream to the offscreen recorder', 'recording starts without a helper window or tab', 'recording saved and playable library source']}));
  } finally {
    if (context) await context.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await fs.rm(temp, {recursive: true, force: true});
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
