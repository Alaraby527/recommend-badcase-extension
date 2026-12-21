import assert from 'node:assert/strict';
import test from 'node:test';
import { modelAssessments, modelSettings, priceDecision } from '../apps/extension/model.mjs';
import { evaluateSession } from '../apps/extension/session.mjs';
import { qaxConfig } from '../apps/extension/qax.mjs';
import { validateInput } from '../apps/extension/review.mjs';

const settings = { endpoint: 'http://localhost/v1/chat/completions', model: 'fixture', confidenceThreshold: 90 };
const input = validateInput({ id: 'PRIVATE-DEVICE', start: '2027-02-01', end: '2027-02-20' }, '+00:00', true).filters;
function fixture(ids, count = 4) {
  const qax = qaxConfig();
  const config = { ...qax, offset: '+00:00', session: {
    cards: { region: 'cards', slot: 'slot', label: 'title', price: 'price', kind: 'kind', collectionValue: 'set',
      l1: 'l1', l2: 'l2', pv: 'pv', pvAtRequest: true, color: 'color' },
    events: { region: 'events', action: 'action', l1: 'l1', l2: 'l2', weights: { buy: 1, clk: 1 } },
    rules: qax.session.rules.filter(rule => ids.includes(rule.id))
  } };
  const snapshot = { ok: true, id: input.id, profile: { 用户性别: '男', 地域: '虚构市', 年龄段: '成年人', 账号: 'PRIVATE-ACCOUNT' },
    regions: [{ id: 'cards', label: '虚构推荐', status: '已读取', complete: true, timeFormat: 'local',
      rows: Array.from({ length: count }, (_, index) => ({ id: 'PRIVATE-GOODS-' + index, group: 'PRIVATE-REQUEST',
        position: index + 1, time: '2027-02-20T09:00', image: { dataUrl: 'data:image/png;base64,AAAA' },
        fields: { slot: String(index + 1), title: `虚构台灯${index + 1}`, kind: 'item', l1: '家居', l2: '台灯',
          price: index ? '60' : '50000', color: String(index), pv: '0' } })) },
    { id: 'events', label: '虚构历史', status: '已读取', complete: true, timeFormat: 'local',
      rows: [40, 50, 60].map((price, index) => ({ id: 'PRIVATE-ORDER', time: `2027-02-1${index}T08:00`,
        fields: { action: 'buy', l1: '家居', l2: '台灯', observedPrice: String(price) } })) } ] };
  const evaluate = marks => evaluateSession(snapshot, config, input, marks);
  return { snapshot, config, evaluate };
}
const assessment = (rule, slot, score = 20, confidence = 90, fields = ['title']) => ({
  rule, brush: 1, slot, decision: score === null || score === 50 ? 'review' : score >= 80 ? 'fail' : 'pass',
  certainty: confidence < 90 ? 'uncertain' : 'clear', slots: [], missing: [],
  ...(rule === '06' && { priceLevel: score === null ? null : score === 100 ? 3 : score === 80 ? 2 : score === 50 ? 1 : 0, confidence }),
  ...(['01', '18'].includes(rule) && { profileConsistency: 'consistent', clickExemption: 'absent' }),
  ...(rule === '02' && { relation: score >= 80 ? 'unrelated' : 'similar' }),
  evidence: fields.map(field => ({ slot, field })), reason: '虚构证据支持本条具体判断。'
});
async function assess(evidence, reviews, inspect = () => {}, options = settings) {
  return modelAssessments(options, evidence, undefined, async (_, request) => {
    const body = JSON.parse(request.body);
    inspect(body);
    const tasks = JSON.parse(body.messages[1].content[0].text).tasks;
    const assessments = reviews.filter(review => tasks.some(task => task.rule === review.rule &&
      task.brush === review.brush && task.slot === review.slot));
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ assessments }) } }] }) };
  });
}

test('only contextual price levels use the configured confidence threshold', () => {
  assert.equal(modelSettings(settings).confidenceThreshold, 90);
  assert.equal(modelSettings({ ...settings, confidenceThreshold: 95 }).confidenceThreshold, 95);
  for (const value of [0, 101, 90.5, '90', NaN]) assert.throws(() => modelSettings({ ...settings, confidenceThreshold: value }));
  assert.equal(priceDecision(2, 90), true);
  assert.equal(priceDecision(0, 90), false);
  assert.equal(priceDecision(3, 89), null);
  assert.equal(priceDecision(0, 89), null);
  assert.equal(priceDecision(1, 100), null);
  assert.equal(priceDecision(null, 100), null);
  assert.equal(priceDecision(2, 94, 95), null);
  for (const args of [[4, 95], [undefined, 95], [0, '95'], [0, 101]]) assert.throws(() => priceDecision(...args));
});

test('model progress separates local preparation, request serialization, and API round trip', async () => {
  const f = fixture(['19'], 1);
  const evidence = f.evaluate({ model: true }).model.evidence;
  const updates = [];
  const reviews = await modelAssessments(settings, evidence, undefined, async (_, request) => {
    assert.ok(Buffer.byteLength(request.body) > 0);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
      assessments: [assessment('19', 1, 20, 90, ['title'])]
    }) } }] }) };
  }, update => updates.push(update));
  assert.equal(reviews.length, 1);
  assert.ok(updates.some(update => update.telemetry?.stage === 'prepared'));
  assert.ok(updates.some(update => update.telemetry?.stage === 'serialized' && update.telemetry.requestBytes > 0));
  assert.ok(updates.some(update => update.telemetry?.stage === 'response-parsed' &&
    Number.isFinite(update.telemetry.responseMs) && Number.isFinite(update.telemetry.parseMs)));
  assert.ok(updates.every(update => !JSON.stringify(update).includes('PRIVATE-')));
});

test('text-only model review has no task timeout and mixed image tasks get their own timed request', async () => {
  const textFixture = fixture(['06'], 1);
  const textEvidence = textFixture.evaluate({ model: true }).model.evidence;
  const textResult = await modelAssessments(settings, textEvidence, undefined, async (_, request) => {
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(request.signal, undefined);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
      assessments: [assessment('06', 1, 20, 90, ['title', 'price', 'priceHistory'])]
    }) } }] }) };
  }, undefined, undefined, 10);
  assert.equal(textResult[0].matches, false);

  const mixed = fixture(['17', '06'], 1).evaluate({ model: true }).model.evidence;
  const calls = [];
  await modelAssessments(settings, mixed, undefined, async (_, request) => {
    const payload = JSON.parse(request.body).messages[1].content[0].text;
    const task = JSON.parse(payload).tasks[0];
    calls.push({ rule: task.rule, hasImage: JSON.parse(request.body).messages[1].content.some(part => part.type === 'image_url'), signal: request.signal });
    await new Promise(resolve => setTimeout(resolve, 25));
    if (task.rule === '17' && request.signal?.aborted) throw request.signal.reason;
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
      assessments: [assessment(task.rule, task.slot ?? 1, 20, 90, task.rule === '17' ? ['image'] : ['title', 'price', 'priceHistory'])]
    }) } }] }) };
  }, undefined, undefined, 10);
  assert.equal(calls.length, 2);
  assert.ok(calls.some(call => call.rule === '17' && call.hasImage && call.signal?.aborted));
  assert.ok(calls.some(call => call.rule === '06' && !call.hasImage && call.signal && !call.signal.aborted));
});

test('model errors do not change an already determined local rule result', () => {
  const f = fixture(['12'], 4);
  const before = f.evaluate();
  const after = f.evaluate({ modelError: '虚构模型超时。', modelChecks: [
    { rule: '12', brush: 1, slot: null, matches: null, slots: [], evidence: [], reason: '未返回' }
  ] });
  const localBefore = before.checks.find(check => check.rule.id === '12');
  const localAfter = after.checks.find(check => check.rule.id === '12');
  assert.equal(localAfter.status, localBefore.status);
  assert.equal(localAfter.result.matches, localBefore.result.matches);
});

test('model groups return incrementally and a timed out group does not block the rest', async () => {
  const f = fixture(['19'], 13);
  const evidence = f.evaluate({ model: true }).model.evidence;
  const updates = [];
  let calls = 0;
  const results = await modelAssessments(settings, evidence, undefined, async (_, request) => {
    const call = calls++;
    const payload = JSON.parse(request.body).messages[1].content[0].text;
    const tasks = JSON.parse(payload).tasks;
    if (call === 0) return new Promise((_, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
    });
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
      assessments: tasks.map(task => assessment(task.rule, task.slot, 20, 90, ['title', 'image']))
    }) } }] }) };
  }, undefined, group => updates.push(group), 10);
  assert.equal(results.length, 13);
  assert.ok(updates.length >= 2, 'each completed group should be emitted immediately');
  assert.ok(results.some(item => item.matches === null && /已跳过/.test(item.gateReason)));
  assert.ok(results.some(item => item.matches === false));
});

test('price history is computed before each request, separates purchases from clicks and strips identifiers', async () => {
  const f = fixture(['06'], 1);
  f.snapshot.regions[1].rows.push(
    { time: '2027-02-19T10:00', fields: { action: 'clk', observedPrice: '80000', l2: '电视' } },
    { time: '2027-02-20T10:00', fields: { action: 'buy', observedPrice: '90000', l2: '台灯' } },
    { time: '2027-01-20T10:00', fields: { action: 'buy', observedPrice: '95000', l2: '台灯' } }
  );
  const evidence = f.evaluate({ model: true }).model.evidence;
  const history = evidence.brushes[0].priceHistory;
  assert.deepEqual([history.purchases.count, history.purchases.max, history.purchases.median], [3, 60, 50]);
  assert.equal(history.interactions.max, 80000);
  assert.equal(evidence.brushes[0].cards[0].comparison.difference, 49940);
  evidence.id = 'PRIVATE-ID'; evidence.brushes[0].priceHistory.raw = 'PRIVATE-HISTORY';
  const reviews = await assess(evidence, [assessment('06', 1, 100, 95, ['price', 'priceHistory', 'category'])], body => {
    assert.ok(!JSON.stringify(body).includes('PRIVATE-'));
    const safe = JSON.parse(body.messages[1].content[0].text);
    assert.equal(safe.brushes[0].priceHistory.purchases.max, 60);
    assert.equal(safe.gender, undefined);
    assert.equal(safe.age, undefined);
    assert.equal(safe.region, undefined);
    assert.equal(body.messages[1].content.filter(part => part.type === 'image_url').length, 0);
  });
  assert.equal(f.evaluate({ modelChecks: reviews }).status, '命中 Badcase');
});

test('missing purchase data, unknown timestamps and incomplete history cannot become a high-confidence price pass', async () => {
  for (const mode of ['onlyClicks', 'incomplete', 'badTime', 'missingPrice', 'unknownOrder']) {
    const f = fixture(['06'], 1);
    if (mode === 'onlyClicks') f.snapshot.regions[1].rows.forEach(row => { row.fields.action = 'clk'; });
    if (mode === 'incomplete') f.snapshot.regions[1].complete = false;
    if (mode === 'unknownOrder') f.snapshot.regions[1].rows[0].fields.orderValid = null;
    if (mode === 'badTime') f.snapshot.regions[1].rows[0].time = '?';
    if (mode === 'missingPrice') f.snapshot.regions[1].rows[0].fields.observedPrice = '';
    const evidence = f.evaluate({ model: true }).model.evidence;
    const refs = mode === 'onlyClicks' ? ['price'] : ['price', 'priceHistory'];
    const reviews = await assess(evidence, [assessment('06', 1, 0, 100, refs)]);
    assert.equal(reviews[0].matches, null, mode);
    assert.equal(f.evaluate({ modelChecks: reviews }).status, '存疑', mode);
  }
});

test('seasonal score is evaluated per item and the 50 percent ratio is computed locally with unknown bounds', async () => {
  const f = fixture(['16']);
  const evidence = f.evaluate({ model: true }).model.evidence;
  let reviews = await assess(evidence, [80, 80, 50, 20].map((score, i) => assessment('16', i + 1, score, 90, ['title', 'date'])));
  assert.equal(f.evaluate({ modelChecks: reviews }).status, '命中 Badcase');
  reviews = await assess(evidence, [80, 20, 20, 20].map((score, i) => assessment('16', i + 1, score, 90, ['title', 'date'])));
  assert.equal(f.evaluate({ modelChecks: reviews }).status, '未命中');
  reviews[1] = { ...reviews[1], matches: null, score: 50 };
  assert.equal(f.evaluate({ modelChecks: reviews }).status, '存疑');
  f.snapshot.regions[0].complete = false;
  assert.equal(f.evaluate({ modelChecks: reviews }).status, '存疑');
});

test('scene observation completes without independently failing the device', async () => {
  const f = fixture(['15'], 1);
  const reviews = await assess(f.evaluate({ model: true }).model.evidence,
    [assessment('15', 1, 80, 90, ['title', 'date'])]);
  const result = f.evaluate({ modelChecks: reviews });
  assert.equal(result.checks[0].status, '已记录');
  assert.equal(result.status, '未命中');
  assert.equal(result.problems[0].category, '无问题');
});

test('image and title judgments resolve formerly unexecuted rules; missing images cannot clear them', async () => {
  const f = fixture(['17', '19'], 1);
  let evidence = f.evaluate({ model: true }).model.evidence;
  let reviews = await assess(evidence, [assessment('17', 1, 20, 90, ['image']), assessment('19', 1, 20, 90, ['title', 'image'])]);
  assert.deepEqual(f.evaluate({ modelChecks: reviews }).checks.filter(check => check.rule.id !== '17C').map(check => check.status), ['未命中', '未命中']);
  reviews[0].matches = true; reviews[0].score = 80;
  assert.equal(f.evaluate({ modelChecks: reviews }).status, '命中 Badcase');
  f.snapshot.regions[0].rows[0].image = undefined;
  evidence = f.evaluate({ model: true }).model.evidence;
  reviews = await assess(evidence, [assessment('17', 1), assessment('19', 1)]);
  assert.ok(reviews.every(review => review.matches === null));
  assert.deepEqual(f.evaluate({ modelChecks: reviews }).checks.filter(check => check.rule.id !== '17C').map(check => check.status), ['存疑', '存疑']);
});

test('missing age and gender exemptions remain explicit while manual confirmation can resolve a scored item', async () => {
  const f = fixture(['01', '05'], 1);
  f.snapshot.profile.年龄段 = '未知';
  const evidence = f.evaluate({ model: true }).model.evidence;
  const reviews = await assess(evidence, [assessment('01', 1, 80, 95, ['title', 'gender']), assessment('05', 1, 20, 95, ['image'])]);
  assert.ok(reviews.every(review => review.matches === null));
  assert.match(reviews[0].gateReason, /14天|behavior/);
  assert.match(reviews[1].gateReason, /behavior|title/);
  const confirmed = reviews.map(review => ({ ...review, manual: true, matches: false }));
  assert.equal(f.evaluate({ modelChecks: confirmed }).status, '未命中');
});

test('omissions, duplicates, nonexistent evidence, malformed scores and extra scopes cannot yield passes', async () => {
  const f = fixture(['17'], 2);
  const evidence = f.evaluate({ model: true }).model.evidence;
  const reviews = [1, 2].map(slot => assessment('17', slot, 20, 90, ['image']));
  await assert.rejects(assess(evidence, []), /未逐条/);
  await assert.rejects(assess(evidence, [reviews[0], reviews[0]]), /无法核对/);
  await assert.rejects(assess(evidence, [{ ...reviews[0], decision: 'invalid' }, reviews[1]]), /无法核对/);
  await assert.rejects(assess(evidence, [{ ...reviews[0], evidence: [{ slot: 1, field: 'rawHistory' }] }, reviews[1]]), /未提供/);
  await assert.rejects(assess(evidence, [{ ...reviews[0], brush: 2 }, reviews[1]]), /未逐条|无法核对/);
  const scored = await assess(evidence, reviews.map(review => ({ ...review, certainty: 'uncertain' })));
  assert.ok(scored.every(review => review.matches === null));
  assert.equal(f.evaluate({ modelChecks: scored }).status, '存疑');
  assert.match(f.evaluate({ modelError: '模型请求超时。' }).checks[0].reason, /模型请求超时/);
});

test('explicit profile consumption bounds support price assessment without fabricating purchase history', async () => {
  const f = fixture(['06'], 1);
  f.snapshot.profile.消费上限 = '50';
  f.snapshot.profile.消费下限 = '30';
  f.snapshot.regions[1].rows = [];
  const evidence = f.evaluate({ model: true }).model.evidence;
  assert.equal(evidence.brushes[0].priceHistory.profilePrice.max, 50);
  assert.equal(evidence.brushes[0].priceHistory.purchases.count, 0);
  assert.equal(evidence.brushes[0].cards[0].comparison.ratio, 1000);
  const reviews = await assess(evidence, [assessment('06', 1, 100, 95, ['price', 'priceHistory'])], body => {
    const payload = JSON.parse(body.messages[1].content[0].text);
    assert.equal(payload.brushes[0].priceHistory.profilePrice.window, '页面未注明统计窗口');
  });
  assert.equal(f.evaluate({ modelChecks: reviews }).status, '命中 Badcase');
});

test('large reviews use bounded batches and retain valid independent assessments after one batch fails', async () => {
  const f = fixture(['17', '19'], 8);
  const evidence = f.evaluate({ model: true }).model.evidence;
  let calls = 0;
  const progress = [];
  const reviews = await modelAssessments(settings, evidence, undefined, async (_, request) => {
    const payload = JSON.parse(JSON.parse(request.body).messages[1].content[0].text);
    assert.ok(payload.tasks.length <= 6);
    calls++;
    if (calls === 1) return { ok: false, status: 429 };
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
      assessments: payload.tasks.map(task => assessment(task.rule, task.slot, 20, 90, ['image', 'title']))
    }) } }] }) };
  }, update => progress.push(update));
  assert.equal(calls, 3);
  assert.equal(reviews.length, 16);
  assert.equal(reviews.filter(review => review.matches === false).length, 10);
  assert.equal(reviews.filter(review => review.matches === null).length, 6);
  assert.ok(progress.some(update => /规则 17/.test(update.rules ?? '')));
  assert.equal(progress.at(-1).completed, 3);
  assert.match(reviews[0].gateReason, /请求受限/);
  assert.equal(f.evaluate({ modelChecks: reviews }).status, '存疑');
});

test('ordinary cases have no universal score and profile conflict gates both gender rules', async () => {
  const f = fixture(['01', '18'], 1);
  f.snapshot.profile.鞋码 = '42';
  f.snapshot.regions[1].coverageStart = '2027-02-01T00:00';
  f.snapshot.regions[1].rows[0].fields.observedTitle = '虚构男款运动鞋';
  const evidence = f.evaluate({ model: true }).model.evidence;
  const replies = ['01', '18'].map(rule => ({ ...assessment(rule, 1, 0, 95, ['title', 'image', 'gender', 'behavior']), profileConsistency: 'conflict' }));
  let results = await assess(evidence, replies);
  assert.ok(results.every(item => item.matches === null && item.score === undefined && item.confidence === undefined));
  assert.match(results[0].gateReason, /画像与行为/);
  results = await assess(evidence, replies.map(item => ({ ...item, profileConsistency: 'consistent' })));
  assert.ok(results.every(item => item.matches === false));
  results = await assess(evidence, replies.map(item => ({ ...item, profileConsistency: 'consistent', decision: 'fail', clickExemption: 'absent' })));
  assert.ok(results.every(item => item.matches === true));
});

test('behavior-based age needs no age label and relation model accepts similar or complementary needs', async () => {
  const f = fixture(['02', '05'], 1);
  delete f.snapshot.profile.年龄段;
  f.snapshot.regions[1].rows[0].fields.observedTitle = '虚构成人羽绒服';
  const evidence = f.evaluate({ model: true }).model.evidence;
  const results = await assess(evidence, [assessment('02', 1, 0, 90, ['title', 'behavior']), assessment('05', 1, 80, 90, ['title', 'behavior'])]);
  assert.equal(results[0].matches, false, JSON.stringify(results[0]));
  assert.equal(results[1].matches, true);
  assert.equal(f.evaluate({ modelChecks: results }).status, '命中 Badcase');
  const relations = fixture(['02'], 4);
  const responses = [1, 2, 3, 4].map(slot => assessment('02', slot, 80, 90, ['title', 'behavior']));
  const all = await assess(relations.evaluate({ model: true }).model.evidence, responses);
  assert.equal(relations.evaluate({ modelChecks: all }).status, '命中 Badcase');
  all[3].matches = false;
  assert.equal(relations.evaluate({ modelChecks: all }).status, '未命中');
});

test('duplicate pairs require adjacency and collection similarity requires three actual collections', async () => {
  const f = fixture(['09'], 3);
  const evidence = f.evaluate({ model: true }).model.evidence;
  const review = { ...assessment('09', null, 80), slots: [1, 2], evidence: [1, 2].flatMap(slot => ['image', 'title'].map(field => ({ slot, field }))) };
  assert.equal((await assess(evidence, [review]))[0].matches, true);
  await assert.rejects(assess(evidence, [{ ...review, slots: [1, 3] }]), /坑位/);
  const lists = fixture(['12'], 3);
  lists.snapshot.regions[0].rows.forEach((row, i) => { row.fields.kind = 'set'; row.fields.l2 = i ? '足球用品' : '篮球用品'; });
  const listEvidence = lists.evaluate({ model: true }).model.evidence;
  const listReview = { ...assessment('12', null, 80), slots: [1, 2, 3], evidence: [1, 2, 3].map(slot => ({ slot, field: 'category' })) };
  const all = await assess(listEvidence, [listReview]);
  assert.equal(lists.evaluate({ modelChecks: all }).status, '命中 Badcase');
  await assert.rejects(assess(listEvidence, [{ ...listReview, slots: [1, 2] }]), /三个清单/);
});

test('blank brands and absent categories do not produce suspicion, while deferred rules do not block passing', () => {
  const f = fixture(['13', '14', '21', '23', '24'], 4);
  f.snapshot.regions[0].rows.forEach(row => { row.fields.l1 = ''; row.fields.l2 = ''; });
  const result = f.evaluate();
  assert.equal(result.status, '未命中');
  assert.deepEqual(result.checks.map(item => item.status), ['未命中', '未命中', '未执行', '未执行', '未执行']);
  const skipped = fixture(['21', '23', '24']);
  assert.equal(skipped.evaluate().status, '未执行');
});

test('purchased variants are read from footprint orders and cancelled orders are excluded', () => {
  const f = fixture(['08'], 3);
  const time = f.snapshot.regions[0].rows[0].time;
  f.snapshot.regions[1].rows = f.snapshot.regions[0].rows.map((card, i) => ({ id: card.id,
    time: '2027-02-19T10:00', fields: { action: 'order', color: String(i), orderValid: true } }));
  assert.equal(f.evaluate().status, '命中 Badcase');
  f.snapshot.regions[1].rows[0].fields.orderValid = false;
  // The selected window is shorter than 30 days; exclusion cannot prove a complete negative.
  assert.equal(f.evaluate().status, '存疑');
  assert.ok(!f.evaluate().checks[0].result.actual.includes('3 个'));
  f.snapshot.regions[1].rows[0].fields.orderValid = null;
  assert.equal(f.evaluate().status, '存疑', 'unknown payment must not become a purchased variant');
});

test('cold-pool uses three brushes while other rules use two and newness stays anchored to first request', async () => {
  const f = fixture(['26', '13'], 4);
  f.snapshot.regions[1].rows = [{ time: '2027-02-20T09:30', fields: { action: 'clk', l2: '台灯' } }];
  for (const brush of [2, 3]) f.snapshot.regions[0].rows.push(...f.snapshot.regions[0].rows.slice(0, 4).map(row => ({ ...row,
    group: 'PRIVATE-REQUEST-' + brush, position: row.position + (brush - 1) * 4, time: `2027-02-20T${brush === 2 ? '10' : '11'}:00`,
    fields: { ...row.fields, brand: brush === 3 ? '同一品牌' : '' } })));
  const result = f.evaluate({ model: true, profile: 'new' });
  assert.equal(result.acquisition.brushes, 3);
  assert.equal(result.checks.find(item => item.rule.id === '13').status, '未命中');
  assert.equal(result.model.evidence.brushes.length, 3);
  const reviews = result.model.evidence.brushes.flatMap(brush => brush.cards.map(card => ({
    ...assessment('26', card.slot, 80, 90, ['title', 'category', 'behavior', 'image']), brush: brush.brush })));
  const checked = await modelAssessments(settings, result.model.evidence, undefined, async (_, request) => {
    const payload = JSON.parse(JSON.parse(request.body).messages[1].content[0].text);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
      assessments: payload.tasks.map(task => ({ ...assessment(task.rule, task.slot, 80, 90, ['title', 'category', 'behavior', 'image']), brush: task.brush }))
    }) } }] }) };
  });
  assert.ok(checked.every(item => item.matches === true));
  assert.equal(f.evaluate({ profile: 'new', modelChecks: checked }).status, '命中 Badcase');
  assert.equal(f.evaluate({ profile: 'existing', modelChecks: checked }).status, '未命中');
  f.config.session.rules.push({ id: '09', type: 'qaxRule', name: '虚构重复', assessment: '测试' });
  const mixed = f.evaluate({ model: true, profile: 'new' }).model.evidence;
  assert.ok(mixed.brushes[2].cards.every(card => card.rules.every(rule => rule === '26')));
  f.snapshot.regions[0].rows.find(row => row.position === 9).fields.slot = '2';
  const incomplete = f.evaluate({ model: true, profile: 'new' }).model.evidence;
  assert.ok(incomplete.brushes.filter(brush => brush.brush <= 2).every(brush => brush.complete));
});

test('cold-pool cannot pass a third-brush item whose image was not collected', async () => {
  const f = fixture(['26', '13'], 4);
  f.snapshot.regions[1].rows = [{ time: '2027-02-20T09:30', fields: { action: 'clk', l2: '台灯' } }];
  for (const brush of [2, 3]) f.snapshot.regions[0].rows.push(...f.snapshot.regions[0].rows.slice(0, 4).map(row => ({ ...row,
    group: 'PRIVATE-REQUEST-' + brush, position: row.position + (brush - 1) * 4, time: `2027-02-20T${brush === 2 ? '10' : '11'}:00`,
    fields: { ...row.fields, brand: brush === 3 ? '同一品牌' : '' } })));
  f.snapshot.regions[0].rows.find(row => row.position === 9).image = undefined;
  const evidence = f.evaluate({ model: true, profile: 'new' }).model.evidence;
  const reviews = evidence.brushes.flatMap(brush => brush.cards.map(card => ({
    ...assessment('26', card.slot, 20, 90, ['title', 'category', 'behavior', ...(card.imageAvailable ? ['image'] : [])]), brush: brush.brush })));
  let calls = 0;
  const checked = await modelAssessments(settings, evidence, undefined, async (_, request) => {
    calls++;
    const payload = JSON.parse(JSON.parse(request.body).messages[1].content[0].text);
    assert.ok(!payload.tasks.some(task => task.brush === 3 && task.slot === 1));
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
      assessments: payload.tasks.map(task => ({ ...assessment(task.rule, task.slot, 20, 90, ['title', 'category', 'behavior', 'image']), brush: task.brush }))
    }) } }] }) };
  });
  assert.ok(calls > 0, 'unrelated complete tasks continue to model assessment');
  assert.equal(checked.find(item => item.brush === 3 && item.slot === 1).matches, null);
  assert.match(checked.find(item => item.brush === 3 && item.slot === 1).gateReason, /缺少图片/);
});

test('unknown gender and unknown collection type cannot silently pass; zero price can be assessed', async () => {
  const gender = fixture(['01'], 1);
  gender.snapshot.profile.用户性别 = '未知';
  assert.equal((await assess(gender.evaluate({ model: true }).model.evidence,
    [assessment('01', 1, 0, 90, ['gender', 'behavior', 'title'])]))[0].matches, null);
  const lists = fixture(['12'], 3);
  lists.snapshot.regions[0].rows.forEach(row => { delete row.fields.kind; });
  assert.equal(lists.evaluate().status, '存疑');
  const prices = fixture(['20'], 1);
  prices.snapshot.regions[0].rows[0].fields.price = '0';
  assert.equal((await assess(prices.evaluate({ model: true }).model.evidence,
    [assessment('20', 1, 80, 90, ['price', 'title'])]))[0].matches, true);
});

test('scene tools execute locally and feed verified context back without user identifiers', async () => {
  const f = fixture(['15'], 1);
  const evidence = f.evaluate({ model: true }).model.evidence;
  let calls = 0;
  const results = await modelAssessments(settings, evidence, undefined, async (_, request) => {
    const payload = JSON.parse(request.body);
    assert.ok(!JSON.stringify(payload).includes('PRIVATE-'));
    calls++;
    if (calls === 1) return { ok: true, json: async () => ({ choices: [{ message: { role: 'assistant', content: null,
      tool_calls: [{ id: 'fictional-tool', type: 'function', function: { name: 'get_calendar', arguments: '{"brush":1}' } }] } }] }) };
    const returned = JSON.parse(payload.messages.at(-1).content);
    assert.equal(returned.available, true);
    assert.equal(returned.date, '2027-02-20');
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ assessments: [assessment('15', 1, 0, 90, ['title', 'date', 'context'])] }) } }] }) };
  });
  assert.equal(calls, 2);
  assert.equal(results[0].matches, false);
  assert.equal(results[0].toolEvidence[0].name, 'get_calendar');
});
