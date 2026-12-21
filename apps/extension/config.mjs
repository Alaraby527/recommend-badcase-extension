import { timeFormats } from './time.mjs';
import { validateSession } from './session-config.mjs';

const text = value => typeof value === 'string' && value.trim().length > 0;
const identifier = value => text(value) && /^[a-zA-Z][\w-]*$/.test(value);
const attribute = value => text(value) && /^data-[a-z][a-z0-9-]*$/.test(value);
const filterKeys = ['id', 'start', 'end'];
export const templateKeys = ['object', 'condition', 'actual', 'position'];
export const templateReference = /\{\{([^{}]+)\}\}/g;

function requireConfig(condition, message) {
  if (!condition) throw new Error(message);
}

function unique(values) {
  return new Set(values).size === values.length;
}

function readCondition(condition, fields, scope, label) {
  requireConfig(condition && typeof condition === 'object', `${label}缺少判断条件。`);
  const { op, field, value, min, max } = condition;
  if (op === 'all' || op === 'any') {
    requireConfig(Array.isArray(condition.conditions) && condition.conditions.length > 0, `${label}缺少子条件。`);
    return { op, conditions: condition.conditions.map(child => readCondition(child, fields, scope, label)) };
  }
  if (op === 'count') {
    requireConfig(scope === 'list', `${label}仅列表可使用计数。`);
    requireConfig([min, max].some(Number.isInteger) && [min, max].every(bound =>
      bound === undefined || (Number.isSafeInteger(bound) && bound >= 0)) &&
      (min === undefined || max === undefined || min <= max), `${label}计数范围无效。`);
    const where = condition.where === undefined ? undefined : readCondition(condition.where, fields, 'item', label);
    return { op, min, max, where };
  }
  requireConfig(fields.has(field), `${label}引用未知字段 ${String(field)}。`);
  requireConfig(['duplicate', 'equals', 'range', 'missing'].includes(op), `${label}使用了未知操作符。`);
  requireConfig(scope !== 'list' || op === 'duplicate', `${label}的单行条件可配置为计数的筛选条件。`);
  switch (op) {
    case 'duplicate': {
      requireConfig(scope === 'list' && (min === undefined || (Number.isSafeInteger(min) && min >= 2)),
        `${label}重复检查需要列表和至少两条记录。`);
      return { op, field, min: min ?? 2 };
    }
    case 'equals':
      requireConfig(typeof value === 'string' || Number.isFinite(value), `${label}相等条件需填写文本或数值。`);
      return { op, field, value };
    case 'range':
      requireConfig([min, max].some(Number.isFinite) && [min, max].every(bound =>
        bound === undefined || Number.isFinite(bound)) && (min === undefined || max === undefined || min <= max) &&
        [condition.includeMin, condition.includeMax].every(value => value === undefined || typeof value === 'boolean') &&
        (min !== max || (condition.includeMin !== false && condition.includeMax !== false)),
      `${label}数值范围无效。`);
      return { op, field, min, max, includeMin: condition.includeMin !== false, includeMax: condition.includeMax !== false };
    case 'missing':
      return { op, field };
  }
}

function upgradeLegacy(config) {
  const { result, rule } = config ?? {};
  if (!result || !rule || config.schemaVersion !== undefined) return config;
  return {
    schemaVersion: 2,
    version: config.version, target: config.target, offset: config.offset, filters: config.filters,
    regions: [{
      id: 'result', label: '查询结果', ...result,
      fields: { metric: { selector: result.metric } }, legacyEmpty: true
    }],
    options: { assessments: [rule.assessment], details: [rule.detail] },
    rules: [{
      id: rule.id, name: rule.name, region: 'result', scope: 'item',
      condition: { op: 'range', field: 'metric', min: rule.minimum },
      assessment: rule.assessment, detail: rule.detail, description: rule.description
    }]
  };
}

export function validateConfig(input, validateSelector = () => {}, { allowRetiredMappings = false } = {}) {
  const config = upgradeLegacy(input);
  requireConfig(config?.schemaVersion === 2 && text(config.version) && text(config.target) && text(config.offset),
    '请填写配置结构版本、规则版本、目标页面地址和时区偏移。');
  let target;
  try {
    target = new URL(config.target);
  } catch {
    throw new Error('目标页面地址无效。');
  }
  requireConfig(['http:', 'https:'].includes(target.protocol) && !target.username && !target.password &&
    target.href === target.origin + target.pathname, '目标页请填写 HTTP(S) 源及完整路径，省略查询和片段。');
  requireConfig(/^[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/.test(config.offset), '时区偏移格式示例为 +08:00。');

  function selector(value, label) {
    requireConfig(text(value), `请填写${label}选择器。`);
    try {
      validateSelector(value);
    } catch {
      throw new Error(`${label}的 CSS 选择器无效。`);
    }
    return value.trim();
  }
  function optionalSelector(value, label) {
    return value == null ? undefined : selector(value, label);
  }

  function extraction(value, label) {
    if (value == null) return undefined;
    requireConfig(text(value) && value.length <= 350, `${label}的文本提取模式无效。`);
    try { new RegExp(value, 'u'); } catch { throw new Error(`${label}的文本提取模式无效。`); }
    return value;
  }

  const keys = filterKeys.filter(key => key !== 'id' || config.filters?.id != null);
  const filters = Object.fromEntries(keys.map(key => [key, selector(config.filters?.[key], '筛选控件 ' + key)]));
  requireConfig(unique(Object.values(filters)), '请为筛选控件使用不同选择器。');
  const filterFormat = config.filterFormat ?? 'local';
  requireConfig(timeFormats.includes(filterFormat), '筛选时间格式无效。');

  let workflow;
  if (config.workflow != null) {
    const { footprint, query } = config.workflow;
    const format = footprint?.format ?? 'date';
    requireConfig(filters.id && timeFormats.includes(format), '双日期流程需要用户 ID 和有效的足迹时间格式。');
    workflow = {
      query: selector(query, '顶部查询按钮'),
      ...(footprint != null && { footprint: {
        start: selector(footprint?.start, '足迹开始日期'),
        end: selector(footprint?.end, '足迹结束日期'),
        format
      } })
    };
    const footprintSelectors = workflow.footprint ? [workflow.footprint.start, workflow.footprint.end] : [];
    requireConfig(unique([...Object.values(filters), workflow.query, ...footprintSelectors]),
      '顶部查询和用户足迹须映射到各自的控件。');
    if (config.workflow.automatic != null) {
      const automatic = config.workflow.automatic;
      requireConfig(workflow.footprint && automatic && typeof automatic === 'object' && !Array.isArray(automatic),
        '自动评测需要完整的双日期流程。');
      const calendarKeys = ['start', 'end', 'footStart', 'footEnd'];
      requireConfig(automatic.calendars == null || Object.keys(automatic.calendars).every(key => calendarKeys.includes(key)),
        '日历控件仅支持顶部和足迹的起止时间。');
      const calendars = Object.fromEntries(Object.entries(automatic.calendars ?? {}).map(([key, calendar]) => {
        if (calendar?.type === 'ant-range' || calendar?.type === 'ant') return [key, {
          type: calendar.type, popup: selector(calendar.popup, '日历弹层'),
          ...(calendar.directInput === true && { directInput: true }),
          trigger: optionalSelector(calendar.trigger, '日历触发器')
        }];
        requireConfig(attribute(calendar?.dateAttribute) && (!calendar.monthAttribute || attribute(calendar.monthAttribute)),
          `日历 ${key} 的日期或月份属性无效。`);
        requireConfig(Boolean(calendar.previous) === Boolean(calendar.next) &&
          Boolean(calendar.monthAttribute) === Boolean(calendar.previous), `日历 ${key} 的翻月配置不完整。`);
        return [key, {
          trigger: optionalSelector(calendar.trigger, '日历触发器'),
          popup: selector(calendar.popup, '日历弹层'),
          day: selector(calendar.day, '日历日期'),
          dateAttribute: calendar.dateAttribute,
          monthAttribute: calendar.monthAttribute,
          previous: optionalSelector(calendar.previous, '日历上个月'),
          next: optionalSelector(calendar.next, '日历下个月'),
          hour: optionalSelector(calendar.hour, '日历小时'),
          minute: optionalSelector(calendar.minute, '日历分钟'),
          second: optionalSelector(calendar.second, '日历秒钟'),
          confirm: optionalSelector(calendar.confirm, '日历确认')
        }];
      }));
      const timePrecision = automatic.timePrecision === 'minute' ? 'minute' : 'day';
      requireConfig(automatic.timePrecision == null || ['day', 'minute'].includes(automatic.timePrecision),
        '时间精度应为 day 或 minute。');
      requireConfig(timePrecision !== 'minute' ||
        [filterFormat, format].every(value => ['local', 'datetime-text'].includes(value)),
        '按分钟评测需要两处筛选均支持日期和时间。');
      workflow.automatic = {
        ...(automatic.adapter === 'qax' && { adapter: 'qax' }),
        expandFootprint: optionalSelector(automatic.expandFootprint, '展开足迹'),
        footprintQuery: optionalSelector(automatic.footprintQuery, '足迹查询'),
        image: optionalSelector(automatic.image, '推荐卡片图片'),
        trustedClicks: automatic.trustedClicks === true,
        timePrecision,
        calendars
      };
    }
  }

  requireConfig(Array.isArray(config.regions) && (workflow || config.regions.length > 0), '请至少配置一个结果区。');
  const regions = config.regions.map(region => {
    requireConfig(identifier(region?.id) && text(region.label), '结果区需有编号和名称。');
    const label = region.label.trim();
    const manualReceipt = region.manualReceipt === true;
    const contentReceipt = region.contentReceipt === true;
    requireConfig(!contentReceipt || workflow?.automatic?.adapter === 'qax', `\${label}的内容归属校验需要 QAX 配置。`);
    const manualComplete = region.manualComplete === true;
    requireConfig(!manualReceipt || workflow, `${label}的人工结果归属确认需要双日期流程。`);
    requireConfig(!manualComplete || manualReceipt, `${label}的人工完整性确认需要核对结果归属。`);
    const appliedKeys = manualReceipt || contentReceipt ? [] : filterKeys.filter(key => key !== 'id' || filters.id || region.applied?.id != null);
    requireConfig(appliedKeys.every(key => attribute(region.applied?.[key])) &&
      unique(appliedKeys.map(key => region.applied[key])), `${label}的查询归属属性无效。`);
    const appliedFormat = region.appliedFormat ?? filterFormat;
    requireConfig(timeFormats.includes(appliedFormat), `${label}的查询时间格式无效。`);
    requireConfig(region.revision == null || attribute(region.revision), `${label}的查询批次属性无效。`);
    const rowTime = region.rowTime == null ? undefined : {
      selector: selector(region.rowTime.selector, label + '的行时间'),
      format: region.rowTime.format ?? 'local',
      ...(region.rowTime.fromGroup === true && { fromGroup: true }),
      ...(region.rowTime.extract != null && { extract: extraction(region.rowTime.extract, label + '的行时间') })
    };
    requireConfig(!rowTime || timeFormats.includes(rowTime.format), `${label}的行时间格式无效。`);
    const group = region.group == null ? undefined : {
      selector: selector(region.group.selector, label + '的列表'),
      key: region.group.key,
      ...(region.group.heading != null && { heading: selector(region.group.heading, label + '的列表标题'),
        extract: extraction(region.group.extract, label + '的列表键') }),
      ...(region.group.merge === true && { merge: true })
    };
    requireConfig(!group || (group.heading ? Boolean(group.extract) : attribute(group.key)), `${label}的列表关联属性无效。`);
    requireConfig(!rowTime?.fromGroup || group, `${label}的行时间需要关联列表。`);
    requireConfig(region.fields && typeof region.fields === 'object' && !Array.isArray(region.fields),
      `请填写${label}的结果字段。`);
    const fields = Object.fromEntries(Object.entries(region.fields).map(([name, field]) => {
      requireConfig(identifier(name), `${label}存在无效字段名。`);
      const textValues = field?.textValues;
      requireConfig(textValues == null || (Array.isArray(textValues) && textValues.every(entry =>
        text(entry?.pattern) && text(entry?.value))), `${label}字段 ${name} 的文本映射无效。`);
      return [name, {
        selector: selector(field?.selector, label + '字段 ' + name),
        missing: optionalSelector(field.missing, label + '字段 ' + name + '的缺项标记'),
        ...(field.extract != null && { extract: extraction(field.extract, label + '字段 ' + name) }),
        ...(textValues?.length && { textValues: textValues.map(({ pattern, value }) =>
          ({ pattern: extraction(pattern, label + '字段 ' + name), value: value.trim() })) })
      }];
    }));
    const coverageStart = region.coverageStart;
    const coverageFromFilter = region.coverageFromFilter === true;
    const coverageFormat = region.coverageFormat ?? rowTime?.format;
    requireConfig(coverageStart == null || attribute(coverageStart), `${label}的历史覆盖起点属性无效。`);
    requireConfig(coverageStart == null || timeFormats.includes(coverageFormat), `${label}的历史覆盖起点格式无效。`);
    requireConfig(region.stage == null || (workflow && ['top', 'footprint'].includes(region.stage)), `${label}的查询阶段无效。`);
    requireConfig(!coverageFromFilter || (!coverageStart && region.stage === 'footprint' &&
      workflow?.footprint && rowTime && (region.complete || manualComplete || contentReceipt)), `${label}的筛选起点覆盖需要完整足迹确认。`);
    return {
      id: region.id, label, region: selector(region.region, label), ready: selector(region.ready, label + '就绪'),
      loading: optionalSelector(region.loading, label + '加载中'), empty: optionalSelector(region.empty, label + '空结果'),
      complete: optionalSelector(region.complete, label + '完整结果'), revision: region.revision ?? undefined,
      incomplete: optionalSelector(region.incomplete, label + '未加载完整'),
      legacyEmpty: region.legacyEmpty === true, required: region.required !== false,
      applied: Object.fromEntries(appliedKeys.map(key => [key, region.applied[key]])), appliedFormat,
      rows: selector(region.rows, label + '结果行'),
      product: workflow && region.product == null ? undefined : selector(region.product, label + '商品 ID'),
      ...(region.productExtract != null && { productExtract: extraction(region.productExtract, label + '商品 ID') }),
      fields, rowTime, group,
      ...(coverageStart != null && { coverageStart, coverageFormat }),
      ...(coverageFromFilter && { coverageFromFilter }),
      ...(manualReceipt && { manualReceipt }),
      ...(contentReceipt && { contentReceipt }),
      ...(manualComplete && { manualComplete }),
      ...(region.stage != null && { stage: region.stage })
    };
  });
  requireConfig(unique(regions.map(region => region.id)) && unique(regions.map(region => region.region)),
    '结果区编号及选择器须各自唯一。');

  const options = {};
  for (const key of ['assessments', 'details']) {
    const values = config.options?.[key];
    requireConfig(Array.isArray(values) && values.every(text) && unique(values),
      '评估和细分选项须为互不重复的文本。');
    options[key] = [...values];
  }
  requireConfig(Array.isArray(config.rules), '请填写规则列表。');
  const rules = config.rules.map(rule => {
    requireConfig(text(rule?.id) && text(rule.name) && text(rule.description) && ['item', 'list'].includes(rule.scope),
      '每条规则需要编号、名称、检查粒度和描述模板。');
    const label = `规则 ${rule.id}`;
    const region = regions.find(region => region.id === rule.region);
    requireConfig(region, `${label}引用未知结果区。`);
    const fields = new Set(Object.keys(region.fields));
    const settings = {};
    for (const key of ['enabled', 'imageDependent', 'requiresComplete']) {
      requireConfig(rule[key] === undefined || typeof rule[key] === 'boolean', `${label}的 ${key} 须为布尔值。`);
      settings[key] = rule[key] ?? (key === 'enabled');
    }
    requireConfig(rule.owner === undefined || ['review', 'business'].includes(rule.owner), `${label}的归属无效。`);
    const references = {};
    for (const key of ['requiredFields', 'evidence']) {
      const values = rule[key] ?? [];
      requireConfig(Array.isArray(values) && unique(values) && values.every(value => fields.has(value)),
        `${label}的 ${key} 引用了未知或重复字段。`);
      references[key] = [...values];
    }
    const description = rule.description.trim();
    for (const [, key] of description.matchAll(templateReference)) {
      requireConfig(templateKeys.includes(key) || references.evidence.some(field => key === 'field.' + field),
        `${label}的描述模板引用未知字段 ${key}。`);
    }
    requireConfig(!/[{}]{2}/.test(description.replace(templateReference, '')), `${label}的描述模板格式无效。`);
    const condition = readCondition(rule.condition, fields, rule.scope, label);
    const when = rule.when === undefined ? undefined : readCondition(rule.when, fields, rule.scope, label);
    const exception = rule.exception === undefined ? undefined : readCondition(rule.exception, fields, rule.scope, label);
    if (!allowRetiredMappings) {
      requireConfig(options.assessments.includes(rule.assessment) &&
        (rule.detail === null || options.details.includes(rule.detail)), `${label}的结果选项映射无效。`);
    }
    return {
      id: rule.id.trim(), name: rule.name.trim(), description, region: region.id, scope: rule.scope,
      ...settings, ...references, owner: rule.owner ?? 'review', condition, when, exception,
      assessment: rule.assessment ?? null, detail: Object.hasOwn(rule, 'detail') ? rule.detail : undefined
    };
  });
  requireConfig(unique(rules.map(rule => rule.id)), '规则编号须唯一。');
  if (!allowRetiredMappings) {
    requireConfig(options.details.every(detail => rules.some(rule => rule.detail === detail)), '每个细分选项须绑定至少一条规则。');
  }
  requireConfig(config.session == null || workflow?.footprint, '会话规则需要完整的双日期流程。');
  const session = validateSession(config.session, regions, workflow?.automatic?.adapter === 'qax');
  return { schemaVersion: 2, version: config.version.trim(), target: target.href, offset: config.offset,
    filters, filterFormat, regions, options, rules, ...(workflow && { workflow }), ...(session && { session }) };
}
