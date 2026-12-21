import { templateReference } from './config.mjs';
import { localMinute, readTime } from './time.mjs';

const hit = '命中 Badcase';
const uncertain = '存疑';
const labelValue = value => value == null ? '无法读取' : value === '' ? '缺项' : String(value);
const numeric = value => /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value) ? Number(value) : NaN;
const outcome = (matches, expected, actual, rows, reason) => ({ matches, expected, actual, rows, reason });
const isReady = area => ['已读取', '已确认空结果'].includes(area.status);

function bound(value, condition) {
  const { min, max, includeMin = true, includeMax = true } = condition;
  return (min === undefined || (includeMin ? value >= min : value > min)) &&
    (max === undefined || (includeMax ? value <= max : value < max));
}

function boundsText(subject, { min, max, includeMin = true, includeMax = true }) {
  return [
    min === undefined ? '' : `${subject} ${includeMin ? '≥' : '>'} ${min}`,
    max === undefined ? '' : `${subject} ${includeMax ? '≤' : '<'} ${max}`
  ].filter(Boolean).join(' 且 ');
}

function combine(results, op) {
  const states = results.map(result => result.matches);
  const all = op === 'all';
  const matches = states.includes(!all) ? !all : states.includes(null) ? null : all;
  return outcome(matches, results.map(result => `（${result.expected}）`).join(all ? ' 且 ' : ' 或 '),
    results.map(result => result.actual).join('；'), results.flatMap(result => result.rows),
    results.find(result => result.reason)?.reason);
}

function evaluateCondition(condition, rows) {
  const { op, field, value } = condition;
  if (op === 'all' || op === 'any') return combine(
    condition.conditions.map(child => evaluateCondition(child, rows)), op
  );
  if (op === 'count') {
    const results = condition.where ? rows.map(row => evaluateCondition(condition.where, [row])) : [];
    const matched = condition.where ? rows.filter((_, index) => results[index].matches === true) : rows;
    const unknown = results.filter(result => result.matches === null).length;
    const count = matched.length;
    const maximum = count + unknown;
    const expected = boundsText('计数', condition) +
      (condition.where ? `（筛选条件：${describeWhere(condition.where)}）` : '');
    const canMatch = (condition.min === undefined || maximum >= condition.min) &&
      (condition.max === undefined || count <= condition.max);
    const matches = !canMatch ? false : bound(count, condition) && bound(maximum, condition) ? true : null;
    return outcome(matches, expected, unknown ? `${count}–${maximum} 条（${unknown} 条无法确认）` : `${count} 条`,
      matched, matches === null ? '部分过滤条件无法确认。' : undefined);
  }
  if (op === 'duplicate') {
    const groups = new Map();
    let unknown = 0;
    for (const row of rows) {
      const value = row.fields[field];
      if (value == null) unknown++;
      else if (value !== '') {
        const matches = groups.get(value) ?? [];
        matches.push(row);
        groups.set(value, matches);
      }
    }
    const repeated = [...groups].filter(([, samples]) => samples.length >= condition.min);
    const size = [...groups.values()].reduce((max, group) => Math.max(max, group.length), 0);
    const expected = `${field}相同值至少出现 ${condition.min} 次`;
    if (repeated.length) return outcome(true, expected, repeated.map(([value, group]) =>
      `${value} × ${group.length}`).join('；'), repeated.flatMap(([, group]) => group));
    const matches = size + unknown >= condition.min ? null : false;
    return outcome(matches, expected, `已确认最大重复次数 ${size}，无法读取 ${unknown} 条`, [],
      matches === null ? `${field}存在无法读取的字段。` : undefined);
  }
  if (rows.length !== 1) return outcome(null, describeWhere(condition), '无法确认', [], '单行条件缺少唯一的检查行。');
  const actual = rows[0].fields[field];
  const expected = describeWhere(condition);
  if (actual == null) return outcome(null, expected, labelValue(actual), rows, `${field}字段无法读取。`);
  if (op === 'missing') return outcome(actual === '', expected, labelValue(actual), rows);
  if (op === 'equals' && typeof value === 'string') return outcome(actual === value, expected, labelValue(actual), rows);
  const number = numeric(actual);
  if (!Number.isFinite(number)) {
    return outcome(null, expected, labelValue(actual), rows, `${field}字段无法确认为数值。`);
  }
  return outcome(op === 'equals' ? number === value : bound(number, condition), expected, labelValue(actual), rows);
}

function describeWhere(condition) {
  if (condition.op === 'all' || condition.op === 'any') {
    return condition.conditions.map(child => `（${describeWhere(child)}）`).join(condition.op === 'all' ? ' 且 ' : ' 或 ');
  }
  if (condition.op === 'equals') return `${condition.field} = ${JSON.stringify(condition.value)}`;
  if (condition.op === 'missing') return `${condition.field}已确认缺项`;
  return boundsText(condition.field, condition);
}

function conditionFields(condition) {
  if (!condition) return [];
  if (condition.conditions) return condition.conditions.flatMap(conditionFields);
  if (condition.where) return conditionFields(condition.where);
  return condition.field ? [condition.field] : [];
}

function makeArea(area, snapshot, start, end, offset) {
  if (!isReady(area)) return area;
  const rows = [];
  let timeUnknown = 0;
  for (const row of area.rows) {
    if (area.timeFormat) {
      const time = readTime(row.time, offset, area.timeFormat);
      if (!Number.isFinite(time)) {
        timeUnknown++;
        continue;
      }
      if (time < start || time >= end) continue;
    }
    rows.push(row);
  }
  const targets = rows.filter(row => row.id === snapshot.id);
  return {
    ...area, rows, targets, read: area.rows.length, timeUnknown,
    unidentified: rows.filter(row => !row.id).length,
    listUnknown: targets.some(row => !row.group),
    complete: area.complete && timeUnknown === 0
  };
}

function evaluateRule(rule, area, id, located) {
  const base = { rule, area: area.label };
  const itemObject = `商品 ${id}`;
  const status = (state, reason, details = {}) => ({ ...base, status: state, reason, ...details });
  if (!rule.enabled) return [status('未执行', '规则已停用。')];
  if (rule.imageDependent || rule.owner === 'business') {
    return [status('未执行', rule.imageDependent ? '依赖图片判断。' : '规则归属为业务。')];
  }
  if (!isReady(area)) return [status(uncertain, area.reason)];

  function inspect(rows, object, objectKey, complete = area.complete) {
    const details = { object, objectKey };
    if (rule.requiresComplete && !complete) {
      return status(uncertain, '当前读取范围未确认完整，无法执行集合统计。', details);
    }
    const when = rule.when && evaluateCondition(rule.when, rows);
    if (when?.matches === false) return status('不适用', when.expected, { ...details, result: when });
    if (when?.matches === null) return status(uncertain, when.reason, { ...details, result: when });

    const exception = rule.exception && evaluateCondition(rule.exception, rows);
    if (exception?.matches === true) {
      return status('豁免', exception.expected, { ...details, result: exception });
    }
    const unknownField = rule.requiredFields.find(field => rows.some(row => row.fields[field] == null));
    if (unknownField) return status(uncertain, `${unknownField}字段无法读取。`, details);
    const result = evaluateCondition(rule.condition, rows);
    const evidence = Object.fromEntries(rule.evidence.map(field => [field,
      [...new Set(rows.map(row => labelValue(row.fields[field])))].join('、') || '—'
    ]));
    const matchedRows = [...new Set(result.rows.map(row => row.position))];
    const checkedRows = [...new Set(rows.map(row => row.position))];
    const position = matchedRows.length
      ? `${area.label} · 第 ${matchedRows.join('、')} 行`
      : `${area.label} · ${rows.length ? '当前关联列表' : '已确认空集合'}`;
    const range = `读取 ${rows.length} 行${checkedRows.length ? `（第 ${checkedRows.join('、')} 行）` : ''} · ${complete ? '范围完整' : '当前已加载范围'}`;
    const observation = { ...details, result, evidence, position, range };
    if (result.matches === false) return status('未命中', undefined, observation);
    if (result.matches === null) return status(uncertain, result.reason, observation);
    if (exception?.matches === null) return status(uncertain, `例外无法确认。${exception.reason ?? ''}`, {
      ...observation, exception
    });
    const fields = [...new Set([...conditionFields(rule.condition), ...rule.evidence])];
    const evidenceSections = [{
      scope: [rows[0]?.group && `列表 ${rows[0].group}`].filter(Boolean),
      unit: '结果行',
      summary: range,
      rows: rows.map(row => ({
        position: row.position, id: row.id,
        fields: [...(row.time ? [['记录时间', row.time]] : []),
          ...fields.map(field => [field, labelValue(row.fields[field])])]
      }))
    }];
    const actual = rule.condition.op === 'duplicate' && fields.length
      ? `${object}中，${rule.condition.field}的重复值为 ${result.actual}，达到至少 ${rule.condition.min} 次的触发线。`
      : `${object}中观察到 ${result.actual}，满足触发条件。`;
    return status(hit, undefined, { ...observation, actual, evidenceSections });
  }

  if (rule.scope === 'item') {
    if (!area.targets.length) {
      const reason = area.timeUnknown || area.unidentified ? '部分行的商品 ID 或时间归属无法确认。' : '本次读取范围内未定位到商品。';
      return [status(area.timeUnknown || area.unidentified ? uncertain : '不适用', reason)];
    }
    const details = area.targets.map(row => inspect([row], itemObject, id));
    if (area.timeUnknown || area.unidentified) details.push(status(uncertain, '部分行的商品 ID 或时间归属无法确认。'));
    return details;
  }

  const groupKeys = [...new Set(area.targets.map(row => row.group).filter(Boolean))];
  if (!area.rows.length && area.status === '已确认空结果' && area.groups.length === 1) groupKeys.push(area.groups[0]);
  const groupUncertain = area.timeUnknown || area.unidentified || area.rows.some(row => !row.group);
  const details = groupKeys.map(key => inspect(
    area.rows.filter(row => row.group === key), `列表 ${key}`, `${area.id}:${key}`, area.complete && !groupUncertain
  ));
  if (area.listUnknown || (area.status !== '已确认空结果' &&
      ((located && !groupKeys.length) || groupUncertain))) {
    details.push(status(uncertain, '无法确认目标商品与列表的关联，或列表仍有归属不明的行。'));
  }
  return details.length ? details : [status('不适用', '本次范围没有可定位的关联列表。')];
}

function makeProblems(checks, options) {
  const problems = new Map();
  for (const [index, check] of checks.entries()) {
    if (check.status !== hit) continue;
    const { rule, result, object, objectKey, position, evidence } = check;
    const category = rule.scope === 'item' ? '商品item' : '用户list';
    const assessment = options.assessments.includes(rule.assessment) ? rule.assessment : '待映射';
    const detail = rule.detail === null ? '—' : options.details.includes(rule.detail) ? rule.detail : '待映射';
    const key = JSON.stringify([objectKey, category, assessment, detail,
      assessment === '待映射' || detail === '待映射' ? index : null]);
    const fields = { object, condition: result.expected, actual: result.actual, position };
    for (const [name, value] of Object.entries(evidence)) fields['field.' + name] = value;
    const description = rule.description.replace(templateReference, (_, name) => fields[name]);
    const problem = problems.get(key) ?? { object, category, assessment, detail, descriptions: [], hits: [] };
    if (!problem.descriptions.includes(description)) problem.descriptions.push(description);
    problem.hits.push(check);
    problems.set(key, problem);
  }
  return [...problems.values()];
}

export function evaluate(snapshot, config, input) {
  if (!snapshot.ok) return { status: uncertain, reason: snapshot.message, areas: [], checks: [], problems: [] };
  const start = localMinute(input.start, config.offset);
  const end = localMinute(input.exclusiveEnd ?? input.end, config.offset);
  const areas = snapshot.regions.map(area => makeArea(area, snapshot, start, end, config.offset));
  const located = areas.some(area => area.targets?.length);
  const byId = new Map(areas.map(area => [area.id, area]));
  const checks = config.rules.flatMap(rule => evaluateRule(rule, byId.get(rule.region), snapshot.id, located));
  const problems = makeProblems(checks, config.options);
  const requiredUnknown = areas.find(area => area.required && (!isReady(area) || area.timeUnknown || area.unidentified));
  const unresolved = checks.find(check => check.status === uncertain);
  const summary = { areas, checks, problems };
  if (problems.length) return { ...summary, status: hit };
  if (unresolved || requiredUnknown) return { ...summary, status: uncertain,
    reason: unresolved?.reason ?? requiredUnknown.reason ?? '部分行的商品 ID 或时间归属无法确认。' };
  if (!checks.length || checks.every(check => check.status === '未执行')) {
    return { ...summary, status: '未执行', reason: '本次没有参与判定的规则。' };
  }
  if (!located) return { ...summary, status: '未定位商品', reason: '本次读取范围内未定位到商品。请核对商品 ID、时间和页面范围。' };
  if (!checks.some(check => check.status === '未命中' || check.status === '豁免')) {
    return { ...summary, status: '无适用检查项', reason: '当前商品没有适用的已启用规则。' };
  }
  const scope = areas.filter(isReady).map(area => `${area.label} ${area.rows.length} 行`).join('、');
  return { areas, checks, status: '未命中', problems: [{
    category: '无问题', assessment: '无问题', detail: '—',
    descriptions: [`本次已确认范围（${scope}）内的适用规则均未命中。`], hits: []
  }] };
}
