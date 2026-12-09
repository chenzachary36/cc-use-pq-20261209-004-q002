import { outcomes, programs, staff, topics } from '../intake/contracts.js';

const insist = (condition, label) => {
  if (!condition) throw Error('归档校验失败：' + label);
};
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const idOf = (rows, id) => rows.some(row => row.id === id);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function verifyCaptions(state) {
  const index = new Map();
  for (const program of programs) {
    const items = state.captions?.[program.id];
    insist(Array.isArray(items), '缺少节目转录');
    for (const item of items) {
      const key = program.id + '/' + item.id;
      insist(typeof item.id === 'string' && !index.has(key), '片段标识重复');
      insist(Array.isArray(item.versions) && item.versions.length, '缺少转录版本');
      let previous = 0;
      for (const entry of item.versions) {
        insist(entry.id === item.id && Number.isInteger(entry.rev) && entry.rev > previous, '转录版本乱序');
        insist(Number.isInteger(entry.start) && Number.isInteger(entry.end) && entry.start >= 0 && entry.start < entry.end &&
          typeof entry.text === 'string' && entry.text.length > 0, '片段边界或内容非法');
        previous = entry.rev;
      }
      index.set(key, item.versions);
    }
  }
  return index;
}

function verifyEvidence(index, record, evidence, label) {
  insist(Array.isArray(evidence), label);
  const seen = new Set();
  for (const marker of evidence) {
    const versions = index.get(record.program + '/' + marker.id) ?? [];
    insist(!seen.has(marker.id) && versions.some(item => same(item, marker)), label);
    seen.add(marker.id);
  }
}

function verifyCase(record, index, nextCase) {
  insist(/^R[1-9]\d*$/.test(record.id) && Number(record.id.slice(1)) < nextCase &&
    idOf(programs, record.program) && idOf(topics, record.topic) && idOf(staff, record.owner), '案卷身份不完整');
  insist(Number.isInteger(record.rev) && record.rev > 0 && Array.isArray(record.events) &&
    record.events.length === record.rev && record.events[0].type === 'open' &&
    Array.isArray(record.decisions), '案卷版本不连贯');
  verifyEvidence(index, record, record.evidence, '当前证据无法找回');
  let phase = 'open';
  let decisionIndex = 0;
  for (const [i, event] of record.events.entries()) {
    insist(event.rev === i + 1 && idOf(staff, event.by) && time(event.at), '办理历史版本或时间非法');
    switch (event.type) {
      case 'open':
        insist(i === 0, '重复登记');
        break;
      case 'claim':
      case 'annotate':
        insist(phase === 'open', '已结案案卷被直接改写');
        break;
      case 'decide': {
        const decision = record.decisions[decisionIndex++];
        insist(phase === 'open' && decision?.caseRev === event.rev && time(decision.at) &&
          idOf(outcomes, decision.outcome) && decision.by === event.by &&
          typeof decision.reason === 'string', '历史结论与办理事件不符');
        verifyEvidence(index, record, decision.evidence, '历史结论证据被改写');
        phase = 'closed';
        break;
      }
      case 'reopen':
        insist(phase === 'closed', '重复打开案卷');
        phase = 'open';
        break;
      default:
        insist(false, '未知办理事件');
    }
  }
  insist(record.phase === phase && decisionIndex === record.decisions.length, '办理状态与历史不符');
}

function verifyJoints(state, index) {
  insist(Array.isArray(state.joints), '缺少联合复核卷');
  insist(Number.isInteger(state.nextJoint) && state.nextJoint > 0, '联合卷编号序列非法');
  const seen = new Set();
  for (const joint of state.joints) {
    insist(/^J[1-9]\d*$/.test(joint.id) && Number(joint.id.slice(1)) < state.nextJoint, '联合卷身份不完整');
    insist(!seen.has(joint.id), '联合卷编号重复');
    seen.add(joint.id);
    insist(typeof joint.group === 'string' && programs.some(program => program.group === joint.group),
      '联合卷工作室归属非法');
    insist(idOf(staff, joint.owner), '联合卷负责人非法');
    insist(Number.isInteger(joint.rev) && joint.rev > 0 && Array.isArray(joint.events) &&
      joint.events.length === joint.rev && joint.events[0].type === 'open', '联合卷版本不连贯');
    insist(Array.isArray(joint.lines) && joint.lines.length >= 2 && Array.isArray(joint.decisions),
      '联合卷引用不完整');

    const lineByKey = new Map();
    for (const line of joint.lines) {
      const key = line.program + '/' + line.id;
      const program = programs.find(item => item.id === line.program);
      insist(line.key === key && !lineByKey.has(key), '联合卷引用键重复');
      insist(program && program.group === joint.group, '联合卷场次不属于同一工作室');
      insist(state.cases.some(item => item.id === line.caseId), '联合卷关联案卷不存在');
      const versions = index.get(key) ?? [];
      insist(Number.isInteger(line.rev) && versions.some(item => item.rev === line.rev),
        '联合卷引用版本无法找回');
      lineByKey.set(key, line);
    }

    const expectedRev = new Map(joint.events[0].links?.map(item => [item.key, item.rev]) ?? []);
    insist(expectedRev.size === joint.lines.length, '联合卷登记引用与记录不符');
    let decisionIndex = 0;
    for (const [i, event] of joint.events.entries()) {
      insist(event.rev === i + 1 && idOf(staff, event.by) && time(event.at), '联合卷办理历史版本或时间非法');
      switch (event.type) {
        case 'open':
          insist(i === 0, '重复登记联合卷');
          break;
        case 'claim':
          insist(idOf(staff, event.from), '联合卷交接来源非法');
          break;
        case 'recheck': {
          const line = lineByKey.get(event.key);
          insist(line && Number.isInteger(event.from) && Number.isInteger(event.to) &&
            event.to >= event.from && expectedRev.get(event.key) === event.from, '联合卷重核链非法');
          expectedRev.set(event.key, event.to);
          break;
        }
        case 'decide': {
          const decision = joint.decisions[decisionIndex++];
          insist(decision?.jointRev === event.rev && decision.by === event.by && time(decision.at) &&
            idOf(outcomes, decision.outcome) && typeof decision.reason === 'string', '联合结论与办理事件不符');
          insist(Array.isArray(decision.lines) && decision.lines.length === joint.lines.length, '联合凭证引用不完整');
          decision.lines.forEach((certLine, position) => {
            const source = joint.lines[position];
            insist(certLine.key === source.key && certLine.program === source.program &&
              certLine.caseId === source.caseId && certLine.marker?.id === source.id &&
              certLine.marker?.rev === certLine.caption?.rev &&
              certLine.caption?.id === source.id, '联合凭证引用与联合卷身份不一致');
            const versions = index.get(certLine.program + '/' + certLine.marker.id) ?? [];
            insist(versions.some(item => same(item, certLine.caption)), '联合凭证证据快照被改写');
          });
          break;
        }
        default:
          insist(false, '未知联合办理事件');
      }
    }
    for (const line of joint.lines) {
      insist(expectedRev.get(line.key) === line.rev, '联合卷当前引用与重核历史不符');
    }
    insist(decisionIndex === joint.decisions.length, '联合结论数量与历史不符');
  }
}

export function auditArchive(state) {
  insist(state?.schema === 1 && Number.isInteger(state.seq) && state.seq >= 0 &&
    Number.isInteger(state.nextCase) && state.nextCase > 0 && Array.isArray(state.cases) &&
    state.operations && Object.getPrototypeOf(state.operations) === Object.prototype, '格式未知');
  const index = verifyCaptions(state);
  const seen = new Set();
  for (const record of state.cases) {
    insist(!seen.has(record.id), '案卷编号重复');
    verifyCase(record, index, state.nextCase);
    seen.add(record.id);
  }
  verifyJoints(state, index);
  const sequences = new Set();
  for (const receipt of Object.values(state.operations)) {
    insist(typeof receipt.version === 'string' && Number.isInteger(receipt.seq) &&
      receipt.seq >= 1 && receipt.seq <= state.seq && !sequences.has(receipt.seq) && receipt.result, '操作凭证非法');
    sequences.add(receipt.seq);
  }
  insist(sequences.size === state.seq, '操作凭证不完整');
}
