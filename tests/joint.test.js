import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { Archive } from '../review/archive.js';
import { Board } from '../review/board.js';
import { seed } from '../review/samples.js';
import { close, listen, serverOf } from '../interface/server.js';
import { assets, build } from '../tooling/assets.js';

const clock = () => new Date('2026-12-09T00:00:00.000Z');
const code = expected => error => error.code === expected;

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'joint-unit-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'review.json');
  const board = new Board(new Archive(path), clock);
  seed(board);
  return { directory, path, board };
}

async function closeSeededCases(board) {
  board.submit('ming', 'annotate', 'R1', { request: 'joint-r1-annotate', base: 1, choice: [{ id: 'description', rev: 1 }] });
  board.submit('ming', 'decide', 'R1', { request: 'joint-r1-decide', base: 2, outcome: 'clarify', note: '花园场已核对示范样品来源' });
  board.submit('lin', 'annotate', 'R2', { request: 'joint-r2-annotate', base: 1, choice: [{ id: 'description', rev: 1 }] });
  board.submit('lin', 'decide', 'R2', { request: 'joint-r2-decide', base: 2, outcome: 'clear', note: '灯场上下文完整，维持原结论' });
}

const gardenFix = {
  request: 'garden-description-correction',
  items: [{ id: 'description', rev: 2, start: 7000, end: 15400, text: '更正：示范样品为青屿工作室自制教具，来历见项目档案。' }],
};

test('联合卷按同一工作室关联两场已处置案卷，登记即形成两条可定位引用', async t => {
  const { board } = await setup(t);
  await closeSeededCases(board);
  const opened = board.openJoint('ming', {
    request: 'joint-open-1', note: '两场共同说明一起复核',
    links: [
      { case: 'R1', id: 'description', rev: 1 },
      { case: 'R2', id: 'description', rev: 1 },
    ],
  });
  assert.equal(opened.record.id, 'J1');
  assert.equal(opened.record.rev, 1);
  assert.equal(opened.record.group, '青屿工作室');
  assert.deepEqual(opened.record.lines.map(line => [line.program, line.caseId, line.id, line.rev]), [
    ['garden', 'R1', 'description', 1],
    ['lights', 'R2', 'description', 1],
  ]);
  assert.deepEqual(opened.record.review, { lineCount: 2, validCount: 2, staleCount: 0, staleKeys: [] });
  const candidates = board.jointCandidates().items;
  const common = candidates.find(item => item.group === '青屿工作室' && item.id === 'description');
  assert.ok(common, '应发现两场共有的 description 片段');
  assert.deepEqual(common.sides.map(side => [side.program, side.rev, side.caseIds]), [
    ['garden', 1, ['R1']],
    ['lights', 1, ['R2']],
  ]);
  const r1 = board.read('R1');
  assert.deepEqual(r1.jointLinks.map(item => item.id), ['J1']);
});

test('只给案卷编号时从各场最近正式处置的证据推导共同引用', async t => {
  const { board } = await setup(t);
  await closeSeededCases(board);
  const opened = board.openJoint('ming', { request: 'joint-open-cases', note: '按两场已结案登记', cases: ['R1', 'R2'] });
  assert.deepEqual(opened.record.lines.map(line => [line.caseId, line.rev]), [['R1', 1], ['R2', 1]]);
});

test('登记校验跨工作室、坏案卷、重复场次、缺版本和不足两场', async t => {
  const { board } = await setup(t);
  board.submit('ming', 'open', null, {
    request: 'new-books-case', program: 'books', topic: 'context', priority: 'routine', note: '远岸工作室普通案卷',
  });
  assert.throws(() => board.openJoint('ming', {
    request: 'joint-bad-group', note: '跨工作室',
    links: [{ case: 'R1', id: 'description', rev: 1 }, { case: 'R3', id: 'intro', rev: 1 }],
  }), code('joint-group'));
  assert.throws(() => board.openJoint('ming', {
    request: 'joint-bad-case', note: '坏案卷',
    links: [{ case: 'R9', id: 'description', rev: 1 }, { case: 'R2', id: 'description', rev: 1 }],
  }), code('case'));
  assert.throws(() => board.openJoint('ming', {
    request: 'joint-dup-key', note: '重复键',
    links: [{ case: 'R1', id: 'description', rev: 1 }, { case: 'R1', id: 'intro', rev: 1 }],
  }), code('joint-links'));
  assert.throws(() => board.openJoint('ming', {
    request: 'joint-one-show', note: '只有一场',
    links: [{ case: 'R1', id: 'description', rev: 1 }],
  }), code('joint-links'));
  assert.throws(() => board.openJoint('ming', {
    request: 'joint-bad-rev', note: '版本不存在',
    links: [{ case: 'R1', id: 'description', rev: 9 }, { case: 'R2', id: 'description', rev: 1 }],
  }), code('caption-version'));
  assert.throws(() => board.openJoint('guest', {
    request: 'joint-bad-actor', note: '未知审核员',
    links: [{ case: 'R1', id: 'description', rev: 1 }, { case: 'R2', id: 'description', rev: 1 }],
  }), code('reviewer'));
  assert.equal(board.jointQueue().items.length, 0);
});

test('首次联合凭证冻结两场当时版本；一场更正后另一场有效结论不被撤销', async t => {
  const { board, path } = await setup(t);
  await closeSeededCases(board);
  board.openJoint('ming', {
    request: 'joint-open-chain', note: '联合复核登记',
    links: [{ case: 'R1', id: 'description', rev: 1 }, { case: 'R2', id: 'description', rev: 1 }],
  });
  const issued = board.submitJoint('ming', 'decide', 'J1', {
    request: 'joint-decide-1', base: 1, outcome: 'clear', note: '两项证据一致，作出机构级结论',
  });
  assert.equal(issued.record.rev, 2);
  assert.equal(issued.record.decisions[0].jointRev, 2);
  const firstCert = board.exportJoint('J1', 2);
  assert.equal(firstCert.schema, 2);
  assert.equal(firstCert.kind, 'joint-certificate');
  assert.deepEqual(firstCert.decision.lines.map(line => [line.program, line.marker.rev, line.caption.text]), [
    ['garden', 1, '本段使用示范样品，相关来历仍待查证。'],
    ['lights', 1, '本段使用示范样品，相关来历仍待查证。'],
  ]);

  board.ingest('garden', gardenFix);
  const afterFix = board.readJoint('J1');
  assert.equal(afterFix.review.staleCount, 1);
  assert.equal(afterFix.review.validCount, 1);
  const gardenLine = afterFix.lines.find(line => line.program === 'garden');
  const lightsLine = afterFix.lines.find(line => line.program === 'lights');
  assert.equal(gardenLine.valid, false);
  assert.deepEqual(gardenLine.stale, { id: 'description', pinned: 1, current: 2 });
  assert.equal(lightsLine.valid, true);
  assert.equal(lightsLine.current.rev, 1);

  // 灯场 R2 的单场结案与凭证原样保留，没有被花园场的更正触动
  const r2 = board.read('R2');
  assert.equal(r2.phase, 'closed');
  assert.equal(r2.evidence[0].rev, 1);
  const r2Cert = board.export('R2', 3);
  assert.equal(r2Cert.decision.outcome, 'clear');
  assert.equal(r2Cert.decision.evidence[0].rev, 1);

  // 未重核就签发新结论被拒绝，回执明确列出有效与必须重核的条目
  assert.throws(() => board.submitJoint('ming', 'decide', 'J1', {
    request: 'joint-decide-blocked', base: 2, outcome: 'clarify', note: '试图直接签发',
  }), error => {
    assert.equal(error.code, 'joint-stale-evidence');
    assert.deepEqual(error.details.valid.map(item => item.key), ['lights/description']);
    assert.deepEqual(error.details.stale.map(item => [item.key, item.pinned, item.current]),
      [['garden/description', 1, 2]]);
    return true;
  });

  // 旧联合凭证仍可查出当时实际引用的版本
  assert.deepEqual(board.exportJoint('J1', 2), firstCert);

  // 重核必须选择当前新版；旧版本不能确认
  assert.throws(() => board.submitJoint('ming', 'recheck', 'J1', {
    request: 'joint-recheck-old', base: 2, key: 'garden/description', rev: 1,
  }), code('caption-moved'));
  const rechecked = board.submitJoint('ming', 'recheck', 'J1', {
    request: 'joint-recheck-new', base: 2, key: 'garden/description', rev: 2, note: '已对照更正',
  });
  assert.equal(rechecked.record.rev, 3);
  assert.equal(rechecked.record.review.staleCount, 0);

  // 重核后允许新的正式结论，且新凭证只替换花园场版本，灯场仍引用 v1
  const second = board.submitJoint('ming', 'decide', 'J1', {
    request: 'joint-decide-2', base: 3, outcome: 'clarify', note: '花园场按更正重核，灯场结论维持',
  });
  assert.equal(second.record.rev, 4);
  const secondCert = board.exportJoint('J1', 4);
  assert.deepEqual(secondCert.decision.lines.map(line => [line.program, line.marker.rev]), [
    ['garden', 2], ['lights', 1],
  ]);
  assert.equal(secondCert.decision.lines[0].caption.text, gardenFix.items[0].text);
  assert.equal(secondCert.decision.lines[1].caption.text, '本段使用示范样品，相关来历仍待查证。');

  // 第一份凭证在新结论之后依旧是 v1/v1 快照
  assert.deepEqual(board.exportJoint('J1', 2), firstCert);
  assert.throws(() => board.exportJoint('J1', 99), code('joint-decision'));

  // 重启进程后归档校验通过且凭证可复核
  const restarted = new Board(new Archive(path), clock);
  assert.deepEqual(restarted.exportJoint('J1', 2), firstCert);
  assert.equal(restarted.readJoint('J1').decisions.length, 2);
  assert.equal(restarted.jointQueue().items[0].staleCount, 0);
});

test('联合卷操作沿用基线编号、基线并发与原请求重放规则', async t => {
  const { board } = await setup(t);
  const body = {
    request: 'joint-replay-open', note: '重放登记',
    links: [{ case: 'R1', id: 'description', rev: 1 }, { case: 'R2', id: 'description', rev: 1 }],
  };
  const first = board.openJoint('ming', body);
  const replay = board.openJoint('ming', body);
  assert.equal(replay.replayed, true);
  assert.equal(replay.seq, first.seq);
  assert.equal(replay.record.id, 'J1');
  assert.equal(board.jointQueue().items.length, 1);

  assert.throws(() => board.submitJoint('lin', 'decide', 'J1', {
    request: 'joint-owner-try', base: 1, outcome: 'clear', note: '别人签发',
  }), code('owner'));
  const claimed = board.submitJoint('lin', 'claim', 'J1', {
    request: 'joint-claim-lin', base: 1, note: '夜班接手联合卷',
  });
  assert.equal(claimed.record.owner, 'lin');
  assert.equal(claimed.record.events.at(-1).type, 'claim');
  assert.throws(() => board.submitJoint('ming', 'decide', 'J1', {
    request: 'joint-stale-base', base: 1, outcome: 'clear', note: '旧基线',
  }), code('stale-joint'));
  assert.throws(() => board.submitJoint('lin', 'claim', 'J1', {
    request: 'joint-claim-again', base: 2, note: '重复接手',
  }), code('already-owned'));
});

async function launchHttp(t) {
  const directory = await mkdtemp(join(tmpdir(), 'joint-http-'));
  const release = join(directory, 'build');
  await build(release);
  const archive = new Archive(join(directory, 'review.json'));
  const board = new Board(archive, clock);
  seed(board);
  const issues = [];
  const server = await serverOf(board, await assets(release), { error: issue => issues.push(issue) });
  const origin = await listen(server);
  t.after(async () => {
    await close(server);
    await rm(directory, { recursive: true, force: true });
    assert.deepEqual(issues, []);
  });
  const get = path => fetch(origin + path);
  const post = (path, data) => fetch(origin + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  return { origin, get, post, board };
}

test('HTTP 联合复核链路：登记、候选、拒绝、重核、签发与凭证下载', async t => {
  const { get, post } = await launchHttp(t);
  const list = await (await get('/api/joints')).json();
  assert.deepEqual(list.items, []);
  const candidates = await (await get('/api/joints/candidates')).json();
  assert.ok(candidates.items.some(item => item.group === '青屿工作室' && item.id === 'description'));

  const opened = await post('/api/joints', {
    actor: 'ming', request: 'http-joint-open', note: 'HTTP 联合登记',
    links: [{ case: 'R1', id: 'description', rev: 1 }, { case: 'R2', id: 'description', rev: 1 }],
  });
  assert.equal(opened.status, 201);
  const openedJson = await opened.json();
  assert.equal(openedJson.record.id, 'J1');

  const issued = await post('/api/joints/J1/decide', {
    actor: 'ming', request: 'http-joint-decide-1', base: 1, outcome: 'clear', note: '首次联合结论',
  });
  assert.equal(issued.status, 200);
  const certFile = await get('/api/joints/J1/export?rev=2');
  assert.equal(certFile.headers.get('content-disposition'), 'attachment; filename="J1-v2.json"');
  const cert = await certFile.json();
  assert.equal(cert.schema, 2);
  assert.deepEqual(cert.decision.lines.map(line => line.marker.rev), [1, 1]);

  await post('/api/programs/garden/captions', { request: 'http-joint-fix', items: [gardenFix.items[0]] });
  const detail = await (await get('/api/joints/J1')).json();
  assert.equal(detail.review.staleCount, 1);
  const blocked = await post('/api/joints/J1/decide', {
    actor: 'ming', request: 'http-joint-blocked', base: 2, outcome: 'clarify', note: '未重核',
  });
  assert.equal(blocked.status, 409);
  const blockedBody = await blocked.json();
  assert.equal(blockedBody.code, 'joint-stale-evidence');
  assert.deepEqual(blockedBody.details.stale.map(item => item.key), ['garden/description']);

  const rechecked = await post('/api/joints/J1/recheck', {
    actor: 'ming', request: 'http-joint-recheck', base: 2, key: 'garden/description', rev: 2,
  });
  assert.equal(rechecked.status, 200);
  const second = await post('/api/joints/J1/decide', {
    actor: 'ming', request: 'http-joint-decide-2', base: 3, outcome: 'clarify', note: '重核后新结论',
  });
  assert.equal(second.status, 200);
  const newCert = await (await get('/api/joints/J1/export?rev=4')).json();
  assert.deepEqual(newCert.decision.lines.map(line => [line.program, line.marker.rev]), [['garden', 2], ['lights', 1]]);
  const oldCert = await (await get('/api/joints/J1/export?rev=2')).json();
  assert.deepEqual(oldCert.decision.lines.map(line => line.marker.rev), [1, 1]);
  const latest = await get('/api/joints/J1/export');
  assert.equal(latest.headers.get('content-disposition'), 'attachment; filename="J1-v4.json"');

  const replay = await post('/api/joints', {
    actor: 'ming', request: 'http-joint-open', note: 'HTTP 联合登记',
    links: [{ case: 'R1', id: 'description', rev: 1 }, { case: 'R2', id: 'description', rev: 1 }],
  });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).replayed, true);

  assert.equal((await get('/api/joints/J9')).status, 404);
  const missingCert = await get('/api/joints/J1/export?rev=99');
  assert.equal(missingCert.status, 404);
  assert.equal((await missingCert.json()).code, 'joint-decision');
});

test('联合入口的方法与参数协议保持与案卷入口一致', async t => {
  const { get, post } = await launchHttp(t);
  const method = await get('/api/joints/J1/decide');
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'POST');
  const body = await method.json();
  assert.equal(body.code, 'method');
  const badGroup = await get('/api/joints?group=不存在的工作室');
  assert.equal(badGroup.status, 400);
  assert.equal((await badGroup.json()).code, 'group');
  const noBody = await post('/api/joints/J1/recheck', []);
  assert.equal(noBody.status, 400);
  assert.equal((await noBody.json()).code, 'json');
});
