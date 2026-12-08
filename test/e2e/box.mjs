// Browser test for diagram boxes: the tool, typing inside, the icon, connectors, export.
//   node test/e2e/box.mjs <url> <chromium-executable> [screenshot-dir]      (BROWSER=firefox for Firefox)
import { chromium, firefox } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [url = 'http://127.0.0.1:5199', exe, shots = '.'] = process.argv.slice(2);
const engine = process.env.BROWSER === 'firefox' ? firefox : chromium;
const browser = await engine.launch({ executablePath: exe || undefined });
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true })).newPage();
const errors = [];
page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) failed++; };

await page.goto(url);
await page.waitForSelector('.stage');
await page.waitForFunction(() => location.hash.length > 1 && window.__vs);
const box = await page.locator('.stage').boundingBox();
const P = (x, y) => [box.x + x, box.y + y];
await page.evaluate(() => { window.__vs.view.value = { x: 0, y: 0, zoom: 1 }; });
const drag = async (x0, y0, x1, y1) => { await page.mouse.move(x0, y0); await page.mouse.down(); for (let i = 1; i <= 6; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / 6, y0 + ((y1 - y0) * i) / 6); await page.mouse.up(); await page.waitForTimeout(450); };
const nodes = () => page.evaluate(() => Object.values(window.__vs.doc.value.nodes));
const boxes = async () => (await nodes()).filter(n => n.label).sort((a, b) => a.transform[4] - b.transform[4]);

// ---- the tool: draw a box and type straight away
await page.keyboard.press('b');
check('B selects the box tool', await page.evaluate(() => window.__vs.tool.value === 'box'));
await drag(...P(200, 200), ...P(380, 280));
await page.waitForSelector('.label-editor');
await page.keyboard.type('API gateway');
await page.keyboard.press('Escape');
await page.waitForTimeout(450);
let [a] = await boxes();
check('a box with text inside is one layer', (await nodes()).length === 1 && a.type === 'rect' && a.label.text === 'API gateway' && a.w === 180 && a.h === 80, JSON.stringify(a));
check('it is named after its text', a.name === 'API gateway');
const textBox = async id => page.evaluate(id => { const t = document.querySelector(`.stage [data-id="${id}"] text`).getBoundingClientRect(), s = document.querySelector('.stage').getBoundingClientRect(); return { cx: t.left + t.width / 2 - s.left, cy: t.top + t.height / 2 - s.top, w: t.width }; }, id);
let t = await textBox(a.id);
check('the text is centred in the box', Math.abs(t.cx - 290) < 2 && Math.abs(t.cy - 240) < 3, JSON.stringify(t));

// ---- resizing the box keeps the text centred and does not stretch it
await page.evaluate(id => window.__vs.update(d => ({ ...d, nodes: { ...d.nodes, [id]: { ...d.nodes[id], w: 300, h: 120 } } })), a.id);
await page.waitForTimeout(150);
const t2 = await textBox(a.id);
check('resizing the box re-centres the text without stretching it', Math.abs(t2.cx - 350) < 2 && Math.abs(t2.cy - 260) < 3 && Math.abs(t2.w - t.w) < 1, JSON.stringify(t2));
await page.evaluate(id => window.__vs.update(d => ({ ...d, nodes: { ...d.nodes, [id]: { ...d.nodes[id], w: 180, h: 80 } } })), a.id);

// ---- a second box by a single click, double-click to edit, long text wraps and grows the box
await page.keyboard.press('b');
await page.mouse.click(...P(600, 200));
await page.waitForSelector('.label-editor');
await page.keyboard.type('DB');
await page.keyboard.press('Escape');
await page.waitForTimeout(450);
let b;
[a, b] = await boxes();
check('a click makes a box of a standard size', b.w === 160 && b.h === 72 && b.label.text === 'DB', JSON.stringify(b));
await page.mouse.dblclick(...P(680, 236));
await page.waitForSelector('.label-editor');
check('double-click edits the text, not the outline', await page.evaluate(() => !window.__vs.pathEdit.value));
await page.keyboard.press('Control+a');
await page.keyboard.type('A database that stores every single order ever placed, with all of their line items and history');
await page.keyboard.press('Escape');
await page.waitForTimeout(450);
[a, b] = await boxes();
const lines = await page.locator(`.stage [data-id="${b.id}"] text tspan`).count();
check('long text wraps and the box grows to hold it', lines >= 3 && b.h > 72 && b.w === 160, `lines ${lines}, h ${b.h}`);
check('typing is one undo step', await page.evaluate(() => { window.__vs.undo(); const n = Object.values(window.__vs.doc.value.nodes).find(n => n.label?.text === 'DB'); window.__vs.redo(); return !!n; }));

// ---- an icon in a corner
await page.evaluate(id => window.__vs.select([id]), a.id);
const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 32; c.height = 32; const x = c.getContext('2d'); x.fillStyle = '#e02020'; x.fillRect(0, 0, 32, 32); return c.toDataURL('image/png').split(',')[1]; });
const label = page.locator('.section', { hasText: 'Text inside' });
await label.locator('input[type=file]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
await page.waitForFunction(id => !!window.__vs.doc.value.nodes[id].label.icon, a.id);
await page.waitForTimeout(300);
const iconAt = async id => page.evaluate(id => { const r = document.querySelector(`.stage [data-id="${id}"] image`).getBoundingClientRect(), s = document.querySelector('.stage').getBoundingClientRect(); return [r.left - s.left, r.top - s.top, r.width, r.height].map(Math.round); }, id);
check('an icon sits in the top left corner', JSON.stringify(await iconAt(a.id)) === '[208,208,24,24]', JSON.stringify(await iconAt(a.id)));
await label.locator('select').last().selectOption('br');
await page.waitForTimeout(150);
check('…or in another corner', JSON.stringify(await iconAt(a.id)) === '[348,248,24,24]', JSON.stringify(await iconAt(a.id)));
await page.screenshot({ path: path.join(shots, 'box.png') });

// ---- connectors attach to boxes like to any layer
await page.keyboard.press('Escape');
await page.keyboard.press('x');
await drag(...P(290, 240), ...P(680, 240));
const conn = (await nodes()).find(n => n.connector);
check('a connector links two boxes', conn?.connector.from?.node === a.id && conn?.connector.to?.node === b.id, JSON.stringify(conn?.connector));

// ---- export: text as outlines needs no font, the icon is embedded
await page.keyboard.press('Escape');
await page.mouse.click(...P(900, 650));
const section = page.locator('.section', { hasText: /Export page/ });
await section.locator('label', { hasText: 'Outline text' }).click();
const [dl] = await Promise.all([page.waitForEvent('download'), section.locator('button.primary').click()]);
const svg = fs.readFileSync(await dl.path(), 'utf8');
check('exported with outlined text: no <text>, the icon embedded', !svg.includes('<text') && svg.includes('data:image/png') && (svg.match(/<path/g) ?? []).length >= 3, svg.slice(0, 300));
await section.locator('label', { hasText: 'Outline text' }).click();
const [dl2] = await Promise.all([page.waitForEvent('download'), section.locator('button.primary').click()]);
const svg2 = fs.readFileSync(await dl2.path(), 'utf8');
check('exported as text: readable <text> with the words in it', svg2.includes('<text') && svg2.includes('API gateway'), svg2.slice(0, 300));

// ---- survives a reload
await page.waitForFunction(() => window.__vs.saveState.value === 'saved', null, { timeout: 5000 }).catch(() => {});
await page.reload();
await page.waitForFunction(() => window.__vs && Object.keys(window.__vs.doc.value.nodes).length === 3, null, { timeout: 8000 }).catch(() => {});
await page.waitForTimeout(500);
check('boxes are saved with the project, icon included', (await boxes()).length === 2 && await page.evaluate(() => (document.querySelector('.stage image')?.getAttribute('href') ?? '').startsWith('blob:')));

check('no errors in the page', errors.length === 0, errors.join(' | '));
await browser.close();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
