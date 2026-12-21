import assert from 'node:assert/strict';
import test from 'node:test';
import { exampleConfig, exampleInput } from '../apps/extension/example.mjs';
import { validateConfig } from '../apps/extension/config.mjs';
import { evaluate } from '../apps/extension/engine.mjs';
import { pageInputs } from '../apps/extension/page.mjs';
import { validateInput } from '../apps/extension/review.mjs';

function config(edit = () => {}) {
  const copy = structuredClone(exampleConfig);
  edit(copy);
  return validateConfig(copy);
}

function snapshot() {
  return {
    ok: true, id: '00042',
    regions: [
      {
        id: 'result', label: '演示商品', status: '已读取', complete: true,
        rows: [
          { position: 1, id: '42', fields: { metric: '99', flag: '复核', exception: '普通' } },
          { position: 2, id: '00042', fields: { metric: '92', flag: '复核', exception: '普通' } }
        ]
      },
      {
        id: 'lists', label: '演示列表', status: '已读取', complete: true, groups: ['A'],
        rows: [
          { position: 1, id: '00042', group: 'A', fields: { color: '紫' } },
          { position: 2, id: '00018', group: 'A', fields: { color: '紫' } }
        ]
      }
    ]
  };
}

test('AC-01/02 preserve textual IDs, parse local dates and map independent time formats', () => {
  const valid = validateInput({ ...exampleInput, id: ' 00042 ' }, '+08:00');
  assert.deepEqual(valid.errors, {});
  assert.equal(valid.filters.id, '00042');
  const invalid = validateInput({ id: ' ', start: exampleInput.start, end: exampleInput.start }, '+08:00');
  assert.deepEqual(Object.keys(invalid.errors), ['id', 'end']);
  assert.ok(validateInput({ ...exampleInput, start: '2026-02-30T09:00' }, '+08:00').errors.start);
  const configured = config(value => {
    value.filterFormat = 'iso';
    value.regions[0].appliedFormat = 'unix-s';
  });
  const values = pageInputs(configured, valid.filters);
  assert.equal(values.controls.start, '2026-11-20T01:00:00.000Z');
  assert.equal(values.applied.result.start, String(Date.parse('2026-11-20T01:00:00Z') / 1000));
  assert.equal(values.applied.lists.start, '2026-11-20T01:00:00.000Z');
});

test('QAX sampling uses the device and shared date range without a feedback timestamp', () => {
  const values = { id: '00001', start: '2026-11-29', end: '2026-12-02' };
  const valid = validateInput(values, '+08:00', true);
  assert.deepEqual(valid.errors, {});
  assert.equal(valid.filters.id, '00001');
  assert.equal(valid.filters.start, '2026-11-29T00:00');
  assert.equal(valid.filters.end, '2026-12-02T00:00');
  assert.equal('feedbackAt' in pageInputs(config(), valid.filters), false);
});

test('AC-13 validates references, operators, IDs, option coverage and templates', () => {
  assert.deepEqual(validateConfig(config()), config());
  assert.throws(() => config(value => { value.filters.end = value.filters.start; }), /不同选择器/);
  assert.throws(() => config(value => { value.rules[0].id = value.rules[1].id; }), /编号须唯一/);
  assert.throws(() => config(value => { value.rules[0].condition.field = 'unknown'; }), /未知字段/);
  assert.throws(() => config(value => { value.rules[0].condition.op = 'script'; }), /未知操作符/);
  assert.throws(() => config(value => { value.rules[0].description = '{{field.unknown}}'; }), /模板引用未知字段/);
  assert.throws(() => config(value => { value.options.details.push('闲置选项'); }), /至少一条/);
  assert.throws(() => config(value => { value.rules[0].assessment = '未知'; }), /映射无效/);
});

test('upgrades the previous installed configuration without rewriting its local values', () => {
  const previous = {
    target: exampleConfig.target, version: '旧版', offset: exampleConfig.offset, filters: exampleConfig.filters,
    result: { ...exampleConfig.regions[0], metric: '[data-field="score"]' },
    rule: { id: 'MOCK-001', name: '分值过高', assessment: '模拟质量问题', detail: '演示分值达到上限',
      description: '模拟描述', minimum: 80 }
  };
  const migrated = validateConfig(previous);
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.rules[0].condition.min, 80);
  assert.equal(migrated.version, '旧版');
  assert.equal(previous.regions, undefined);
});

test('AC-04/16 groups two item hits and the associated list in separate problems', () => {
  const findings = evaluate(snapshot(), config(), exampleInput);
  assert.equal(findings.status, '命中 Badcase');
  assert.deepEqual(findings.problems.map(problem => [problem.category, problem.hits.length]), [
    ['商品item', 2], ['用户list', 1]
  ]);
  assert.match(findings.problems[0].hits[0].position, /第 2 行/);
  assert.match(findings.problems[0].descriptions[0], /00042.*92.*80/);
});

test('AC-05/06 yields no issue after an exception and raises unknown only if it could change the outcome', () => {
  const data = snapshot();
  const [item, list] = data.regions;
  const row = item.rows[1];
  row.fields.flag = '普通';
  list.rows[1].fields.color = '绿';
  row.fields.exception = '演示校准';
  let result = evaluate(data, config(), exampleInput);
  assert.equal(result.status, '未命中');
  assert.deepEqual(result.problems.map(problem => [problem.category, problem.assessment, problem.detail, problem.hits.length]),
    [['无问题', '无问题', '—', 0]]);
  assert.equal(result.checks[0].status, '豁免');
  row.fields.exception = null;
  assert.equal(evaluate(data, config(), exampleInput).status, '存疑');
  row.fields.metric = '48';
  assert.equal(evaluate(data, config(), exampleInput).status, '未命中');
});

test('AC-07 keeps independent hits across incomplete regions', () => {
  const data = snapshot();
  data.regions[1] = { id: 'lists', label: '演示列表', status: '查询中', reason: '仍在查询', required: true };
  let result = evaluate(data, config(), exampleInput);
  assert.equal(result.status, '命中 Badcase');
  assert.equal(result.checks.at(-1).status, '存疑');
  data.regions[0].rows[1].fields.metric = '48';
  data.regions[0].rows[1].fields.flag = '普通';
  result = evaluate(data, config(), exampleInput);
  assert.equal(result.status, '存疑');
  assert.deepEqual(result.problems, []);
});

test('AC-08 evaluates explicitly empty sets only with confirmed list identity', () => {
  const data = snapshot();
  for (const area of data.regions) Object.assign(area, { status: '已确认空结果', rows: [] });
  const emptyCount = config(value => {
    value.rules[2].condition = { op: 'count', max: 0 };
    value.rules[2].requiresComplete = true;
  });
  assert.equal(evaluate(data, emptyCount, exampleInput).checks[2].status, '命中 Badcase');
  assert.equal(evaluate(data, config(), exampleInput).status, '未定位商品');
  data.regions[0] = { ...data.regions[0], status: '无法确认', required: true, reason: '缺少明确空结果信号。' };
  assert.equal(evaluate(data, config(), exampleInput).status, '存疑');
});

test('AC-09/10 preserves row-level hits when complete-set or deferred rules cannot run', () => {
  const data = snapshot();
  data.regions[1].complete = false;
  const configured = config(value => {
    value.rules[2].requiresComplete = true;
    value.rules.push({ ...value.rules[0], id: 'MOCK-IMAGE', imageDependent: true });
    value.rules.push({ ...value.rules[0], id: 'MOCK-BUSINESS', owner: 'business' });
  });
  const result = evaluate(data, configured, exampleInput);
  assert.equal(result.status, '命中 Badcase');
  assert.deepEqual(result.checks.map(check => check.status), [
    '命中 Badcase', '命中 Badcase', '存疑', '未执行', '未执行'
  ]);
});

test('AC-15/17 checks only exact in-range rows and flags missing list association independently', () => {
  const data = snapshot();
  const [item, list] = data.regions;
  item.timeFormat = 'local';
  item.rows[0].time = item.rows[1].time = '2026-11-20T09:30';
  item.rows.push({ position: 3, id: '00042', time: '2026-11-20T10:00', fields: item.rows[1].fields });
  list.rows[0].group = undefined;
  const result = evaluate(data, config(), exampleInput);
  assert.equal(result.problems.length, 1);
  assert.equal(result.problems[0].hits.length, 2);
  assert.equal(result.checks.at(-1).status, '存疑');
  assert.equal(result.areas[0].read, 3);
  assert.equal(result.areas[0].rows.length, 2);
});

test('AC-18 retains unresolved legacy-mapping evidence apart from resolved problems', () => {
  const edited = structuredClone(config());
  edited.options.assessments[0] = '模拟新选项';
  edited.rules[1].assessment = '模拟新选项';
  const result = evaluate(snapshot(), validateConfig(edited, undefined, { allowRetiredMappings: true }), exampleInput);
  assert.equal(result.status, '命中 Badcase');
  assert.deepEqual(result.problems.map(problem => problem.assessment), ['待映射', '模拟新选项', '模拟列表问题']);
  assert.equal(result.problems[0].hits[0].result.actual, '92');
});

test('missing distinguishes confirmed absence and unreadable evidence, and count evaluates possible ranges', () => {
  const data = snapshot();
  const configured = config(value => {
    value.rules[0].condition = { op: 'missing', field: 'metric' };
    value.rules[2].condition = { op: 'count', min: 2, max: 3, where: { op: 'equals', field: 'color', value: '紫' } };
  });
  data.regions[0].rows[1].fields.metric = '';
  data.regions[1].rows[1].fields.color = null;
  const result = evaluate(data, configured, exampleInput);
  assert.equal(result.checks[0].status, '命中 Badcase');
  assert.equal(result.checks[2].status, '存疑');
  data.regions[0].rows[1].fields.metric = null;
  assert.equal(evaluate(data, configured, exampleInput).checks[0].status, '存疑');
});
