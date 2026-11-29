// Browser check of the page: npm run test:browser (needs Playwright: npm i -D playwright && npx playwright install chromium)
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const assert = require('assert/strict'), fs = require('fs'), os = require('os');
const PORT = 3982, NAME = os.hostname().replace(/\.local$/, '');
const srv = spawn(process.execPath, [__dirname + '/server.js'], { env: { ...process.env, PORT }, stdio: ['ignore', 'pipe', 'inherit'] });
srv.stdout.once('data', async () => {
  const b = await chromium.launch(); const errors = [];
  const step = m => console.log('ok -', m);
  try {
    const sctx = await b.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
    const s = await sctx.newPage(); s.on('pageerror', e => errors.push(e.message)); s.on('console', m => m.type() === 'error' && errors.push(m.text()));
    let posts = 0; s.on('request', r => r.method() === 'POST' && r.url().endsWith('/api/share') && posts++);
    await s.goto(`http://localhost:${PORT}`);
    await s.waitForFunction(n => document.getElementById('net-text').textContent === n, NAME);
    step('header shows this laptop: ' + NAME);
    assert.ok((await s.textContent('#addr')).length > 0);

    // progress: watch the row text while a 45 MB file uploads
    await s.evaluate(() => { window.seen = new Set(); new MutationObserver(() => document.querySelectorAll('#sent .file-sub').forEach(e => window.seen.add(e.textContent))).observe(document.getElementById('sent'), { subtree: true, childList: true, characterData: true }); });
    const big = Buffer.alloc(45 * 2 ** 20, 1);
    await s.setInputFiles('#pick', { name: 'movie.mp4', mimeType: 'video/mp4', buffer: big });
    // a second drop while the first is still uploading, plus a third right after
    await s.evaluate(() => { for (const name of ['a.pdf', 'b.txt']) { const dt = new DataTransfer(); dt.items.add(new File(['x'.repeat(1000)], name)); document.getElementById('drop').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); } });
    await s.waitForFunction(() => document.querySelectorAll('#sent li.done').length === 3, null, { timeout: 30000 });
    assert.equal(posts, 1, 'one code for all drops');
    const progress = (await s.evaluate(() => [...window.seen])).filter(t => /Uploading… \d+%/.test(t));
    assert.ok(progress.length > 0, 'progress was shown');
    step(`queue: 3 files, 1 code, progress shown (${progress.slice(0, 3).join(', ')}…)`);
    assert.match(await s.textContent('#countdown'), /^Expires in 1[45]:\d\d$/);
    const code = (await s.textContent('#code')).trim();
    await s.click('#copy');
    assert.equal(await s.evaluate(() => navigator.clipboard.readText()), code);
    assert.equal(await s.textContent('#copy'), 'Copied');
    step('code ' + code + ' copied, countdown ' + await s.textContent('#countdown'));

    const rctx = await b.newContext({ acceptDownloads: true });
    const r = await rctx.newPage(); r.on('pageerror', e => errors.push(e.message));
    await r.goto(`http://localhost:${PORT}`);
    await r.fill('#rcode', '123'); await r.click('#find-btn');
    assert.match(await r.textContent('#recv-msg'), /Enter the whole code/);
    await r.fill('#rcode', code.replace(/\d{6}$/, d => String((+d + 1) % 1e6).padStart(6, '0'))); await r.click('#find-btn');
    await r.locator('#recv-msg.err').waitFor(); assert.equal(await r.textContent('#recv-msg'), 'No share with that code');
    step('incomplete and wrong codes explained');
    await r.fill('#rcode', code); await r.click('#find-btn');
    await r.locator('#files li').nth(2).waitFor();
    assert.equal(await r.textContent('#from-text'), `3 files from ${NAME}`);
    assert.equal(await r.getAttribute('#find-btn', 'class'), 'secondary');
    await r.locator('#files input').nth(1).uncheck();
    assert.deepEqual(await r.evaluate(() => [document.getElementById('all').checked, document.getElementById('all').indeterminate]), [false, true]);
    assert.equal(await r.textContent('#get'), 'Download 2 files');
    step('select-all follows single boxes: "' + await r.textContent('#get') + '"');
    const [dl] = await Promise.all([r.waitForEvent('download'), r.locator('#files a').first().click()]);
    assert.equal(dl.suggestedFilename(), 'movie.mp4');
    assert.ok(fs.readFileSync(await dl.path()).equals(big));
    step('download byte-exact');

    // remove one file on the sender: gone for the receiver
    await s.click('[aria-label="Remove b.txt"]');
    await r.click('#find-btn'); await r.waitForFunction(() => document.getElementById('from-text').textContent.startsWith('2 files'));
    assert.deepEqual(await r.locator('#files a').allTextContents(), ['movie.mp4', 'a.pdf']);
    step('removed file disappears for the receiver');

    // stop sharing
    await s.click('#stop');
    assert.match(await s.textContent('#send-msg'), /Sharing stopped/);
    assert.equal(await s.isHidden('#share'), true);
    await r.click('#find-btn'); await r.locator('#recv-msg.err').waitFor();
    assert.equal(await r.textContent('#recv-msg'), 'No share with that code');
    step('stop sharing: receiver gets "' + await r.textContent('#recv-msg') + '"');

    for (const [w, scheme] of [[390, 'light'], [320, 'dark']]) {
      const ctx = await b.newContext({ viewport: { width: w, height: 800 }, colorScheme: scheme });
      const p = await ctx.newPage(); await p.goto(`http://localhost:${PORT}`);
      await p.setInputFiles('#pick', { name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
      await p.locator('#sent li.done').waitFor();
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `no sideways scroll at ${w}px`);
      await ctx.close();
    }
    step('no sideways scroll at 390px and 320px');

    const lan = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal);
    if (lan) {
      const p = await b.newPage(); await p.goto(`http://${lan.address}:${PORT}`);
      await p.locator('#banner:not([hidden])').waitFor();
      step('opened via network address: banner says "' + await p.textContent('#banner') + '"');
    }
    assert.deepEqual(errors, []);
    console.log('e2e passed');
  } catch (e) { console.error(e); console.error('page errors:', errors); process.exitCode = 1; }
  await b.close(); srv.kill();
});
