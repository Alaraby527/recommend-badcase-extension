import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateSession, applyManualCheck } from '../apps/extension/session.mjs';
import { validateConfig } from '../apps/extension/config.mjs';
import { validateSession } from '../apps/extension/session-config.mjs';
import { pageInputs } from '../apps/extension/page.mjs';
import { validateInput } from '../apps/extension/review.mjs';
import { qaxConfig } from '../apps/extension/qax.mjs';
import { modelSettings, modelSuggestions, modelAssessments } from '../apps/extension/model.mjs';

const workflow = {
  query: '#submit',
  footprint: { start: '#history-start', end: '#history-end', format: 'date' }
};
const start = '2027-02-01';
const end = '2027-02-20';
const offset = '+00:00';
const input = validateInput({ id: '000003', start, end }, offset, true).filters;

test('the two stages map the same calendar dates and include the final day in evaluation', () => {
  const config = validateConfig({
    schemaVersion: 2, version: 'Unit test', target: 'https://example.invalid/test', offset,
    workflow, filters: { id: '#key', start: '#from', end: '#to' }, filterFormat: 'local',
    regions: [], options: { assessments: [], details: [] }, rules: []
  });
  const values = pageInputs(config, input);
  assert.equal(values.id, '000003');
  assert.equal(values.controls.start, start + 'T00:00');
  assert.equal(values.controls.end, end + 'T23:59');
  assert.equal(values.footprint.start, start);
  assert.equal(values.footprint.end, end);
  assert.equal(input.exclusiveEnd, '2027-02-21T00:00');
  assert.deepEqual(validateInput({ id: '000003', start, end: start }, offset, true).errors, {});
});

const cards = {
  region: 'cards', slot: 'slot', pv: 'views', color: 'variant', kind: 'type',
  collectionValue: 'group', pvAtRequest: true, l1: 'segment', l2: 'subsegment'
};
const events = { region: 'events', l1: 'segment', l2: 'subsegment', action: 'action', weights: { find: 4, tap: 1 } };
const rateRule = { id: 'T1', type: 'similarityOrRate', name: '样本对比', assessment: '测试', window: 3, rate: 0.5, minPv: 4 };
const slotsRule = { id: 'T2', type: 'repeatedSlots', name: '样本计数', assessment: '测试', slots: 3, minPv: 4 };
const interestRule = {
  id: 'T3', type: 'interest', name: '样本时间', assessment: '测试',
  recentDays: 6, requestCount: 2, minShare: 0.3, newRatio: 0.4, existingRatio: 0.6,
  screen: { historyDays: 10, rollingDays: 3, formationCount: 2, activeCount: 1, fallbackSlots: 5 }
};

const requestTime = '2027-02-20T09:00';
const makeCard = (slot, values = {}) => ({
  id: 'card-' + slot, group: 'R1', position: slot, time: requestTime, ...values,
  fields: { slot: String(slot), variant: 'V1', views: '4', type: 'item', segment: 'X', subsegment: 'x', ...values.fields }
});
const makeEvent = (time, segment, action = 'tap') => ({
  id: '', time, fields: { segment, subsegment: segment.toLowerCase(), action }
});
const makeSnapshot = (rows, actions = []) => ({
  ok: true, id: '000003',
  regions: [
    { id: 'cards', label: '样本', status: '已读取', rows, complete: true, timeFormat: 'local' },
    { id: 'events', label: '事件', status: '已读取', rows: actions, complete: true,
      timeFormat: 'local', coverageStart: '2027-02-01T00:00' }
  ]
});
function check(rows, rules, marks, actions) {
  const config = { offset, session: { cards, events, rules } };
  return evaluateSession(makeSnapshot(rows, actions), config, input, marks);
}

test('manual rule decisions only store pass or fail and preserve automatic findings', () => {
  const pending = { status: '存疑', rule: { id: '24', name: '规格利益点' },
    result: { matches: null, actual: '标签区未读取' }, reason: '缺实际规格' };
  assert.throws(() => applyManualCheck(pending, { matches: null }), /通过或不通过/);
  const pass = applyManualCheck(pending, { matches: false });
  assert.equal(pass.status, '未命中');
  assert.equal(pass.result.automaticResult.reason, '缺实际规格');
  assert.equal(pass.result.manualDecision.matches, false);
  const fail = applyManualCheck(pending, { matches: true });
  assert.equal(fail.status, '命中 Badcase');
  assert.throws(() => applyManualCheck(fail, { matches: false }), /不能/);
  assert.throws(() => applyManualCheck({ ...pending, result: { modelScores: [{}] } },
    { matches: false }), /不能/);
});

test('whole-rule manual review recomputes device state and keeps scenario observation nonblocking', () => {
  const rules = ['15', '04'].map(id => ({ id, type: 'qaxRule', name: '虚构规则' + id, assessment: '测试' }));
  const rows = [makeCard(1)];
  assert.equal(check(rows, rules).status, '存疑');
  const manualChecks = {
    '15': { matches: true },
    '04': { matches: false }
  };
  const result = check(rows, rules, { manualChecks });
  assert.equal(result.status, '未命中');
  assert.equal(result.checks[0].status, '已记录');
  assert.equal(result.checks[1].result.manualDecision.matches, false);
  manualChecks['04'] = { matches: true };
  assert.equal(check(rows, rules, { manualChecks }).status, '命中 Badcase');
});

test('QAX matching uses earlier rows and prepares only the first two brushes for an explicitly enabled model', async () => {
  const qax = qaxConfig();
  const config = { ...qax, offset, session: {
    cards: { ...cards, label: 'title' }, events,
    rules: qax.session.rules.filter(rule => ['01', '15', '16'].includes(rule.id))
  } };
  const snapshot = makeSnapshot([
    makeCard(1, { fields: { title: '样本一' } }),
    makeCard(1, { group: 'R2', time: '2027-02-20T09:30', fields: { title: '样本二', subsegment: 'y' } }),
    makeCard(1, { group: 'R3', time: '2027-02-20T10:30', fields: { title: '第三刷' } })
  ], [
    makeEvent('2027-01-31T08:00', 'Z'),
    makeEvent('2027-02-20T08:00', 'X'),
    makeEvent('2027-02-20T09:15', 'Y'),
    makeEvent('2027-02-20T10:00', 'X')
  ]);
  snapshot.profile = { 用户性别: '男', 地域: '样本市', 人群画像标签: '不传输的样本标签' };
  snapshot.regions[1].rows[1].fields.observedPrice = '100';
  const local = evaluateSession(snapshot, config, input);
  assert.equal(local.model, undefined);
  assert.equal(local.statistics.count, 3);
  assert.equal(local.statistics.excluded, 1);
  assert.deepEqual(local.statistics.prices, [['100 元以上至不足 300 元', 1], ['价格缺失', 2]]);
  assert.deepEqual(local.statistics.brushes.map(brush => [brush.earlierCategories, brush.overlap]), [[1, 1], [2, 1]]);
  const result = evaluateSession(snapshot, config, input, { model: true });
  assert.deepEqual(result.checks, local.checks);
  assert.deepEqual(result.model.evidence.brushes.map(brush => brush.behavior.total), [1, 2]);
  assert.deepEqual({ ...result.model.evidence, brushes: result.model.evidence.brushes.map(({ behavior, ...brush }) => brush) }, { gender: '男', region: '样本市', brushes: [
    { brush: 1, complete: true, date: '2027-02-20', cards: [{ slot: 1, title: '样本一', category: 'x', kind: '商品', rules: ['01', '15', '16'] }] },
    { brush: 2, complete: true, date: '2027-02-20', cards: [{ slot: 1, title: '样本二', category: 'y', kind: '商品', rules: ['01', '15', '16'] }] }
  ] });

  const settings = modelSettings({ endpoint: 'https://example.invalid/v1', model: 'fixture', apiKey: 'fake-key' });
  const response = suggestions => async (endpoint, request) => {
    assert.equal(endpoint, 'https://example.invalid/v1/chat/completions');
    assert.equal(request.headers.Authorization, ['Bearer', 'fake-key'].join(' '));
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ suggestions }) } }] }) };
  };
  const suggestion = { rule: '01', brush: 2, slot: 1, reason: '样本复核依据' };
  assert.deepEqual(await modelSuggestions(settings, result.model.evidence, undefined, response([suggestion])), [suggestion]);
  await assert.rejects(modelSuggestions(settings, result.model.evidence, undefined,
    response([{ ...suggestion, brush: 3 }])), /坑位/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(modelSuggestions(settings, result.model.evidence, controller.signal,
    () => assert.fail('取消后不得发送请求')), { name: 'AbortError' });

  snapshot.regions[0].complete = false;
  assert.equal(evaluateSession(snapshot, config, input, { model: true }).model.evidence.brushes[0].complete, false);
});

test('visual and exposure branches can independently hit with the other branch unavailable', () => {
  const rows = [makeCard(1), makeCard(2), makeCard(3)];
  assert.equal(check(rows, [rateRule]).checks[0].status, '命中 Badcase');
  for (const row of rows) row.fields.views = null;
  assert.equal(check(rows, [rateRule]).checks[0].status, '存疑');
  assert.equal(check(rows, [rateRule], { pairs: [[1, 3]], reviewed: false }).checks[0].status, '命中 Badcase');
  rows[2].group = 'R2';
  assert.equal(check(rows, [rateRule], { pairs: [[1, 3]], reviewed: false }).checks[0].status, '存疑');
});

test('merged requests count slots but deduplicate product variants for the mean exposure ratio', () => {
  const rows = [
    makeCard(1, { id: 'same' }), makeCard(3, { id: 'same' }),
    makeCard(2, { id: 'same' }), makeCard(4, { fields: { views: '0' } })
  ];
  const result = check(rows, [rateRule, slotsRule], { pairs: [], reviewed: true });
  assert.deepEqual(result.checks.map(item => item.status), ['未命中', '命中 Badcase']);
  assert.match(result.checks[1].result.actual, /第 1 刷有 3.*达到 3 坑/);
  assert.deepEqual(result.checks[1].evidenceSections[0].rows.map(row => row.position), [1, 2, 3]);
  rows[0].fields.type = 'group';
  assert.equal(check(rows, [slotsRule]).checks[0].status, '未命中');
});

test('only the first two requests in time order contribute exposure, repeated slots, or visual pairs', () => {
  const first = [1, 2, 3].map(slot => makeCard(slot, { position: slot + 6,
    fields: { views: slot === 1 ? '4' : '0' } }));
  const second = [1, 2, 3].map(slot => makeCard(slot, { position: slot + 3, group: 'R2',
    time: '2027-02-20T09:30', fields: { views: slot === 1 ? '4' : '0' } }));
  const third = [1, 2, 3].map(slot => makeCard(slot, { group: 'R3', time: '2027-02-20T10:00' }));
  const marks = { pairs: [[1, 2]], reviewed: true };
  const result = check([...third, ...second, ...first], [rateRule, slotsRule], marks);
  assert.deepEqual(result.checks.map(item => item.status), ['未命中', '未命中']);
  assert.deepEqual(result.visualCards.map(card => [card.request, card.position]),
    [[1, 7], [1, 8], [1, 9], [2, 4], [2, 5], [2, 6]]);
  assert.equal(result.areas[0].assessedRequests, 2);
  assert.equal(result.areas[0].read, 6);
  assert.match(result.checks[0].result.actual, /33\.3%/);
});

test('malformed later requests do not make the first two requests incomplete', () => {
  const first = makeCard(1, { fields: { views: '0' } });
  const second = makeCard(1, { position: 2, group: 'R2', time: '2027-02-20T09:30', fields: { views: '0' } });
  const later = [
    makeCard(1, { position: 3, group: 'R3', time: second.time, fields: { slot: null } }),
    makeCard(1, { position: 4, group: 'R3', time: null }),
    makeCard(1, { position: 5, group: 'R4', time: '2027-02-20T10:30' }),
    makeCard(1, { position: 6, group: 'R4', time: '2027-02-20T10:30' })
  ];
  const rules = [rateRule, slotsRule, { ...interestRule, requestCount: 3, screen: undefined }];
  const config = { offset, session: { cards, events, rules } };
  const snapshot = makeSnapshot([first, second, ...later], [makeEvent('2027-02-19T10:00', 'X')]);
  Object.assign(snapshot.regions[0], { complete: false, scopeComplete: true });
  const marks = { pairs: [], reviewed: true, profile: 'existing' };
  const result = evaluateSession(snapshot, config, input, marks);
  assert.deepEqual(result.checks.map(item => item.status), ['未命中', '未命中', '未命中']);
  assert.equal(result.checks[2].result.actual, '2/2 坑');

  second.fields.slot = null;
  const partial = evaluateSession(snapshot, config, input, marks);
  assert.deepEqual(partial.checks.map(item => item.status), ['存疑', '存疑', '存疑']);
  assert.deepEqual(partial.visualCards.map(card => card.position), [1]);
});

test('interest weights use each event and stop at the first request', () => {
  const past = [
    makeEvent('2027-02-17T10:00', 'Z', 'find'),
    makeEvent('2027-02-17T10:00', 'Z', 'find'),
    makeEvent('2027-02-18T10:00', 'X', 'find'),
    makeEvent('2027-02-20T10:00', 'X', 'find')
  ];
  const rows = [makeCard(1), makeCard(1, { position: 2, group: 'R2', time: '2027-02-20T09:30' })];
  const result = check(rows, [{ ...interestRule, screen: undefined }], { pairs: [], profile: 'existing' }, past);
  assert.equal(result.checks[0].status, '命中 Badcase');
});

test('screen comparison uses qualifying time and slot order independently of visual review', () => {
  const past = [
    makeEvent('2027-02-14T10:00', 'X'),
    makeEvent('2027-02-14T11:00', 'X'),
    makeEvent('2027-02-17T10:00', 'Z', 'find'),
    makeEvent('2027-02-17T11:00', 'Z', 'find')
  ];
  const rows = [
    makeCard(1, { fields: { segment: 'Z', subsegment: 'z' } }),
    makeCard(2, { fields: { segment: 'Z', subsegment: 'z' } }),
    makeCard(3),
    makeCard(1, { position: 4, group: 'R2', time: '2027-02-20T09:30' })
  ];
  const automatic = { profile: 'new', pairs: [], reviewed: false };
  const result = check(rows, [interestRule, rateRule], automatic, past);
  assert.deepEqual(result.checks.map(item => item.status), ['命中 Badcase', '命中 Badcase']);
  assert.match(result.checks[0].result.actual, /2 坑在首个「X」之前/);

  for (const row of rows) row.fields.views = null;
  const missingImages = check(rows, [interestRule, rateRule], automatic, past);
  assert.deepEqual(missingImages.checks.map(item => item.status), ['命中 Badcase', '存疑']);
  const reviewed = check(rows, [interestRule, rateRule], { ...automatic, pairs: [[1, 2]], reviewed: true }, past);
  assert.deepEqual(reviewed.checks.map(item => item.status), ['命中 Badcase', '命中 Badcase']);
  assert.deepEqual(reviewed.checks[0], missingImages.checks[0]);

  rows.at(-1).fields.slot = null;
  const firstScreenOnly = check(rows, [interestRule], automatic, past);
  assert.equal(firstScreenOnly.checks[0].status, '命中 Badcase');
  assert.match(firstScreenOnly.checks[0].result.actual, /2 坑在首个「X」之前/);

  rows.at(-1).fields.slot = '1';
  Object.assign(rows[1].fields, { segment: 'X', subsegment: 'x' });
  Object.assign(rows[2].fields, { segment: 'Z', subsegment: 'z' });
  const earlierCoverage = check(rows, [interestRule], automatic, past);
  assert.equal(earlierCoverage.checks[0].status, '未命中');
});

test('screen configuration accepts saved mappings with or without the old image parameter', () => {
  const cardFields = { slot: {}, views: {}, variant: {}, type: {}, segment: {}, subsegment: {} };
  const eventFields = { segment: {}, subsegment: {}, action: {} };
  const regions = [
    { id: 'cards', rowTime: {}, group: {}, revision: {}, fields: cardFields },
    { id: 'events', rowTime: {}, revision: {}, coverageFromFilter: true, fields: eventFields }
  ];
  const current = validateSession({ cards, events, rules: [interestRule] }, regions);
  const legacyRule = { ...interestRule, screen: { ...interestRule.screen, similarityWindow: 3 } };
  const legacy = validateSession({ cards, events, rules: [legacyRule] }, regions);
  assert.deepEqual(current.rules[0].screen, interestRule.screen);
  assert.deepEqual(legacy, current);
});

test('interest reports truncated and incomplete history as separate causes', () => {
  const snapshot = makeSnapshot([makeCard(1)]);
  Object.assign(snapshot.regions[1], { complete: false, coverageStart: '2027-02-15T00:00' });
  const result = evaluateSession(snapshot, { offset, session: { cards, events, rules: [interestRule] } },
    input, { profile: 'existing', pairs: [] });
  const [finding] = result.checks;
  assert.equal(finding.status, '存疑');
  assert.equal(finding.reason.match(/未确认加载完整/g)?.length, 1);
  assert.match(finding.reason, /首刷前 6 天/);
  assert.match(finding.reason, /首刷前 10 天/);
});

test('QAX compares interest formation in available history and ignores note recall for goods checks', () => {
  const qax = validateConfig(qaxConfig());
  const { extract } = qax.regions.find(region => region.id === 'cards').fields.interestCategory;
  const text = '【基础信息】 类目:家居(照明) 台灯), 品牌:样本品牌';
  assert.equal(text.match(new RegExp(extract, 'u'))[1], '照明');

  const rows = [
    makeCard(1, { fields: { segment: 'A', interestCategory: 'Z' } }),
    makeCard(2, { fields: { segment: 'A', interestCategory: 'Z' } }),
    makeCard(3),
    makeCard(1, { position: 4, group: 'R2', time: '2027-02-20T09:30',
      fields: { type: 'note', source: 'global_note_hot', segment: null, subsegment: null } })
  ];
  const actions = [
    makeEvent('2027-02-14T10:00', 'X'),
    makeEvent('2027-02-14T11:00', 'X'),
    makeEvent('2027-02-17T10:00', 'Z', 'find'),
    makeEvent('2027-02-17T11:00', 'Z', 'find')
  ];
  const snapshot = makeSnapshot(rows, actions);
  snapshot.regions[1].coverageStart = '2027-02-13T00:00';
  const config = { offset, session: { cards: { ...cards, noteValue: 'note', recallSource: 'source',
    interestCategory: 'interestCategory' }, events, rules: [interestRule] } };
  const result = evaluateSession(snapshot, config, input, { profile: 'new', pairs: [] });
  assert.deepEqual(result.checks.map(({ rule, status }) => [rule.id, status]), [['T3', '命中 Badcase']]);
  assert.match(result.checks[0].result.actual, /2 坑在首个「X」之前/);
  assert.match(result.checks[0].result.actual, /按 2027-02-13T00:00 起已加载的足迹判断/);
});

test('QAX legacy interest settings are upgraded to require two recommendation rounds', () => {
  const saved = structuredClone(qaxConfig());
  const interest = saved.session.rules.find(rule => rule.type === 'interest');
  interest.requestCount = 1;
  assert.equal(qaxConfig(saved).session.rules.find(rule => rule.type === 'interest').requestCount, 2);
});

test('category diversity keeps parenthetical groups and ignores notes', () => {
  const qax = validateConfig(qaxConfig());
  const fields = qax.regions.find(region => region.id === 'cards').fields;
  const rows = ['家居(照明) 台灯)', '家居（墙面） 无痕挂钩', '家居(墙面) 置物架)', ''].map((path, index) => {
    const parsed = Object.fromEntries(['l1', 'l2', 'interestCategory'].map(key => [key,
      `【基础信息】 类目:${path}, 品牌:样本`.match(new RegExp(fields[key].extract, 'u'))?.[1]]));
    const time = index === 3 ? '2027-02-20T09:30' : requestTime;
    return makeCard(index === 3 ? 1 : index + 1, { time, position: index + 1,
      group: index === 3 ? 'R2' : 'R1', fields: { ...parsed, type: index === 3 ? 'note' : 'item' } });
  });
  const rule = qax.session.rules.find(rule => rule.id === '14');
  const config = { offset, session: { cards: { ...cards, l1: 'l1', l2: 'l2',
    noteValue: 'note', interestCategory: 'interestCategory' }, rules: [rule] } };
  const evaluate = () => evaluateSession(makeSnapshot(rows), config, input).checks[0];
  assert.equal(evaluate().status, '未命中');
  assert.match(evaluate().result.actual, /2 个一级类目、3 个二级类目/);
  rows[1].fields.interestCategory = rows[2].fields.interestCategory = '照明';
  const hit = evaluate();
  assert.equal(hit.status, '命中 Badcase');
  assert.deepEqual(hit.evidenceSections[0].rows[0].fields.find(([name]) => name === '一级类目'),
    ['一级类目', '家居(照明)']);
});

test('empty or unconfirmed query results cannot produce a cleared case', () => {
  const empty = makeSnapshot([]);
  Object.assign(empty.regions[0], { status: '已确认空结果' });
  const result = evaluateSession(empty, { offset, session: { cards, events, rules: [rateRule] } }, input);
  assert.equal(result.status, '存疑');
  assert.equal(result.problems.length, 0);
});


test('one fully loaded QAX brush is checked but unavailable rules prevent an overall pass', () => {
  const snapshot = makeSnapshot([makeCard(1, { fields: { views: '0' } })]);
  Object.assign(snapshot.regions[0], { complete: false, scopeComplete: true });
  const qax = qaxConfig();
  const config = { ...qax, offset, session: { cards, events,
    rules: [slotsRule, qax.session.rules.find(rule => rule.id === '01')] } };
  const result = evaluateSession(snapshot, config, input);
  assert.equal(result.areas[0].complete, true);
  assert.equal(result.checks[0].status, '未命中');
  assert.equal(result.checks[1].status, '存疑');
  assert.equal(result.status, '存疑');
  assert.match(result.reason, /1 项检查未完成/);
  assert.equal(result.problems.some(problem => problem.category === '无问题'), false);
  snapshot.regions[0].status = '未读取';
  assert.equal(evaluateSession(snapshot, config, input).status, '存疑');
});

test('a missing exposure field only leaves its dependent rule uncertain while unrelated rules finish', () => {
  const qax = qaxConfig();
  const exposure = qax.session.rules.find(rule => rule.type === 'similarityOrRate');
  const diversity = qax.session.rules.find(rule => rule.id === '14');
  const snapshot = makeSnapshot(Array.from({ length: 4 }, (_, index) => makeCard(index + 1, {
    fields: { views: index === 0 ? '' : '0', variant: index === 0 ? '' : `V${index}`, segment: `一级${index}`, subsegment: `类目${index}` }
  })));
  const result = evaluateSession(snapshot, { offset, session: { cards, events, rules: [exposure, diversity] } }, input);
  assert.equal(result.checks[0].status, '存疑');
  assert.match(result.checks[0].result.branches[1].reason, /商品 ID 或配色 ID|曝光 PV/);
  assert.equal(result.checks[1].status, '未命中');
  assert.equal(result.status, '存疑');
});

test('model receives image bytes without identifiers and its visual result resolves the actual rule', async () => {
  const qax = qaxConfig();
  const config = { ...qax, offset, session: { cards: { ...cards, label: 'title' }, events,
    rules: [{ ...rateRule, id: '10', window: 4 }] } };
  const rows = [1, 2, 3, 4].map(slot => makeCard(slot, {
    image: { dataUrl: 'data:image/png;base64,AAAA' },
    fields: { title: '虚构商品' + slot, views: '0' }
  }));
  const snapshot = makeSnapshot(rows);
  const initial = evaluateSession(snapshot, config, input, { model: true, pairs: [] });
  assert.equal(initial.checks[0].status, '存疑');
  const evidence = initial.model.evidence;
  evidence.id = 'PRIVATE-DEVICE';
  evidence.brushes[0].cards[0].id = 'PRIVATE-GOODS';
  const settings = { endpoint: 'http://localhost/v1/chat/completions', model: 'fixture' };
  const reply = assessments => async (_, request) => {
    const body = JSON.parse(request.body);
    assert.equal(body.messages[1].content.filter(part => part.type === 'image_url').length, 4);
    assert.ok(!request.body.includes('PRIVATE-'));
    assert.ok(!request.body.includes('card-'));
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ assessments }) } }] }) };
  };
  const assess = review => modelAssessments(settings, evidence, undefined, reply([review]));
  const passed = { rule: '10', brush: 1, slot: null, decision: 'pass', certainty: 'clear', missing: [], slots: [],
    evidence: [1, 2, 3, 4].flatMap(slot => [{ slot, field: 'image' }, { slot, field: 'title' }]),
    reason: '四张虚构商品图片形状不同。' };
  let modelChecks = await assess(passed);
  const result = evaluateSession(snapshot, config, input, { modelChecks, pairs: [] });
  assert.equal(result.checks[0].status, '未命中');
  assert.equal(result.checks[0].result.branches[0].name, '图文相似度（模型）');
  modelChecks = await assess({ ...passed, decision: 'fail', slots: [1, 3], reason: '虚构两款外形和标题相近。' });
  const hit = evaluateSession(snapshot, config, input, { modelChecks, pairs: [] });
  assert.equal(hit.status, '命中 Badcase');
  assert.deepEqual(hit.checks[0].evidenceSections[0].rows.map(row => row.position), [1, 3]);
  await assert.rejects(assess({ ...passed, decision: 'fail', slots: [1, 9] }), /坑位/);
  await assert.rejects(modelAssessments(settings, evidence, undefined, reply([])), /未逐条/);
  evidence.brushes[0].cards[0].image = undefined;
  const simpleReply = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ assessments: [{ ...passed, evidence: passed.evidence.filter(ref => !(ref.slot === 1 && ref.field === 'image')) }] }) } }] }) });
  assert.equal((await modelAssessments(settings, evidence, undefined, simpleReply))[0].matches, null);
});


test('QAX ten unfinished checks block passing; a confirmed hit takes priority; completed negatives pass', () => {
  const qax = qaxConfig();
  const config = { ...qax, offset, session: { cards, events,
    rules: [slotsRule, ...qax.session.rules.filter(rule => ['01','02','04','05','06','09','15','16','17','18'].includes(rule.id))] } };
  const snapshot = makeSnapshot([makeCard(1, { fields: { views: '0' } })]);
  const result = evaluateSession(snapshot, config, input);
  assert.equal(result.checks.filter(check => check.status === '存疑').length, 10);
  assert.equal(result.status, '存疑');
  assert.match(result.reason, /10 项检查未完成/);
  assert.deepEqual(result.problems, []);
  snapshot.regions[0].rows = [makeCard(1), makeCard(2), makeCard(3)];
  assert.equal(evaluateSession(snapshot, config, input).status, '命中 Badcase');
  config.session.rules = [slotsRule];
  snapshot.regions[0].rows = [makeCard(1, { fields: { views: '0' } })];
  const passed = evaluateSession(snapshot, config, input);
  assert.equal(passed.status, '未命中');
  assert.equal(passed.reason, undefined);
  assert.match(passed.problems[0].descriptions[0], /参与判定/);

  config.session.rules = [slotsRule, { id: '24', type: 'qaxRule', name: '未接入的虚构规则' }];
  const unexecuted = evaluateSession(snapshot, config, input);
  assert.equal(unexecuted.checks.find(check => check.rule.id === '24').status, '未执行');
  assert.equal(unexecuted.status, '未命中');

  config.session.rules = [{ id: '26', type: 'qaxRule', name: '前三刷规则' }];
  const outOfScope = evaluateSession(snapshot, config, input);
  assert.equal(outOfScope.checks[0].status, '存疑');
  assert.match(outOfScope.checks[0].reason, /前三刷/);
  assert.equal(outOfScope.status, '存疑');
});
