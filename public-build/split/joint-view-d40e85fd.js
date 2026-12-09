import { b as button, e as el, d as details, a as actions, t as table, n as note, c as controls, l as label, v as version, s as select, m as marked } from './controls-8c21c4b4.js';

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
        const { attachComparison } = await import('./compare-view-6bfc9171.js');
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
        const { attachComparison } = await import('./compare-view-6bfc9171.js');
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

async function mount(context, view) {
  if (view === 'joints') return mountList(context);
  if (view === 'joint-new') return mountNew(context);
  return mountDetail(context, context.id);
}

export { mount };
