import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { Archive } from '../review/archive.js';
import { Board } from '../review/board.js';
import { seed } from '../review/samples.js';
import { close, listen, serverOf } from '../interface/server.js';
import { assets } from './assets.js';
import { browserContext, ready, sample } from './measure.js';

const clock = () => new Date('2026-12-09T00:00:00Z');
const BUDGET = 20 * 1024;

async function jsonFetch(origin, path, payload) {
  const response = await fetch(origin + path, payload === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  return { status: response.status, body: await response.json() };
}

async function assertMobileFit(page, label) {
  const size = await page.evaluate(() => ({
    client: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  assert.ok(size.scroll <= size.client, label + ' 出现横向溢出：' + JSON.stringify(size));
}

async function runJointFlow(browser, origin) {
  const probe = await browserContext(browser);
  const { page } = probe;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(origin + '/?delivery=split&actor=ming');
    await ready(page, 'queue');
    await page.getByRole('button', { name: '联合复核', exact: true }).click();
    await ready(page, 'joints');
    await page.getByRole('heading', { name: '联合复核卷', exact: true }).waitFor();
    assert.match(await page.locator('#work').innerText(), /还没有联合复核卷/);
    await assertMobileFit(page, '联合卷列表');

    await page.getByRole('button', { name: '登记联合卷', exact: true }).click();
    await ready(page, 'joint-new');
    const candidates = await page.evaluate(async () => (await fetch('/api/joints/candidates')).json());
    const index = candidates.items.findIndex(item => item.group === '青屿工作室' && item.id === 'description');
    assert.ok(index >= 0);
    await page.getByRole('combobox', { name: '共同说明' }).selectOption({ value: String(index) });
    await page.getByRole('heading', { name: /屋顶花园讲解 · 共同片段 description/ }).waitFor();
    await page.getByRole('heading', { name: /灯具使用说明 · 共同片段 description/ }).waitFor();
    await assertMobileFit(page, '登记联合卷');
    assert.equal(await page.getByRole('combobox', { name: '关联案卷 · 屋顶花园讲解' }).inputValue(), 'R1');
    assert.equal(await page.getByRole('combobox', { name: '关联案卷 · 灯具使用说明' }).inputValue(), 'R2');
    await page.getByRole('textbox', { name: '联合复核说明', exact: true }).fill('浏览器办理：两场共同说明一起复核');
    await page.getByRole('button', { name: '登记联合卷', exact: true }).click();
    await ready(page, 'joint');

    await page.getByRole('heading', { name: '联合卷 J1', exact: true }).waitFor();
    await assertMobileFit(page, '联合卷详情');
    assert.equal(await page.locator('.badge.ok').count(), 2);
    assert.match(await page.locator('#work').innerText(), /第 1 场 · 屋顶花园讲解/);
    assert.match(await page.locator('#work').innerText(), /第 2 场 · 灯具使用说明/);
    await page.getByRole('button', { name: '定位原案卷 R1', exact: true }).first().click();
    await ready(page, 'case');
    await page.getByRole('button', { name: /联合卷 J1/ }).waitFor();
    await page.getByRole('button', { name: /联合卷 J1/ }).click();
    await ready(page, 'joint');
    await page.getByRole('heading', { name: '联合卷 J1', exact: true }).waitFor();

    await page.getByRole('combobox', { name: '联合结论' }).selectOption('clear');
    await page.getByRole('textbox', { name: '联合结论说明' }).fill('两项证据版本一致，签发机构级首次结论');
    await page.getByRole('button', { name: '签发联合凭证', exact: true }).click();
    await ready(page, 'joint');
    await page.locator('.joint-cert').first().getByRole('heading', { name: '联合凭证 v2' }).waitFor();
    const firstHref = await page.locator('#work a[download]').filter({ hasText: '下载联合凭证 v2' }).getAttribute('href');
    assert.equal(firstHref, '/api/joints/J1/export?rev=2');

    return { probe, page, errors, firstHref };
  } catch (error) {
    await probe.context.close().catch(() => {});
    throw error;
  }
}

async function runBudgetProbe(browser, origin, ordinaryId) {
  const probe = await browserContext(browser);
  const { page } = probe;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(origin + '/#case/' + ordinaryId);
    await ready(page, 'case');
    await page.locator('.caption-row').first().waitFor();
    const metrics = await sample(probe, 'case');
    const decoded = metrics.scripts.reduce((sum, item) => sum + item.decoded, 0);
    const transferred = metrics.scripts.reduce((sum, item) => sum + item.transfer, 0);
    const paths = metrics.scripts.map(item => item.path);
    assert.ok(metrics.mark > 0);
    assert.equal(paths.length, 3, JSON.stringify(paths, null, 2));
    for (const forbidden of ['joint-view', 'compare-view', 'history-view', 'intake-view']) {
      assert.ok(!paths.some(path => path.includes(forbidden)), '普通案卷时间线不应加载 ' + forbidden + '：' + paths.join(','));
    }
    assert.ok(decoded <= BUDGET, '时间线可读前累计脚本解码 ' + decoded + ' 字节超过 20 KiB');
    assert.ok(transferred <= BUDGET, '时间线可读前累计脚本传输 ' + transferred + ' 字节超过 20 KiB');
    assert.deepEqual(errors, []);
    return { metrics: { decoded, transferred, scripts: metrics.scripts }, shift: metrics.cumulativeShift };
  } finally {
    await probe.context.close();
  }
}

const directory = await mkdtemp(join(tmpdir(), 'live-joint-browser-'));
let browser;
let server;
let jointResult = null;
try {
  const files = await assets(join(directory, 'build'));
  const archivePath = join(directory, 'review.json');
  const archive = new Archive(archivePath);
  const board = new Board(archive, clock);
  seed(board);
  // 两场各自的正常处置先经原入口完成，保留各自结论与凭证。
  board.submit('ming', 'annotate', 'R1', { request: 'jb-r1-annotate', base: 1, choice: [{ id: 'description', rev: 1 }] });
  board.submit('ming', 'decide', 'R1', { request: 'jb-r1-decide', base: 2, outcome: 'clarify', note: '花园场已核对示范样品说明' });
  board.submit('lin', 'annotate', 'R2', { request: 'jb-r2-annotate', base: 1, choice: [{ id: 'description', rev: 1 }] });
  board.submit('lin', 'decide', 'R2', { request: 'jb-r2-decide', base: 2, outcome: 'clear', note: '灯场结论保持有效' });
  const ordinary = board.submit('ming', 'open', null, {
    request: 'jb-ordinary-case', program: 'books', topic: 'context', priority: 'routine', note: '不参加联合复核的普通案卷',
  });
  const ordinaryId = ordinary.record.id;

  server = await serverOf(board, files);
  const origin = await listen(server);
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE ?? '/ms-playwright/chromium-1194/chrome-linux/chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  jointResult = await runJointFlow(browser, origin);
  const { page } = jointResult;

  // 一场后来更正说明。
  board.ingest('garden', {
    request: 'jb-garden-correction',
    items: [{ id: 'description', rev: 2, start: 7000, end: 15400, text: '更正：示范材料为青屿工作室自制教具，来源见项目档案。' }],
  });

  await page.getByRole('button', { name: '刷新联合卷', exact: true }).click();
  await ready(page, 'joint');
  await page.getByText(/1 条引用仍有效，1 条必须重核/).waitFor();
  assert.equal(await page.locator('.badge.stale').count(), 1);
  assert.match(await page.locator('.badge.stale').first().innerText(), /必须重核 · 已更正至 v2/);
  assert.equal(await page.locator('.badge.ok').count(), 1);
  assert.match(await page.locator('.badge.ok').first().innerText(), /有效 · 引用为当前版本/);

  // 另一场的单场结论与凭证未被撤销。
  const r2 = board.read('R2');
  assert.equal(r2.phase, 'closed');
  assert.equal(r2.decisions.at(-1).outcome, 'clear');
  const r2Cert = board.export('R2', 3);
  assert.equal(r2Cert.decision.evidence[0].rev, 1);

  // 未重核直接签发新结论，台内拒绝并给出有效/待重核清单。
  await page.getByRole('combobox', { name: '联合结论' }).selectOption('clarify');
  await page.getByRole('textbox', { name: '联合结论说明' }).fill('未重核便尝试签发');
  await page.getByRole('button', { name: '签发联合凭证', exact: true }).click();
  await page.getByText(/须逐条重核后才能签发新的正式结论/).waitFor();

  // 对照修订后确认新版：先展开版本对照，再点击对照按钮。
  await page.getByRole('button', { name: '对照 description 新旧版本', exact: true }).click();
  await page.getByRole('button', { name: '对照版本', exact: true }).click();
  await page.getByText('时段发生变化 · 转录正文发生变化').waitFor();
  await page.getByRole('button', { name: /确认已核对新版 v2/ }).click();
  await ready(page, 'joint');
  await page.getByText(/2 条引用均为当前版本/).waitFor();
  assert.equal(await page.locator('.badge.stale').count(), 0);
  assert.equal(await page.locator('.badge.ok').count(), 2);

  // 重核后作出新的正式结论。
  await page.getByRole('combobox', { name: '联合结论' }).selectOption('clarify');
  await page.getByRole('textbox', { name: '联合结论说明' }).fill('花园场按更正重核，灯场原结论维持');
  await page.getByRole('button', { name: '签发联合凭证', exact: true }).click();
  await ready(page, 'joint');
  await page.locator('.joint-cert').first().getByRole('heading', { name: '联合凭证 v4' }).waitFor();

  const downloadLinks = await page.locator('#work a[download]').evaluateAll(nodes =>
    nodes.map(node => ({ text: node.textContent.trim(), href: node.getAttribute('href') })));
  const certLinks = downloadLinks.filter(item => item.href.includes('/api/joints/J1/export?rev='));
  assert.deepEqual(certLinks.map(item => item.href).sort(), [
    '/api/joints/J1/export?rev=2', '/api/joints/J1/export?rev=4',
  ]);
  const oldCert = await jsonFetch(origin, '/api/joints/J1/export?rev=2');
  const newCert = await jsonFetch(origin, '/api/joints/J1/export?rev=4');
  assert.equal(oldCert.status, 200);
  assert.equal(newCert.status, 200);
  assert.deepEqual(oldCert.body.decision.lines.map(line => [line.program, line.marker.rev]),
    [['garden', 1], ['lights', 1]]);
  assert.deepEqual(newCert.body.decision.lines.map(line => [line.program, line.marker.rev]),
    [['garden', 2], ['lights', 1]]);
  assert.equal(newCert.body.decision.lines[1].caption.text, '本段使用示范样品，相关来历仍待查证。');
  assert.deepEqual(jointResult.errors, []);
  await jointResult.probe.context.close();

  // 冷启动移动 Chromium 打开不参加联合复核的普通案卷，核对时间线可读前脚本预算。
  const budget = await runBudgetProbe(browser, origin, ordinaryId);

  // 重启新进程后联合凭证与归档校验仍然成立。
  const restarted = new Board(new Archive(archivePath), clock);
  assert.deepEqual(restarted.exportJoint('J1', 2).decision.lines.map(line => line.marker.rev), [1, 1]);
  assert.deepEqual(restarted.exportJoint('J1', 4).decision.lines.map(line => line.marker.rev), [2, 1]);

  console.log(JSON.stringify({
    status: 'ok',
    browser: browser.version(),
    ordinaryCase: ordinaryId,
    certificates: {
      v2: oldCert.body.decision.lines.map(line => ({ program: line.program, rev: line.marker.rev })),
      v4: newCert.body.decision.lines.map(line => ({ program: line.program, rev: line.marker.rev })),
      downloadLinks: certLinks,
    },
    budget,
  }, null, 2));
} finally {
  if (jointResult?.probe) await jointResult.probe.context.close().catch(() => {});
  if (browser) await browser.close();
  if (server) await close(server);
  await rm(directory, { recursive: true, force: true });
}
