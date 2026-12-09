import { absent, conflict, identify, invalid, outcomeOf, programs, programOf, reviewerOf, revision, text } from '../intake/contracts.js';
import { currentCaption } from '../intake/captions.js';

const copy = value => structuredClone(value);
const casePattern = /^R[1-9]\d*$/;
export const jointPattern = /^J[1-9]\d*$/;

export function jointOf(state, id) {
  const found = state.joints.find(item => item.id === id);
  if (!found) throw absent('joint', '没有找到联合复核卷');
  return found;
}

function caseOf(state, id) {
  const found = state.cases.find(item => item.id === id);
  if (!found) throw absent('case', '没有找到该案卷');
  return found;
}

function optionalText(value, label, length) {
  if (value === undefined || value === null) return '';
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (normalized.length > length) throw invalid('text', label + '不得超过 ' + length + ' 字');
  return normalized;
}

function findVersion(state, program, id, rev) {
  const entry = state.captions[program]?.find(item => item.id === id);
  return entry?.versions.find(item => item.rev === rev) ?? null;
}

function versionAt(state, program, id, rev) {
  const version = findVersion(state, program, id, rev);
  if (!version) throw absent('caption-version', '指定的转录版本未收到');
  return copy(version);
}

function currentVersionOrNull(state, program, id) {
  const history = state.captions[program]?.find(item => item.id === id);
  return history?.versions.at(-1) ?? null;
}

/**
 * 把登记请求里的关联场次规范化为逐条引用。
 * 显式 links 优先；只给 cases 时从各单场案卷已固定的证据（优先最近正式处置）推导。
 * 每条引用落在它所关联案卷自己的节目转录库里，跨节目互不影响。
 */
export function normalizeLinks(state, input) {
  let raw;
  if (Array.isArray(input?.links)) raw = input.links;
  else if (Array.isArray(input?.cases)) raw = input.cases;
  else throw invalid('joint-links', '请提供联合复核的关联场次');
  if (!raw.length || raw.length > 10) throw invalid('joint-links', '联合卷需关联 1 到 10 条共同说明引用');

  const links = [];
  const keys = new Set();
  for (const entry of raw) {
    const spec = typeof entry === 'string' ? { case: entry } : entry ?? {};
    const caseId = spec.case ?? spec.caseId ?? spec.case_id;
    if (typeof caseId !== 'string' || !casePattern.test(caseId)) {
      throw invalid('case', '关联案卷编号无效，应为 R 加数字');
    }
    const record = caseOf(state, caseId);
    let id = spec.id ?? spec.caption ?? spec.captionId ?? spec.fragment;
    let rev = spec.rev ?? spec.revision;

    if (id === undefined || id === null || id === '') {
      const source = record.decisions.at(-1)?.evidence ?? record.evidence;
      if (!Array.isArray(source) || source.length === 0) {
        throw invalid('joint-links', '案卷 ' + caseId + ' 尚未固定证据，请在联合登记中指定共同片段与版本');
      }
      if (source.length > 1) {
        throw invalid('joint-links', '案卷 ' + caseId + ' 固定了多条证据，请在联合登记中指定共同片段');
      }
      id = source[0].id;
      rev = source[0].rev;
    } else {
      id = identify(id, '共同片段');
    }
    if (rev === undefined || rev === null || rev === '') {
      rev = currentCaption(state, record.program, id).rev;
    } else {
      rev = revision(rev);
    }

    const key = record.program + '/' + id;
    if (keys.has(key)) throw invalid('joint-links', '同一场节目的同一片段不可重复关联');
    keys.add(key);
    if (!findVersion(state, record.program, id, rev)) {
      throw absent('caption-version', '关联的转录版本未收到：' + key + ' v' + rev);
    }
    links.push({ caseId, program: record.program, id, rev, key });
  }

  if (new Set(links.map(link => link.program)).size < 2) {
    throw invalid('joint-links', '联合复核至少关联同一工作室下的两场不同节目');
  }
  const groups = new Set(links.map(link => programOf(link.program).group));
  if (groups.size !== 1) {
    throw conflict('joint-group', '联合复核只能关联同一工作室的两场节目', { groups: [...groups] });
  }
  return links;
}

function jointEvent(record, type, by, at, extra = {}) {
  record.rev++;
  record.events.push({ type, by, at, rev: record.rev, ...extra });
}

export function createJoint(state, fields, actor, at) {
  reviewerOf(actor);
  const note = text(fields.note, '联合复核说明', 400);
  const links = normalizeLinks(state, fields);
  const id = 'J' + state.nextJoint++;
  const group = programOf(links[0].program).group;
  const record = {
    id,
    group,
    owner: actor,
    rev: 0,
    note,
    lines: links.map(link => ({
      key: link.key,
      program: link.program,
      id: link.id,
      rev: link.rev,
      caseId: link.caseId,
      confirmedBy: actor,
      confirmedAt: at,
    })),
    events: [],
    decisions: [],
  };
  jointEvent(record, 'open', actor, at, {
    note,
    links: record.lines.map(line => ({ key: line.key, rev: line.rev })),
  });
  state.joints.push(record);
  return record;
}

function caseTrace(state, line) {
  const record = state.cases.find(item => item.id === line.caseId);
  if (!record) return null;
  return {
    id: record.id,
    phase: record.phase,
    owner: record.owner,
    currentPin: record.evidence.find(marker => marker.id === line.id)?.rev ?? null,
    decisionRevs: record.decisions
      .filter(decision => decision.evidence.some(marker => marker.id === line.id))
      .map(decision => decision.caseRev),
    lastOutcome: record.decisions.at(-1)?.outcome ?? null,
  };
}

/** 单条引用的核对投影：有效与否只取决于本场节目自己的转录版本，与另一场无关。 */
export function projectLine(state, line) {
  const pinned = findVersion(state, line.program, line.id, line.rev);
  const current = currentVersionOrNull(state, line.program, line.id);
  const valid = Boolean(current && current.rev === line.rev);
  return {
    key: line.key,
    program: line.program,
    programTitle: programOf(line.program).title,
    group: null,
    caseId: line.caseId,
    id: line.id,
    rev: line.rev,
    pinned: pinned ? copy(pinned) : null,
    current: current ? copy(current) : null,
    valid,
    stale: valid ? null : { id: line.id, pinned: line.rev, current: current?.rev ?? null },
    case: caseTrace(state, line),
    confirmedBy: line.confirmedBy ?? null,
    confirmedAt: line.confirmedAt ?? null,
  };
}

export function readJointProjection(state, id) {
  const record = jointOf(state, id);
  const lines = record.lines.map(line => ({ ...projectLine(state, line), group: record.group }));
  const stale = lines.filter(line => !line.valid);
  return {
    ...copy(record),
    lines,
    review: {
      lineCount: lines.length,
      validCount: lines.length - stale.length,
      staleCount: stale.length,
      staleKeys: stale.map(line => line.key),
    },
  };
}

export function jointSummary(state, record) {
  let staleCount = 0;
  for (const line of record.lines) {
    const current = currentVersionOrNull(state, line.program, line.id);
    if (!current || current.rev !== line.rev) staleCount++;
  }
  const programIds = [...new Set(record.lines.map(line => line.program))];
  return {
    id: record.id,
    group: record.group,
    owner: record.owner,
    rev: record.rev,
    note: record.note,
    lineCount: record.lines.length,
    programIds,
    programs: programIds.map(id => programOf(id)),
    caseIds: record.lines.map(line => line.caseId),
    validCount: record.lines.length - staleCount,
    staleCount,
    decisionCount: record.decisions.length,
    lastOutcome: record.decisions.at(-1)?.outcome ?? null,
    opened: record.events[0].at,
    changed: record.events.at(-1).at,
  };
}

export function jointQueue(state, filter = {}) {
  const items = state.joints
    .filter(record =>
      (!filter.group || record.group === filter.group) &&
      (!filter.owner || record.owner === filter.owner) &&
      (!filter.program || record.lines.some(line => line.program === filter.program)))
    .map(record => jointSummary(state, record));
  items.sort((left, right) => Number(left.id.slice(1)) - Number(right.id.slice(1)));
  return { seq: state.seq, items };
}

/** 发现同一工作室下、在至少两场节目中出现的同编号片段，供登记时选择共同说明。 */
export function jointCandidates(state) {
  const groups = new Map();
  for (const program of programs) {
    for (const entry of state.captions[program.id] ?? []) {
      const current = entry.versions.at(-1);
      if (!current) continue;
      if (!groups.has(program.group)) groups.set(program.group, new Map());
      const byId = groups.get(program.group);
      if (!byId.has(entry.id)) byId.set(entry.id, new Map());
      byId.get(entry.id).set(program.id, current);
    }
  }
  const items = [];
  for (const [group, byId] of groups) {
    for (const [id, sidesMap] of byId) {
      if (sidesMap.size < 2) continue;
      const sides = [...sidesMap.entries()].map(([program, current]) => ({
        ...copy(current),
        program,
        programTitle: programOf(program).title,
        caseIds: state.cases
          .filter(item => item.program === program &&
            (item.evidence.some(marker => marker.id === id) ||
             item.decisions.some(decision => decision.evidence.some(marker => marker.id === id))))
          .map(item => item.id),
      }));
      items.push({ group, id, text: sides[0].text, sides });
    }
  }
  return { items };
}

function findLine(record, fields) {
  let line;
  if (fields.key) line = record.lines.find(item => item.key === fields.key);
  else if (fields.program && fields.id) {
    line = record.lines.find(item => item.program === fields.program && item.id === fields.id);
  }
  if (!line) throw absent('joint-line', '联合卷中没有该场证据引用');
  return line;
}

function briefLine(line, state) {
  const current = currentVersionOrNull(state, line.program, line.id);
  return {
    key: line.key,
    program: line.program,
    programTitle: programOf(line.program).title,
    caseId: line.caseId,
    id: line.id,
    pinned: line.rev,
    current: current?.rev ?? null,
  };
}

export function applyJointAction(state, actor, action, id, fields, at) {
  reviewerOf(actor);
  const record = jointOf(state, id);
  if (record.rev !== fields.base) {
    throw conflict('stale-joint', '联合卷已更新，请重新读取', { expected: fields.base, actual: record.rev });
  }
  if (action !== 'claim' && actor !== record.owner) {
    throw conflict('owner', '该联合卷由另一名审核员办理', { owner: record.owner });
  }

  if (action === 'claim') {
    if (actor === record.owner) throw conflict('already-owned', '该联合卷已经由你办理');
    const from = record.owner;
    record.owner = actor;
    jointEvent(record, 'claim', actor, at, { from, note: fields.note });
    return { record: readJointProjection(state, id) };
  }

  if (action === 'recheck') {
    const line = findLine(record, fields);
    const candidate = currentCaption(state, line.program, line.id);
    if (candidate.rev !== fields.rev) {
      throw conflict('caption-moved', '片段已有新版，请核对后选择当前版本',
        { id: line.id, pinned: line.rev, current: candidate.rev, requested: fields.rev });
    }
    const from = line.rev;
    line.rev = fields.rev;
    line.confirmedBy = actor;
    line.confirmedAt = at;
    jointEvent(record, 'recheck', actor, at, {
      key: line.key, program: line.program, id: line.id, from, to: fields.rev,
      ...(fields.note ? { note: fields.note } : {}),
    });
    return { record: readJointProjection(state, id) };
  }

  if (action === 'decide') {
    const staleLines = record.lines.filter(line => {
      const current = currentVersionOrNull(state, line.program, line.id);
      return !current || current.rev !== line.rev;
    });
    if (staleLines.length) {
      throw conflict('joint-stale-evidence',
        '联合卷仍有共同说明引用已更正，须逐条重核后才能签发新的正式结论',
        {
          valid: record.lines.filter(line => !staleLines.includes(line)).map(line => briefLine(line, state)),
          stale: staleLines.map(line => briefLine(line, state)),
        });
    }
    jointEvent(record, 'decide', actor, at, { outcome: fields.outcome });
    record.decisions.push({
      jointRev: record.rev,
      by: actor,
      at,
      outcome: outcomeOf(fields.outcome).id,
      reason: fields.note,
      lines: record.lines.map(line => ({
        key: line.key,
        program: line.program,
        programTitle: programOf(line.program).title,
        caseId: line.caseId,
        marker: { id: line.id, rev: line.rev },
        caption: versionAt(state, line.program, line.id, line.rev),
      })),
    });
    return { record: readJointProjection(state, id) };
  }

  throw invalid('action', '没有该联合办理方式');
}

export function readJointInput(action, data) {
  switch (action) {
    case 'open':
      return {
        note: text(data.note, '联合复核说明', 400),
        links: Array.isArray(data.links) ? data.links : null,
        cases: Array.isArray(data.cases) ? data.cases : null,
      };
    case 'claim':
      return { base: revision(data.base), note: text(data.note, '交接说明', 400) };
    case 'recheck':
      return {
        base: revision(data.base),
        key: typeof data.key === 'string' && data.key ? data.key : undefined,
        program: typeof data.program === 'string' && data.program ? identify(data.program, '节目') : undefined,
        id: typeof data.id === 'string' && data.id ? identify(data.id, '片段') : undefined,
        rev: revision(data.rev),
        note: optionalText(data.note, '重核说明', 400),
      };
    case 'decide':
      return {
        base: revision(data.base),
        outcome: outcomeOf(data.outcome).id,
        note: text(data.note, '联合结论说明', 400),
      };
    default:
      throw invalid('action', '没有该联合办理方式');
  }
}

export function exportJointReport(state, id, rev) {
  const record = jointOf(state, id);
  const decision = rev === undefined
    ? record.decisions.at(-1)
    : record.decisions.find(item => item.jointRev === rev);
  if (!decision) throw absent('joint-decision', '没有找到该联合凭证');
  return {
    schema: 2,
    kind: 'joint-certificate',
    id,
    group: record.group,
    note: record.note,
    decision,
  };
}
