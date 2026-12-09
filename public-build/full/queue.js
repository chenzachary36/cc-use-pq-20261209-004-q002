const inbox = document.querySelector('#inbox');
const tbody = document.querySelector('#queue-items');
const work = document.querySelector('#work');
const activity = document.querySelector('#activity');
const form = document.querySelector('#filters');
const actor = document.querySelector('#actor');
const phase = document.querySelector('#phase');
const catalog = JSON.parse(document.querySelector('#catalog').textContent);
let controller;
let dirty = false;

async function json(path, signal, payload) {
  const request = payload === undefined ? { signal } : {
    signal,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
  const response = await fetch(path, request);
  const value = await response.json();
  if (!response.ok) throw Object.assign(Error(value.message), { code: value.code, details: value.details });
  return value;
}

function row(item) {
  const tr = document.createElement('tr');
  const cells = [null, item.program.title, item.topic.label, item.priority === 'urgent' ? '加急' : '常规',
    item.phase === 'closed' ? '已结案' : '待复核', item.staleCount ? item.staleCount + ' 项待重核' : item.evidenceCount + ' 项'];
  for (const value of cells) tr.insertCell().textContent = value;
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.case = item.id;
  button.textContent = item.id;
  tr.cells[0].append(button);
  return tr;
}

async function refresh(signal) {
  const params = new URLSearchParams(location.search);
  params.delete('delivery');
  params.delete('actor');
  params.set('phase', phase.value);
  const { items } = await json('/api/cases?' + params, signal);
  if (signal.aborted) return;
  tbody.replaceChildren(...items.map(row));
  if (!items.length) {
    const info = tbody.insertRow().insertCell();
    info.colSpan = 6;
    info.textContent = '当前条件下没有案卷';
  }
  dirty = false;
}

async function show(view, id) {
  controller?.abort();
  const { signal } = controller = new AbortController();
  const active = () => !signal.aborted;
  work.hidden = view === 'queue';
  inbox.hidden = !work.hidden;
  work.dataset.view = 'loading';
  work.replaceChildren();
  activity.textContent = '';
  const person = actor.value;
  const request = (path, payload) => json(path, signal, payload);
  try {
    if (view === 'queue') {
      if (dirty) await refresh(signal);
    } else {
      const modules = {
        archive: () => Promise.resolve().then(function () { return historyView; }),
        intake: () => Promise.resolve().then(function () { return intakeView; }),
        joints: () => Promise.resolve().then(function () { return jointView; }),
        'joint-new': () => Promise.resolve().then(function () { return jointView; }),
        joint: () => Promise.resolve().then(function () { return jointView; }),
      };
      const module = await (modules[view]?.() ?? Promise.resolve().then(function () { return caseView; }));
      if (!active()) return;
      await module.mount({
        root: work, request, active, actor: person, catalog, id,
        invalidate: () => { dirty = true; },
        write: (path, content, token = crypto.randomUUID()) => {
          dirty = true;
          return request(path, { actor: person, request: token, ...content });
        },
        open: navigate,
      }, view);
    }
    if (!active()) return;
    work.dataset.view = view;
    performance.mark('review:' + view + ':ready');
  } catch (error) {
    if (!active()) return;
    activity.textContent = error.message;
    work.dataset.view = 'error';
  }
}

function navigate(view, id) {
  const target = view === 'queue' ? '#queue' : '#' + view + (id ? '/' + id : '');
  if (location.hash !== target) history.pushState(null, '', target);
  return show(view, id);
}

function syncLocation() {
  const match = location.hash.match(/^#(case|archive)\/(R[1-9]\d*)$/);
  if (match) return show(match[1], match[2]);
  const jointMatch = location.hash.match(/^#joint\/(J[1-9]\d*)$/);
  if (jointMatch) return show('joint', jointMatch[1]);
  if (location.hash === '#joints') return show('joints');
  if (location.hash === '#joint-new') return show('joint-new');
  return show(['#new', '#intake'].includes(location.hash) ? location.hash.slice(1) : 'queue');
}

inbox.addEventListener('click', event => {
  const choice = event.target.closest('[data-case]');
  if (choice) navigate('case', choice.dataset.case);
  else if (event.target.closest('#joints-entry')) navigate('joints');
  else if (event.target.closest('#new-case')) navigate('new');
  else if (event.target.closest('#intake-case')) navigate('intake');
});

form.addEventListener('submit', () => { controller?.abort(); });
window.addEventListener('popstate', syncLocation);
window.addEventListener('pageshow', event => {
  if (event.persisted) {
    dirty = true;
    syncLocation();
  }
});
syncLocation();

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter(value => value !== null && value !== undefined));
  return node;
}

const button = (label, click, css) => el('button', { type: 'button', onclick: click, class: css }, label);
const note = (value, role = 'status') => el('p', { role, class: 'notice' }, value);
const label = (title, input) => el('label', { class: 'field' }, el('span', {}, title), input);
const actions = (...items) => el('div', { class: 'actions' }, items);

function select(title, items) {
  return el('select', { 'aria-label': title },
    items.map(item => el('option', { value: item.id }, item.title ?? item.label ?? item.name)));
}

function details(title, message) {
  return el('header', { class: 'intro' }, el('h1', {}, title), message ? el('p', {}, message) : null);
}

const version = value => 'v' + value;
const timecode = time => (time / 1000).toFixed(3) + ' 秒';

function table(headers, entries) {
  return el('div', { class: 'scroll' }, el('table', {},
    el('thead', {}, el('tr', {}, headers.map(title => el('th', { scope: 'col' }, title)))),
    el('tbody', {}, entries.map(row => el('tr', {}, row.map(value => el('td', {}, value))))),
  ));
}

function controls(text, callback, output) {
  let token = crypto.randomUUID();
  const action = button(text, async () => {
    action.disabled = true;
    try {
      await callback(token);
    } catch (error) {
      if (error.name !== 'AbortError') output.replaceChildren(note(error.message, 'alert'));
    } finally {
      action.disabled = false;
    }
  }, 'primary');
  return { action, renew: () => { token = crypto.randomUUID(); } };
}

function marked(item) {
  return el('article', { class: 'caption' },
    el('div', { class: 'caption-label' }, item.id + ' · ' + version(item.rev) + ' · ' + timecode(item.start) + '–' + timecode(item.end)),
    el('p', {}, item.text),
  );
}

const eventLabels = { open: '登记', claim: '交接', annotate: '确认片段', decide: '结案', reopen: '重新复核' };

function decisionCard(record, item, catalog) {
  const outcome = catalog.outcomes.find(value => value.id === item.outcome).label;
  const actor = catalog.staff.find(value => value.id === item.by).name;
  return el('section', { class: 'paper' },
    el('h2', {}, '处置 ' + version(item.caseRev)),
    el('p', {}, outcome + ' · ' + actor),
    note(item.reason),
    item.evidence.map(marked),
    el('a', { href: '/api/cases/' + record.id + '/export?rev=' + item.caseRev, download: true }, '下载凭证 ' + version(item.caseRev)),
  );
}

async function mount$3(context) {
  const record = await context.request('/api/cases/' + context.id);
  if (!context.active()) return;
  const history = record.events.map(item => [
    version(item.rev),
    eventLabels[item.type],
    context.catalog.staff.find(actor => actor.id === item.by).name,
    item.note ?? '–',
    item.at,
  ]);
  context.root.replaceChildren(
    details('处置历史 ' + record.id, record.programInfo.title),
    actions(button('返回案卷', () => context.open('case', record.id)), button('返回队列', () => context.open('queue'))),
    ...(record.decisions.length ? record.decisions.slice().reverse().map(item => decisionCard(record, item, context.catalog))
      : [note('该案卷尚未生成正式处置')]),
    el('h2', {}, '办理记录'),
    table(['版本', '操作', '审核员', '说明', '时间'], history),
  );
}

var historyView = /*#__PURE__*/Object.freeze({
  __proto__: null,
  mount: mount$3
});

async function mount$2(context) {
  const program = select('收录节目', context.catalog.programs);
  const id = el('input', { maxlength: 32 });
  const rev = el('input', { type: 'number', min: 1, step: 1, value: 1 });
  const start = el('input', { type: 'number', min: 0, step: 1 });
  const end = el('input', { type: 'number', min: 1, step: 1 });
  const text = el('textarea', { maxlength: 1200, rows: 4 });
  const output = el('div', { 'aria-live': 'polite' });
  const current = el('div', { 'aria-live': 'polite' });
  let previewEpoch = 0;

  const submit = controls('收录该版转录', async request => {
    const version = { id: id.value, rev: Number(rev.value), start: Number(start.value), end: Number(end.value), text: text.value };
    const chosen = program.value;
    const result = await context.request('/api/programs/' + chosen + '/captions', { request, items: [version] });
    if (!context.active()) return;
    context.invalidate();
    const kinds = { older: '晚到旧版', duplicate: '完全重复' };
    const rows = [
      ...result.changed.map(item => [item.id, 'v' + item.rev, '已采用']),
      ...result.ignored.map(item => [item.id, 'v' + item.rev, kinds[item.reason]]),
    ];
    output.replaceChildren(note('收录回执 · ' + result.seq), table(['片段', '版本', '结果'], rows));
    if (chosen === program.value && version.id === id.value) await preview();
  }, output);
  const load = button('查找现有片段', preview);
  for (const control of [program, id, rev, start, end, text]) control.addEventListener('input', () => {
    submit.renew();
    if (control === id || control === program) {
      previewEpoch++;
      current.replaceChildren();
    }
  });

  async function preview() {
    const epoch = ++previewEpoch;
    try {
      const path = '/api/programs/' + program.value + '/captions/' + encodeURIComponent(id.value);
      const versions = await context.request(path);
      if (context.active() && epoch === previewEpoch) {
        current.replaceChildren(el('h2', {}, '已收录的最新版本'), marked(versions[0]));
      }
    } catch (error) {
      if (context.active() && epoch === previewEpoch) current.replaceChildren(note(error.message, 'alert'));
    }
  }

  context.root.replaceChildren(
    details('收录转录', '填写合成片段。已收录的同一版保留原文。'),
    actions(button('返回队列', () => context.open('queue'))),
    el('section', { class: 'paper' },
      actions(label('收录节目', program), label('片段编号', id), load),
      current,
      actions(label('版本号', rev), label('起点毫秒', start), label('终点毫秒', end)),
      label('转录正文', text), submit.action, output),
  );
}

var intakeView = /*#__PURE__*/Object.freeze({
  __proto__: null,
  mount: mount$2
});

const jointPath = id => '/api/joints/' + id;
const clockText = value => typeof value === 'string' ? value.replace('T', ' ').slice(0, 16) : '–';
const outcomeLabel = (catalog, id) => catalog.outcomes.find(item => item.id === id)?.label ?? id;
const staffName = (catalog, id) => catalog.staff.find(item => item.id === id)?.name ?? id;

function badge(line) {
  return el('span', {
    class: 'badge ' + (line.valid ? 'ok' : 'stale'),
    role: line.valid ? 'status' : 'alert',
  }, line.valid ? '有效 · 引用为当前版本' : '必须重核 · 已更正至 v' + line.current.rev);
}

function traceText(line, catalog) {
  const trace = line.case;
  if (!trace) return '关联案卷已不存在';
  const parts = [
    '原案 ' + trace.id + (trace.phase === 'closed' ? ' 已结案' : ' 待复核'),
    '负责人 ' + staffName(catalog, trace.owner),
  ];
  if (trace.currentPin !== null) parts.push('该案当前证据固定 v' + trace.currentPin);
  if (trace.decisionRevs.length) parts.push('已用于正式处置 ' + trace.decisionRevs.map(version).join('、'));
  return parts.join(' · ');
}

async function mountList(context) {
  const data = await context.request('/api/joints');
  if (!context.active()) return;
  const rows = data.items.map(joint => [
    button(joint.id, () => context.open('joint', joint.id)),
    joint.group,
    joint.programs.map(item => item.title).join('、'),
    joint.caseIds.join('、'),
    joint.staleCount
      ? el('strong', { class: 'stale-text' }, joint.staleCount + ' 项必须重核 / ' + joint.validCount + ' 项有效')
      : joint.lineCount + ' 项全部有效',
    joint.decisionCount ? joint.decisionCount + ' 份（' + outcomeLabel(context.catalog, joint.lastOutcome) + '）' : '尚未签发',
    clockText(joint.changed),
  ]);
  context.root.replaceChildren(
    details('联合复核卷', '同一工作室在两场不同节目中提到同一种示范材料时，在此登记共同说明的联合复核。各场已经作出的单场处置保留在原案卷，单场结案仍走原入口。'),
    actions(button('登记联合卷', () => context.open('joint-new'), 'primary'),
      button('返回队列', () => context.open('queue'))),
    data.items.length
      ? table(['联合卷', '工作室', '涉及节目（哪场）', '关联案卷', '引用核对', '联合凭证', '最近办理'], rows)
      : note('还没有联合复核卷。点击「登记联合卷」，选择两场节目共同提到的示范材料说明。'),
  );
}

async function mountNew(context) {
  const [candidateData, caseData] = await Promise.all([
    context.request('/api/joints/candidates'),
    context.request('/api/cases'),
  ]);
  if (!context.active()) return;
  const candidates = candidateData.items;
  const allCases = caseData.items;

  const statement = el('select', { 'aria-label': '共同说明' });
  candidates.forEach((candidate, index) => {
    statement.append(el('option', { value: String(index) },
      candidate.group + ' · 共同片段 ' + candidate.id + '（' + candidate.sides.length + ' 场）'));
  });
  const sideBox = el('div', { class: 'joint-sides' });
  const reason = el('textarea', { maxlength: 400, rows: 3, 'aria-label': '联合复核说明',
    placeholder: '说明本次联合复核的共同说明与核对范围' });
  const output = el('div', {});
  let sideGetters = [];
  let epoch = 0;

  async function renderSides() {
    const own = ++epoch;
    sideBox.replaceChildren();
    sideGetters = [];
    const candidate = candidates[Number(statement.value)];
    if (!candidate) return;
    const getters = [];
    for (const side of candidate.sides) {
      const programCases = allCases.filter(item => item.program.id === side.program);
      const caseSelect = select('关联案卷 · ' + side.programTitle,
        programCases.map(item => ({
          id: item.id,
          title: item.id + ' · ' + item.topic.label + ' · ' + (item.phase === 'closed' ? '已结案' : '待复核'),
        })));
      const preferred = side.caseIds[0] ?? programCases[0]?.id;
      if (preferred) caseSelect.value = preferred;
      let versions;
      try {
        versions = await context.request('/api/programs/' + side.program + '/captions/' + side.id);
      } catch (error) {
        if (context.active() && own === epoch) sideBox.append(note(error.message, 'alert'));
        return;
      }
      if (!context.active() || own !== epoch) return;
      const revSelect = select('引用版本 · ' + side.programTitle + ' · ' + side.id,
        versions.map(item => ({ id: String(item.rev), label: 'v' + item.rev + ' · ' + item.text.slice(0, 16) })));
      revSelect.value = String(versions[0].rev);
      sideBox.append(el('section', { class: 'paper joint-side' },
        el('h3', {}, side.programTitle + ' · 共同片段 ' + side.id),
        marked(side),
        actions(label('关联案卷（该场已有处置）', caseSelect), label('引用的说明版本', revSelect))));
      getters.push(() => ({ case: caseSelect.value, id: side.id, rev: Number(revSelect.value) }));
    }
    sideGetters = getters;
  }

  const submit = controls('登记联合卷', async token => {
    if (!sideGetters.length) throw Error('请先选择共同说明涉及的场次');
    const links = sideGetters.map(getter => getter());
    const result = await context.write('/api/joints', { note: reason.value, links }, token);
    if (context.active()) await context.open('joint', result.record.id);
  }, output);
  reason.addEventListener('input', submit.renew);
  statement.addEventListener('change', () => { submit.renew(); renderSides(); });

  context.root.replaceChildren(
    details('登记联合卷', '系统按同一工作室归并两场节目中同编号的示范材料说明；每条引用分别绑定该场的案卷与转录版本。'),
    actions(button('返回联合卷列表', () => context.open('joints'))),
    el('section', { class: 'paper' },
      candidates.length ? label('选择那条共同说明', statement)
        : note('当前档案中没有同一工作室下两场节目共有的片段，可先在「收录转录」中补齐。', 'alert'),
      sideBox,
      label('联合复核说明', reason),
      actions(submit.action), output),
  );
  await renderSides();
}

function lineCard(context, joint, line, index, catalog) {
  const card = el('section', { class: 'paper joint-line' });
  card.append(el('div', { class: 'line-head' },
    el('h3', {}, '第 ' + (index + 1) + ' 场 · ' + line.programTitle + '（' + line.program + '）'),
    badge(line)));
  card.append(el('p', { class: 'quiet' }, traceText(line, catalog)));
  card.append(actions(button('定位原案卷 ' + line.caseId, () => context.open('case', line.caseId))));
  card.append(marked(line.pinned ?? line));

  if (!line.valid) {
    card.append(note('该场后来更正了说明：联合卷当时引用 v' + line.rev + '，当前已到 v' + line.current.rev + '，此条必须重核。' +
      '另一场的引用按各自节目独立核对，其有效结论不会因此被撤销。', 'alert'));
    const compareTarget = el('div', {});
    const compareButton = button('对照 ' + line.id + ' 新旧版本', async () => {
      if (compareTarget.childElementCount) {
        compareTarget.replaceChildren();
        return;
      }
      compareButton.disabled = true;
      try {
        const records = await context.request('/api/programs/' + line.program + '/captions/' + line.id);
        if (!context.active() || !compareTarget.isConnected) return;
        const { attachComparison } = await Promise.resolve().then(function () { return compareView; });
        await attachComparison(context, line.program, line.id, records, compareTarget);
      } catch (error) {
        if (context.active()) compareTarget.replaceChildren(note(error.message, 'alert'));
      } finally {
        compareButton.disabled = false;
      }
    });
    const recheckOutput = el('div', {});
    const recheck = controls('确认已核对新版 v' + line.current.rev, async token => {
      await context.write(jointPath(joint.id) + '/recheck', {
        base: joint.rev, key: line.key, rev: line.current.rev,
        note: '联合复核：已对照并确认更正版本',
      }, token);
      if (context.active()) await context.open('joint', joint.id);
    }, recheckOutput);
    card.append(actions(compareButton), compareTarget, actions(recheck.action), recheckOutput);
  } else {
    card.append(note('引用版本与本场当前转录一致，该场结论继续有效；如需核对修订可打开版本对照。'));
    const compareTarget = el('div', {});
    const compareButton = button('对照 ' + line.id + ' 版本', async () => {
      if (compareTarget.childElementCount) {
        compareTarget.replaceChildren();
        return;
      }
      compareButton.disabled = true;
      try {
        const records = await context.request('/api/programs/' + line.program + '/captions/' + line.id);
        if (!context.active() || !compareTarget.isConnected) return;
        const { attachComparison } = await Promise.resolve().then(function () { return compareView; });
        await attachComparison(context, line.program, line.id, records, compareTarget);
      } catch (error) {
        if (context.active()) compareTarget.replaceChildren(note(error.message, 'alert'));
      } finally {
        compareButton.disabled = false;
      }
    });
    card.append(actions(compareButton), compareTarget);
  }
  return card;
}

function actionPanel(context, joint) {
  if (context.actor !== joint.owner) {
    const reason = el('textarea', { maxlength: 400, rows: 2, 'aria-label': '联合交接说明' });
    const output = el('div', {});
    const claim = controls('接手联合卷', async token => {
      await context.write(jointPath(joint.id) + '/claim', { base: joint.rev, note: reason.value }, token);
      if (context.active()) await context.open('joint', joint.id);
    }, output);
    reason.addEventListener('input', claim.renew);
    return el('section', { class: 'paper' },
      el('h2', {}, '接手联合卷'),
      note('当前联合卷由 ' + staffName(context.catalog, joint.owner) + ' 办理，你可以从同一票面接手。'),
      label('交接说明', reason), actions(claim.action), output);
  }

  const outcome = select('联合结论', context.catalog.outcomes);
  const reason = el('textarea', { maxlength: 400, rows: 3, 'aria-label': '联合结论说明',
    placeholder: '依据两场证据的核对结果作出机构级正式结论' });
  const output = el('div', {});
  const issue = controls('签发联合凭证', async token => {
    await context.write(jointPath(joint.id) + '/decide', {
      base: joint.rev, outcome: outcome.value, note: reason.value,
    }, token);
    if (context.active()) await context.open('joint', joint.id);
  }, output);
  reason.addEventListener('input', issue.renew);
  outcome.addEventListener('change', issue.renew);
  return el('section', { class: 'paper' },
    el('h2', {}, '签发机构级联合结论'),
    note(joint.review.staleCount
      ? '尚有 ' + joint.review.staleCount + ' 条引用必须重核；未全部重核时签发会被台内拒绝，并返回有效/待重核清单。'
      : '全部引用均为当前版本，可以签发新的正式联合凭证。'),
    label('联合结论', outcome),
    label('联合结论说明', reason),
    actions(issue.action), output);
}

function certificateCard(context, joint, decision, catalog) {
  const lines = decision.lines.map((line, index) => el('div', { class: 'joint-cert-line' },
    el('h4', {}, '第 ' + (index + 1) + ' 场 · ' + line.programTitle + ' · 关联原案 ' + line.caseId),
    actions(button('定位原案卷 ' + line.caseId, () => context.open('case', line.caseId))),
    marked(line.caption)));
  return el('section', { class: 'paper joint-cert' },
    el('h2', {}, '联合凭证 ' + version(decision.jointRev)),
    el('p', { class: 'cert-meta' }, outcomeLabel(catalog, decision.outcome) +
      ' · 签发人 ' + staffName(catalog, decision.by) + ' · ' + clockText(decision.at)),
    note(decision.reason),
    ...lines,
    el('a', { href: jointPath(joint.id) + '/export?rev=' + decision.jointRev, download: true },
      '下载联合凭证 ' + version(decision.jointRev) + '（含当时引用的全部版本）'));
}

async function mountDetail(context, id) {
  const joint = await context.request(jointPath(id));
  if (!context.active()) return;
  const catalog = context.catalog;
  const banner = joint.review.staleCount
    ? note('联合卷 ' + joint.id + '：' + joint.review.validCount + ' 条引用仍有效，' +
        joint.review.staleCount + ' 条必须重核；明确区分后，才能作出新的正式结论。', 'alert')
    : note('联合卷 ' + joint.id + '：' + joint.review.lineCount + ' 条引用均为当前版本，可办理复核并签发凭证。');

  context.root.replaceChildren(
    details('联合卷 ' + joint.id, joint.group + ' · 负责人 ' + staffName(catalog, joint.owner) +
      ' · ' + clockText(joint.events[0]?.at) + ' 登记 · 票面版本 ' + version(joint.rev)),
    actions(
      button('返回联合卷列表', () => context.open('joints')),
      button('返回队列', () => context.open('queue')),
      button('刷新联合卷', () => context.open('joint', joint.id)),
      ...(joint.decisions.length
        ? [el('a', { class: 'button-link', href: jointPath(joint.id) + '/export', download: true }, '下载最新联合凭证')]
        : []),
    ),
    banner,
    el('section', { class: 'joint-lines', 'aria-label': '各场结论与证据' },
      ...joint.lines.map((line, index) => lineCard(context, joint, line, index, catalog))),
    actionPanel(context, joint),
    el('h2', {}, '已签发的联合凭证（版本快照不可改写）'),
    ...(joint.decisions.length
      ? joint.decisions.slice().reverse().map(decision => certificateCard(context, joint, decision, catalog))
      : [note('尚未签发联合凭证；完成核对后在上方作出正式结论。')]),
  );
}

async function mount$1(context, view) {
  if (view === 'joints') return mountList(context);
  if (view === 'joint-new') return mountNew(context);
  return mountDetail(context, context.id);
}

var jointView = /*#__PURE__*/Object.freeze({
  __proto__: null,
  mount: mount$1
});

function rowFor(caption, chosen, context, state) {
  const check = el('input', { type: 'checkbox', 'aria-label': '选择 ' + caption.id });
  check.checked = chosen.get(caption.id)?.rev === caption.rev;
  check.disabled = state.locked;
  check.addEventListener('change', () => {
    if (check.checked) chosen.set(caption.id, { id: caption.id, rev: caption.rev });
    else chosen.delete(caption.id);
    state.onChange();
  });
  const history = el('div', { class: 'caption-history' });
  const toggle = button('版本 ' + caption.id, async () => {
    if (history.childElementCount) {
      history.replaceChildren();
      return;
    }
    toggle.disabled = true;
    try {
      const records = await context.request('/api/programs/' + state.program + '/captions/' + caption.id);
      if (!context.active() || !history.isConnected) return;
      history.replaceChildren(el('h3', {}, '已接收版本'), records.map(marked));
      if (records.length > 1) {
        const { attachComparison } = await Promise.resolve().then(function () { return compareView; });
        if (context.active() && history.isConnected) await attachComparison(context, state.program, caption.id, records, history);
      }
    } catch (error) {
      if (context.active()) history.replaceChildren(note(error.message, 'alert'));
    } finally {
      toggle.disabled = false;
    }
  });
  const neighbors = el('div', {});
  const showNeighbors = button('上下文 ' + caption.id, async () => {
    if (neighbors.childElementCount) {
      neighbors.replaceChildren();
      return;
    }
    showNeighbors.disabled = true;
    try {
      const { showContext } = await Promise.resolve().then(function () { return compareView; });
      if (context.active()) await showContext(context, state.program, caption, neighbors);
    } catch (error) {
      if (context.active()) neighbors.replaceChildren(note(error.message, 'alert'));
    } finally {
      showNeighbors.disabled = false;
    }
  });
  return el('li', { class: 'caption-row' }, marked(caption),
    actions(label('纳入证据', check), toggle, showNeighbors), history, neighbors);
}

async function buildTimeline(context, record, update, canEdit) {
  const chosen = new Map(record.evidence.map(item => [item.id, { id: item.id, rev: item.rev }]));
  const root = el('section', { class: 'timeline', 'aria-label': '转录时间线' });
  const list = el('ol', { class: 'captions' });
  const status = el('div', { role: 'status' });
  const more = button('显示后续片段', nextPage);
  const jump = el('input', { type: 'number', min: 0, max: 86400, step: '0.001', value: 0 });
  const filter = button('定位秒数', () => fill(null));
  const selected = el('div', { class: 'chosen' });
  let next = null;
  let from = 0;
  let epoch = 0;

  function showSelected() {
    selected.replaceChildren(el('span', {}, '选中 ' + chosen.size + ' 项'), ...[...chosen.values()].map(item =>
      button('移除 ' + item.id + ' ' + version(item.rev), () => {
        chosen.delete(item.id);
        for (const checkbox of list.querySelectorAll('[type=checkbox]')) {
          if (checkbox.getAttribute('aria-label') === '选择 ' + item.id) checkbox.checked = false;
        }
        changed();
      })));
    if (!canEdit) {
      for (const control of selected.querySelectorAll('button')) control.disabled = true;
    }
  }

  function changed() {
    showSelected();
    update([...chosen.values()]);
  }

  async function fill(after, requested = Number(jump.value) * 1000) {
    const own = ++epoch;
    more.disabled = true;
    filter.disabled = true;
    try {
      const query = new URLSearchParams({ from: String(Math.round(requested)), limit: '12' });
      if (after) query.set('after', after);
      const result = await context.request('/api/programs/' + record.program + '/captions?' + query);
      if (!context.active() || own !== epoch) return;
      const items = result.items.map(item => rowFor(item, chosen, context,
        { program: record.program, onChange: changed, locked: !canEdit }));
      if (after) list.append(...items);
      else list.replaceChildren(...items);
      status.textContent = result.count ? '从 ' + timecode(requested) + ' 起找到 ' + result.count + ' 条片段' : '该位置以后没有片段';
      from = requested;
      next = result.next;
      more.hidden = !next;
    } catch (error) {
      if (context.active() && own === epoch) status.replaceChildren(note(error.message, 'alert'));
    } finally {
      if (own === epoch) {
        more.disabled = false;
        filter.disabled = false;
      }
    }
  }

  function nextPage() {
    if (next) return fill(next, from);
  }

  showSelected();
  root.append(el('h2', {}, '转录时间线'), actions(label('起点（秒）', jump), filter), status, selected, list, more);
  await fill(null, 0);
  return root;
}

const pathOf = id => '/api/cases/' + id;

function setupForm(context) {
  const catalog = context.catalog;
  const program = select('节目', catalog.programs);
  const topic = select('复核事由', catalog.topics);
  const priority = select('优先级', [{ id: 'routine', label: '常规' }, { id: 'urgent', label: '加急' }]);
  const reason = el('textarea', { maxlength: 400, rows: 3 });
  const output = el('div', {});
  const submit = controls('登记并开案', async token => {
    const result = await context.write('/api/cases', { program: program.value, topic: topic.value,
      priority: priority.value, note: reason.value }, token);
    if (context.active()) await context.open('case', result.record.id);
  }, output);
  for (const field of [program, topic, priority, reason]) field.addEventListener('input', submit.renew);
  context.root.replaceChildren(details('登记案卷'),
    actions(label('节目', program), label('复核事由', topic), label('优先级', priority)),
    label('登记说明', reason), actions(submit.action, button('返回队列', () => context.open('queue'))), output);
}

function actionForm(context, record, action, title, fieldName) {
  const reason = el('textarea', { maxlength: 400, rows: 3 });
  const choice = action === 'decide' ? select('处置结论', context.catalog.outcomes) : null;
  const output = el('div', {});
  const submit = controls(title, async token => {
    await context.write(pathOf(record.id) + '/' + action, {
      base: record.rev, note: reason.value, ...(choice ? { outcome: choice.value } : {}),
    }, token);
    if (context.active()) await context.open(action === 'decide' ? 'archive' : 'case', record.id);
  }, output);
  reason.addEventListener('input', submit.renew);
  choice?.addEventListener('input', submit.renew);
  return el('section', { class: 'paper' },
    el('h2', {}, title),
    choice ? label('处置结论', choice) : null,
    label(fieldName, reason), submit.action, output);
}

function evidenceCards(record) {
  const articles = record.evidence.map(item => {
    const block = marked(item);
    const stale = record.stale.find(marker => marker.id === item.id);
    if (stale) block.append(note('此证据已更新至 ' + version(stale.current), 'alert'));
    return block;
  });
  return el('section', { class: 'paper' }, el('h2', {}, '当前证据'),
    articles.length ? articles : note('尚未选择证据'));
}

async function showRecord(context) {
  const record = await context.request(pathOf(context.id));
  if (!context.active()) return;
  const actorName = context.catalog.staff.find(item => item.id === record.owner).name;
  const isOwner = context.actor === record.owner;
  const isOpen = record.phase === 'open';
  const canEdit = isOwner && isOpen;
  const output = el('div', {});
  const choices = { used: record.evidence.map(({ id, rev }) => ({ id, rev })) };
  const submit = controls('保存证据', async token => {
    await context.write(pathOf(record.id) + '/annotate', { base: record.rev, choice: choices.used }, token);
    if (context.active()) await context.open('case', record.id);
  }, output);
  const timeline = await buildTimeline(context, record, selected => {
    choices.used = selected;
    submit.renew();
  }, canEdit);
  if (!context.active()) return;
  const operations = [];
  if (canEdit) {
    operations.push(actions(submit.action), output, actionForm(context, record, 'decide', '确认处置', '处置说明'));
  } else if (isOpen) {
    operations.push(actionForm(context, record, 'claim', '接手案卷', '交接说明'));
  } else if (isOwner) {
    operations.push(actionForm(context, record, 'reopen', '重新复核', '复核说明'));
  }
  context.root.replaceChildren(
    details('案卷 ' + record.id, record.programInfo.title + ' · ' + version(record.rev) + ' · ' + actorName),
    actions(button('返回队列', () => context.open('queue')), button('处置历史', () => context.open('archive', record.id)),
      button('刷新案卷', () => context.open('case', record.id)),
      ...record.jointLinks.map(joint => button('联合卷 ' + joint.id + (joint.staleCount ? ' · ' + joint.staleCount + ' 项待重核' : ''),
        () => context.open('joint', joint.id)))),
    note(isOpen ? '待复核' : '已结案'), note(record.note),
    el('div', { class: 'work-grid' }, timeline, el('aside', {}, evidenceCards(record), operations)),
  );
}

async function mount(context, view) {
  if (view === 'new') return setupForm(context);
  return showRecord(context);
}

var caseView = /*#__PURE__*/Object.freeze({
  __proto__: null,
  mount: mount
});

function changeLabels(comparison) {
  const statuses = [];
  if (comparison.positionChanged) statuses.push('时段发生变化');
  if (comparison.textChanged) statuses.push('转录正文发生变化');
  return statuses.length ? statuses.join(' · ') : '两版的时段与正文一致';
}

function affected(comparison) {
  if (comparison.impacts.length === 0) return note('此片段还未被案卷固定为证据');
  return el('ul', {}, comparison.impacts.map(item => el('li', {},
    item.id,
    item.currentPin !== null ? ' · 当前证据 ' + version(item.currentPin) : '',
    item.records.length ? ' · 已用于正式处置 ' + item.records.map(version).join('、') : '')));
}

async function attachComparison(context, program, id, records, target) {
  const choices = records.map(record => ({ id: record.rev, label: version(record.rev) }));
  const left = select('对照原版', choices);
  const right = select('对照新版', choices);
  left.value = String(records.at(-1).rev);
  right.value = String(records[0].rev);
  const output = el('div', {}, note('选择两版可核对修订及所引用的案卷'));
  const endpoint = '/api/programs/' + program + '/captions/' + id;
  const show = button('对照版本', async () => {
    show.disabled = true;
    try {
      const query = new URLSearchParams({ left: left.value, right: right.value });
      const result = await context.request(endpoint + '/compare?' + query);
      if (!context.active() || !target.isConnected) return;
      output.replaceChildren(
        note(changeLabels(result)),
        el('div', { class: 'work-grid' }, marked(result.original), marked(result.edited)),
        el('h3', {}, '曾使用此片段的案卷'), affected(result),
      );
    } catch (error) {
      if (context.active()) output.replaceChildren(note(error.message, 'alert'));
    } finally {
      show.disabled = false;
    }
  });
  target.append(actions(left, right, show), output);
}

async function showContext(context, program, marker, target) {
  const endpoint = '/api/programs/' + program + '/captions/' + marker.id + '/context?rev=' + marker.rev;
  const result = await context.request(endpoint);
  if (!context.active() || !target.isConnected) return;
  target.replaceChildren(
    note('锚点使用所选版本，相邻片段来自当前时间线'),
    result.preceding ? marked(result.preceding) : note('没有上文'),
    marked(result.anchor),
    result.following ? marked(result.following) : note('没有下文'),
    ...(result.overlapsEarlier || result.overlapsLater ? [note('锚点和相邻片段在时间上有重叠')] : []),
  );
}

var compareView = /*#__PURE__*/Object.freeze({
  __proto__: null,
  attachComparison: attachComparison,
  showContext: showContext
});

export { json };
