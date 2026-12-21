import { localMinute, readTime } from './time.mjs';
import { evaluateQaxRule } from './qax-rules.mjs';
import { modelRules, visualRules, brushRules, formatAssessment } from './model.mjs';
import { ruleCriteria } from './rule-criteria.mjs';

const day = 86400000;
const requestLimit = 2;
const ready = area => ['已读取', '已确认空结果'].includes(area?.status);
const percent = value => (value * 100).toFixed(1) + '%';
const integer = value => {
  const digits = String(value ?? '').replace(/[,，\s]/g, '');
  return /^\d+$/.test(digits) && Number.isSafeInteger(Number(digits)) ? Number(digits) : NaN;
};
const combine = (a, b) => a === true || b === true ? true : a === null || b === null ? null : false;
const missing = (reason, label) => ({ matches: null, expected: label, actual: '待确认', reason });

function requestData(area, mapping, input, offset, limit = requestLimit) {
  const start = localMinute(input.start, offset);
  const end = localMinute(input.exclusiveEnd ?? input.end, offset);
  const requests = new Map();
  const unidentifiedTimes = [];
  for (const row of area.rows ?? []) {
    const time = readTime(row.time, offset, area.timeFormat);
    if (Number.isFinite(time) && (time < start || time >= end)) continue;
    if (!row.group) {
      unidentifiedTimes.push(Number.isFinite(time) ? time : -Infinity);
      continue;
    }
    const request = requests.get(row.group) ?? { time: Infinity, rows: [] };
    if (Number.isFinite(time)) request.time = Math.min(request.time, time);
    request.rows.push({ row, time });
    requests.set(row.group, request);
  }
  const timed = [...requests.values()].filter(request => Number.isFinite(request.time));
  if (timed.length !== requests.size) unidentifiedTimes.push(-Infinity);
  const selected = timed.sort((a, b) => a.time - b.time).slice(0, limit);
  const groups = selected.map((request, index) => {
    const slots = new Map();
    let invalid = false;
    for (const { row, time } of request.rows) {
      const fields = row.fields;
      const slot = integer(mapping.slot ? fields[mapping.slot] : mapping.slotByGroup ? row.groupPosition : null);
      if (!Number.isFinite(time) || !Number.isFinite(slot)) continue;
      if (time !== request.time || slots.has(slot)) invalid = true;
      const pvTime = mapping.pvTime ? readTime(fields[mapping.pvTime], offset, area.timeFormat) : null;
      const kind = fields[mapping.kind];
      const interestCategory = fields[mapping.interestCategory];
      const vertical = fields[mapping.l1];
      slots.set(slot, { ...row, slot, color: fields[mapping.color], l1: fields[mapping.l1], l2: fields[mapping.l2],
        interestCategory: interestCategory ?? vertical,
        categoryGroup: interestCategory && vertical ? `${vertical}(${interestCategory})` : vertical,
        collection: kind == null ? null : kind === mapping.collectionValue,
        note: kind != null && kind === mapping.noteValue,
        screen: fields[mapping.screen] == null ? null : fields[mapping.screen] === mapping.screenValue,
        pv: (mapping.pvTime ? pvTime === time : mapping.pvAtRequest) ? integer(fields[mapping.pv]) : NaN,
        specification: fields.specification, monthlySales: fields.monthlySales, keyNewProduct: fields.keyNewProduct,
        label: fields[mapping.label], recallSource: fields[mapping.recallSource], brand: fields[mapping.brand],
        price: fields[mapping.price]?.replace(/^[¥￥]\s*/, '') });
    }
    const cards = [...slots.values()].sort((a, b) => a.slot - b.slot);
    const ordered = !invalid && cards.length === request.rows.length && cards.every((card, i) =>
      i === 0 ? card.slot <= 1 : card.slot === cards[i - 1].slot + 1);
    return { time: request.time, number: index + 1, cards, invalid, ordered };
  });
  const scopeLoaded = Boolean(area.complete || (area.scopeComplete && groups.length > 0));
  const completeThrough = count => scopeLoaded && groups.length > 0 &&
    groups.slice(0, count).every(request => request.ordered) &&
    !unidentifiedTimes.some(time => time <= (groups[count - 1]?.time ?? Infinity));
  return {
    first: groups[0],
    groups: groups.filter(request => !request.invalid && request.cards.length),
    complete: completeThrough(limit),
    firstComplete: completeThrough(1) && groups[1]?.time !== groups[0]?.time
  };
}

const brush = request => `第 ${request.number} 刷`;

function requestEvidence(request, fields, cards = request.cards, summary, isMatch) {
  const { group, time } = request.cards[0];
  return {
    scope: [brush(request), `请求 ${group}`, `请求时间 ${time}`],
    unit: '坑位', summary,
    rows: cards.map(card => ({
      position: card.slot, id: card.id, fields: [['原结果行', card.position], ...fields(card)],
      ...(isMatch?.(card) && { matched: true })
    }))
  };
}

function distribution(values) {
  return [...Map.groupBy(values, value => value)]
    .map(([label, entries]) => [label, entries.length])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
}

function footprintStatistics(area, mapping, input, offset, requests) {
  if (!ready(area) || !mapping) return { reason: area?.reason ?? '足迹结果尚未确认。' };
  const start = localMinute(input.start, offset);
  const end = localMinute(input.exclusiveEnd ?? input.end, offset);
  const records = (area.rows ?? []).flatMap(row => {
    const time = readTime(row.time, offset, area.timeFormat);
    return time >= start && time < end ? [{ time, fields: row.fields }] : [];
  });
  const prices = records.flatMap(({ fields }) =>
    fields.observedPrice && Number.isFinite(Number(fields.observedPrice)) ? [Number(fields.observedPrice)] : []);
  const limits = [0, 100, 300, 500, 1000];
  const buckets = limits.map((lower, i) => [`${lower} 元以上${limits[i + 1] ? `至不足 ${limits[i + 1]} 元` : ''}`,
    prices.filter(price => price >= lower && price < (limits[i + 1] ?? Infinity)).length]);
  const brushes = requests.map(request => {
    const earlier = new Set(records.filter(record => record.time < request.time)
      .map(record => record.fields[mapping.l2]).filter(Boolean));
    const comparable = request.cards.filter(card => card.collection === false && !card.note && card.l2);
    return {
      number: request.number,
      earlierCategories: earlier.size,
      comparable: comparable.length,
      overlap: comparable.filter(card => earlier.has(card.l2)).length
    };
  });
  return {
    start: input.start.replace('T', ' '), end: input.end.replace('T', ' '),
    count: records.length, excluded: (area.rows?.length ?? 0) - records.length, complete: area.complete,
    l1: distribution(records.map(({ fields }) => fields[mapping.l1] || '类目缺失')),
    l2: distribution(records.map(({ fields }) => fields[mapping.l2] || '类目缺失')),
    prices: [...buckets, ['价格缺失', records.length - prices.length]].filter(([, count]) => count),
    brushes
  };
}

const priceNumber = (value, allowZero = false) => {
  const text = String(value ?? '').replace(/^[¥￥]\s*/, '').replaceAll(',', '').replace(/元$/, '').trim();
  return /^\d+(?:\.\d+)?$/.test(text) && (allowZero ? Number(text) >= 0 : Number(text) > 0) ? Number(text) : null;
};

function priceSummary(records) {
  if (!records.length) return { count: 0, byCategory: [] };
  const prices = records.map(record => record.price).sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  return { count: prices.length, min: prices[0], max: prices.at(-1),
    median: prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2,
    byCategory: [...Map.groupBy(records.filter(record => record.category), record => record.category)]
      .map(([category, rows]) => {
        const { byCategory, ...summary } = priceSummary(rows.map(row => ({ price: row.price })));
        return { category, ...summary };
      }) };
}

function priceHistory(area, mapping, request, input, offset, profile) {
  const maximum = priceNumber(profile?.消费上限 ?? profile?.消费价格上限 ?? profile?.最高消费价格);
  const minimum = priceNumber(profile?.消费下限 ?? profile?.消费价格下限);
  const profilePrice = maximum !== null && (minimum === null || minimum <= maximum)
    ? { max: maximum, ...(minimum !== null && { min: minimum }), source: '页面画像消费价格', window: '页面未注明统计窗口' } : undefined;
  if ((!ready(area) || !mapping) && !profilePrice) return undefined;
  const start = localMinute(input.start, offset);
  const purchases = [], interactions = [];
  let missingPurchases = 0;
  let unknownTimes = false;
  for (const row of (ready(area) && mapping ? area.rows : []) ?? []) {
    const time = readTime(row.time, offset, area.timeFormat);
    if (!Number.isFinite(time)) { unknownTimes = true; continue; }
    if (time < start || time >= request.time) continue;
    const action = row.fields[mapping.action];
    if (!(mapping.weights[action] > 0)) continue;
    const purchase = ['buy', 'purchase', 'order'].includes(action);
    if (purchase && Object.hasOwn(row.fields, 'orderValid') && row.fields.orderValid !== true) {
      if (row.fields.orderValid !== false) missingPurchases++;
      continue;
    }
    const price = priceNumber(row.fields.observedPrice);
    if (price === null) { if (purchase) missingPurchases++; continue; }
    (purchase ? purchases : interactions).push({ price, category: row.fields[mapping.l2] });
  }
  return { start: input.start, end: request.cards[0].time,
    complete: Boolean(ready(area) && area.complete && !unknownTimes), missingPurchases,
    ...(profilePrice && { profilePrice }),
    purchases: priceSummary(purchases), interactions: priceSummary(interactions) };
}

function behaviorSummary(area, mapping, request, input, offset, userType) {
  if (!ready(area) || !mapping) return { available: false, groups: [], userType };
  const start = Math.max(localMinute(input.start, offset), request.time - 30 * day);
  const coverage = readTime(area.coverageStart, offset, area.coverageFormat ?? area.timeFormat);
  const groups = new Map();
  let unknownTime = false;
  let total = 0;
  const clean = value => String(value ?? '').replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|\b\d{11,}\b/g, '').trim().slice(0, 160);
  for (const row of area.rows ?? []) {
    const time = readTime(row.time, offset, area.timeFormat);
    if (!Number.isFinite(time)) { unknownTime = true; continue; }
    if (time < start || time >= request.time) continue;
    const action = row.fields[mapping.action];
    if (!(mapping.weights[action] > 0)) continue;
    total++;
    const group = { action, category: clean(row.fields[mapping.l2]),
      title: clean(row.fields.observedTitle), query: clean(row.fields.searchQuery), size: clean(row.fields.observedSize) };
    const key = JSON.stringify(group);
    const value = groups.get(key) ?? { ...group, count: 0, clicks14Days: 0 };
    value.count++;
    if (['clk', 'click', 'tap', 'queryClk'].includes(action) && time >= request.time - 14 * day) value.clicks14Days++;
    groups.set(key, value);
  }
  const sorted = [...groups.values()].sort((a, b) => b.count - a.count);
  return { available: true, userType, total, groups: sorted.slice(0, 60), truncated: sorted.length > 60,
    complete: Boolean(area.complete && !unknownTime),
    clicks14Complete: Boolean(area.complete && !unknownTime && Number.isFinite(coverage) &&
      coverage <= request.time - 14 * day && localMinute(input.start, offset) <= request.time - 14 * day),
    windowStart: input.start, windowEnd: request.cards[0]?.time };
}

function footprintOrders(area, mapping, input, offset) {
  if (!ready(area) || !mapping) return undefined;
  return { complete: Boolean(area.complete), start: localMinute(input.start, offset),
    end: localMinute(input.exclusiveEnd ?? input.end, offset), timeFormat: area.timeFormat,
    rows: area.rows.filter(row => ['buy', 'purchase', 'order'].includes(row.fields[mapping.action]))
      .map(row => ({ id: row.id, color: row.fields.color, time: row.time, valid: Object.hasOwn(row.fields, 'orderValid') ? row.fields.orderValid : true })) };
}

function modelEvidence(data, profile, checks, events, mapping, input, offset, userType, coreData) {
  if (!data.groups.length) return { reason: '没有可供模型核对的推荐卡片。' };
  const gender = { 男: '男', 女: '女', 男性: '男', 女性: '女', 未知: '未知' }[profile?.用户性别];
  const region = profile?.地域?.trim();
  const age = (profile?.用户年龄段 ?? profile?.年龄段 ?? profile?.年龄)?.trim();
  const shoeSize = (profile?.鞋码 ?? profile?.用户鞋码 ?? profile?.常用鞋码)?.trim();
  const selected = new Set(checks.filter(check => !['命中 Badcase', '未执行', '未命中', '范围外'].includes(check.status)).map(check => check.rule.id));
  const eligible = modelRules.filter(rule => selected.has(rule));
  const brushes = data.groups.map(request => {
    const history = eligible.includes('06') ? priceHistory(events, mapping, request, input, offset, profile) : undefined;
    const behavior = eligible.some(rule => ['01', '02', '05', '18', '26'].includes(rule))
      ? behaviorSummary(events, mapping, request, input, offset, userType) : undefined;
    return { brush: request.number, complete: request.number <= 2 ? coreData.complete : data.complete,
      ...(eligible.includes('26') && { coldStart: behaviorSummary(events, mapping, data.first, input, offset, userType) }), date: request.cards[0].time.slice(0, 10),
      ...(history && { priceHistory: history }), ...(behavior && { behavior }),
      cards: request.cards.map(card => {
        const price = priceNumber(card.price, eligible.includes('20'));
        const category = history?.purchases.byCategory.find(group => group.category === card.l2);
        const maximum = category?.max ?? history?.profilePrice?.max ?? history?.purchases.max;
        return { slot: card.slot, title: card.label?.trim().slice(0, 240) ?? '', category: card.l2,
          kind: card.note ? '笔记' : card.collection ? '清单' : card.collection === false ? '商品' : '未知',
          rules: eligible.filter(rule => (request.number <= 2 || rule === '26') &&
            (rule === '10' || rule === '12' && card.collection || card.collection === false && !card.note && rule !== '12')),
          ...(eligible.some(rule => ['06', '20'].includes(rule)) && price !== null && { price }),
          ...(eligible.includes('06') && price !== null && maximum > 0 && { comparison: {
            reference: category ? '同二级类目购买行为商品价' : history?.profilePrice ? '页面画像消费价格上限' : '全部已读取购买行为商品价',
            maximum, ratio: price / maximum, difference: price - maximum } }),
          ...(eligible.includes('22') && card.specification && { specification: card.specification }),
          ...(eligible.includes('26') && { monthlySales: card.monthlySales, keyNewProduct: card.keyNewProduct }),
          ...(card.image?.dataUrl && { image: card.image.dataUrl }) };
      }).filter(card => card.rules.length) };
  }).filter(brush => brush.cards.length);
  if (!eligible.length || !brushes.length) return { reason: '本次没有待模型核对的适用规则。' };
  return { evidence: {
    ...(eligible.some(rule => ['01', '18'].includes(rule)) && gender && { gender }),
    ...(eligible.some(rule => ['01', '18'].includes(rule)) && shoeSize && { shoeSize: shoeSize.slice(0, 40) }),
    ...(eligible.includes('05') && age && { age: age.slice(0, 40) }),
    ...(eligible.some(rule => ['15', '16'].includes(rule)) && region && !/^(?:[-/]+|未知|暂无(?:数据)?|无)$/.test(region) && { region: region.slice(0, 80) }),
    brushes
  } };
}

function modelOutcome(rule, data, result, assessments) {
  const reviews = assessments?.filter(review => review.rule === rule.id) ?? [];
  if (!reviews.length || result.matches !== null && result.matches !== undefined || result.notApplicable || result.status === '范围外') return result;
  const { status: oldStatus, ...base } = result;
  const complete = data.complete;
  const brushResults = data.groups.map(request => {
    if (brushRules.includes(rule.id)) return reviews.find(review => review.brush === request.number)?.matches ?? null;
    const goods = request.cards.filter(card => card.collection === false && !card.note);
    const states = goods.map(card => reviews.find(review => review.brush === request.number && review.slot === card.slot)?.matches ?? null);
    const hits = states.filter(state => state === true).length;
    const unknown = states.filter(state => state === null).length;
    if (rule.id === '16' || rule.id === '02') {
      if (!complete || request.cards.some(card => card.collection === null && !card.note)) return null;
      if (!goods.length) return false;
      const enough = count => rule.id === '02' ? count >= 4 : count * 2 >= goods.length;
      return enough(hits) ? true : !enough(hits + unknown) ? false : null;
    }
    return hits ? true : unknown || !complete || request.cards.some(card => card.collection === null && !card.note) ? null : false;
  });
  let matches = brushResults.some(value => value === true) ? true
    : complete && brushResults.every(value => value === false) ? false : null;
  if (rule.id === '26') {
    const goods = data.groups.flatMap(request => request.cards.filter(card => card.collection === false && !card.note)
      .map(card => reviews.find(review => review.brush === request.number && review.slot === card.slot)?.matches ?? null));
    const hits = goods.filter(value => value === true).length;
    const unknown = goods.filter(value => value === null).length;
    const unknownKind = data.groups.some(request => request.cards.some(card => card.collection === null && !card.note));
    matches = hits >= 12 ? true : !complete || data.groups.length < 3 || unknownKind ? null : hits + unknown < 12 ? false : null;
  }
  let actual = reviews.map(review => `第 ${review.brush} 刷${review.slot !== null ? `第 ${review.slot} 坑` : ''}：${formatAssessment(review)}。原模型依据：${review.reason}${review.gateReason ? ' ' + review.gateReason : ''}`).join(' ');
  if (['02', '16', '26'].includes(rule.id)) actual = data.groups.map(request => {
    const goods = request.cards.filter(card => card.collection === false && !card.note);
    const states = goods.map(card => reviews.find(review => review.brush === request.number && review.slot === card.slot)?.matches ?? null);
    return `第 ${request.number} 刷：确认问题 ${states.filter(value => value === true).length}/${goods.length} 坑，待确认 ${states.filter(value => value === null).length} 坑。`;
  }).join(' ') + (rule.id === '26' ? '门槛：前三刷合计 ≥ 12。' : rule.id === '16' ? '门槛：单刷 ≥ 50%。' : '门槛：单刷 ≥ 4 坑不相关。') + actual;
  const evidenceSections = reviews.filter(review => review.evidence.length || review.manual).map(review => {
    const request = data.groups.find(request => request.number === review.brush);
    const slots = review.slot === null ? (review.slots.length ? review.slots : request.cards.map(card => card.slot)) : [review.slot];
    return requestEvidence(request, card => [['标题', card.label], ...(card.price ? [['外展价', card.price]] : []),
      ['判断', formatAssessment(review)]], request.cards.filter(card => slots.includes(card.slot)), review.manual
        ? `人工确认${review.matches ? '不通过' : '通过'}。`
        : '模型判断：' + review.reason);
  });
  const reason = matches === null ? actual || '模型未完成当前范围检查。' : undefined;
  if (rule.id === '10') {
    const visual = { name: '图文相似度（模型）', matches, expected: ruleCriteria['10'], actual, reason, evidenceSections };
    const exposure = result.branches[1];
    return { ...base, matches: combine(matches, exposure.matches), branches: [visual, exposure],
      actual: [actual, exposure.actual].join(' '), modelScores: reviews,
      evidenceSections: [...evidenceSections, ...(exposure.evidenceSections ?? [])] };
  }
  return { ...base, matches, actual, reason, evidenceSections, modelScores: reviews, source: '按规则模型判断',
    expected: ruleCriteria[rule.id], ...(rule.id === '15' && matches === true && { status: '已记录' }) };
}

const exposureFields = card => [
  ['配色 ID', card.color], ['曝光 PV', Number.isFinite(card.pv) ? card.pv : null],
  ['卡片类型', card.note ? '笔记' : card.collection === null ? null : card.collection ? '清单' : '商品'],
  ...(card.recallSource ? [['召回来源', card.recallSource]] : [])
];

function candidatePairs(request, window) {
  const bySlot = new Map(request.cards.map(card => [card.slot, card]));
  const pairs = new Map();
  for (const start of request.cards) {
    const cards = Array.from({ length: window }, (_, index) => bySlot.get(start.slot + index));
    if (cards.some(card => !card)) continue;
    for (const [index, first] of cards.entries()) {
      for (const second of cards.slice(index + 1)) {
        pairs.set(first.position + ':' + second.position, [first, second]);
      }
    }
  }
  return [...pairs.values()];
}

function imageDistance(first, second) {
  let distance = 0;
  let foreground = 0;
  for (let index = 0; index < first.length; index += 3) {
    const a = first.slice(index, index + 3);
    const b = second.slice(index, index + 3);
    // Shared white backgrounds should not make unrelated products look similar.
    if (a.every(channel => channel >= 238) && b.every(channel => channel >= 238)) continue;
    foreground++;
    distance += a.reduce((sum, channel, component) => sum + Math.abs(channel - b[component]), 0);
  }
  return foreground >= 12 ? distance / (foreground * 3 * 255) : null;
}

function compareImages(data, rule, marks) {
  const cutoff = 0.035;
  const expected = `同一刷连续 ${rule.window} 个坑位内有一对相似图片。本地像素比对的平均差异阈值为 ${percent(cutoff)}。`;
  let compared = 0;
  let candidates = 0;
  const unavailable = new Map();
  for (const request of data.groups) {
    for (const [first, second] of candidatePairs(request, rule.window)) {
      candidates++;
      const manuallyMatched = marks.pairs.some(pair => pair.includes(first.position) && pair.includes(second.position));
      const distance = first.image?.pixels && second.image?.pixels
        ? imageDistance(first.image.pixels, second.image.pixels) : null;
      if (distance !== null) compared++;
      if (manuallyMatched || (distance !== null && distance <= cutoff)) {
        const label = manuallyMatched ? '图文已复核为相似' : `图片的平均像素差 ${percent(distance)}`;
        const where = `${brush(request)}第 ${first.slot}、${second.slot} 坑`;
        const note = marks.observations?.find(item => [first.position, second.position].includes(item.first) &&
          [first.position, second.position].includes(item.second))?.reason;
        return { name: '图片相似度', matches: true, expected, actual: `${where}的${label}。`,
          evidenceSections: [requestEvidence(request, card => [['标题', card.label]], [first, second], note)] };
      }
      if (distance === null) {
        for (const card of [first, second]) {
          if (card.image?.reason || !card.image?.pixels) {
            unavailable.set(card.position, `${brush(request)}第 ${card.slot} 坑${card.image?.reason ?? '尚未读取图片'}`);
          }
        }
      }
    }
  }
  const matches = data.complete && (marks.reviewed || compared === candidates) ? false : null;
  let actual = marks.reviewed ? '已复核，未标记相似图片。'
    : candidates ? `已比对 ${compared}/${candidates} 对，未发现高度相似图片。` : '未找到符合连续坑位条件的图片对。';
  if (!compared && candidates && !marks.reviewed) actual = `已比对 0/${candidates} 对。`;
  const reason = matches !== null ? undefined : !data.complete ? '前两刷坑位范围未确认完整。'
    : unavailable.size ? [...unavailable.values()].slice(0, 2).join('，') + (unavailable.size > 2 ? `等 ${unavailable.size} 坑。` : '。')
      : '部分图片前景像素不足，无法可靠比对。';
  return { name: '图片相似度', matches, expected, actual, reason };
}

function exposureRate(data, rule) {
  const subject = rule.includeCollections ? '商品和清单封面' : '商品';
  const expected = `逐刷对${subject}按商品 ID 和配色去重，计算配色曝光 PV ≥ ${rule.minPv} 的占比。刷均占比超过 ${percent(rule.rate)}即命中。`;
  const summary = { name: '曝光占比', expected };
  const unresolved = reason => ({ ...summary, matches: null, actual: '未能算出刷均曝光占比。', reason });
  if (!data.complete || !data.groups.length) return unresolved('前两刷坑位范围未确认完整。');
  const groups = [];
  for (const request of data.groups) {
    const colors = new Map();
    for (const card of request.cards) {
      const where = `${brush(request)}第 ${card.slot} 坑`;
      if (card.note) continue;
      if (card.collection == null) return unresolved(where + '的卡片类型未识别，无法确认是否计入曝光统计。');
      if (card.collection && !rule.includeCollections) continue;
      if (!card.id || !card.color) return unresolved(where + '缺商品 ID 或配色 ID，无法去重。');
      const key = JSON.stringify([card.id, card.color]);
      if (!Number.isFinite(card.pv)) return unresolved(where + '未读到配色曝光 PV。');
      if (colors.has(key) && colors.get(key) !== card.pv) return unresolved(where + '与同刷相同商品配色的曝光 PV 不一致。');
      colors.set(key, card.pv);
    }
    if (colors.size) {
      const matched = [...colors.values()].filter(pv => pv >= rule.minPv).length;
      groups.push({ request, matched, total: colors.size });
    }
  }
  if (!groups.length) return unresolved('当前审核范围内没有可用于计算占比的商品配色。');
  const rate = groups.reduce((sum, group) => sum + group.matched / group.total, 0) / groups.length;
  const matches = rate > rule.rate;
  const counts = groups.map(({ request, matched, total }) => `${brush(request)} ${matched}/${total}`).join('，');
  const actual = `刷均曝光占比为 ${percent(rate)}。各刷达标／参与配色数为${counts}。`;
  const evidenceSections = matches ? groups.map(({ request, matched, total }) =>
    requestEvidence(request, exposureFields, request.cards.filter(card => !card.note && (!card.collection || rule.includeCollections)),
      `本刷 ${matched}/${total} 个配色达到 PV 门槛。`,
      card => card.pv >= rule.minPv)) : [];
  return { ...summary, matches, actual, evidenceSections };
}

function similarityOrRate(data, rule, marks) {
  const image = compareImages(data, rule, marks);
  const exposure = exposureRate(data, rule);
  const branches = [image, exposure];
  return {
    matches: combine(image.matches, exposure.matches),
    expected: branches.map(branch => branch.expected).join(' 或 '),
    actual: branches.map(branch => branch.actual).join(' '),
    branches,
    evidenceSections: branches.flatMap(branch => branch.evidenceSections ?? [])
  };
}

function repeatedSlots(data, rule) {
  const qualifying = data.groups.map(({ cards }) => cards.filter(card =>
    !card.note && card.collection === false && card.pv >= rule.minPv));
  const counts = qualifying.map(cards => cards.length);
  const hits = data.groups.flatMap((request, index) => counts[index] >= rule.slots ? [{
    request, cards: qualifying[index]
  }] : []);
  const firstHit = hits[0];
  const max = Math.max(0, ...counts);
  const unknown = !data.complete || data.groups.some(({ cards }, i) => counts[i] +
    cards.filter(card => !card.note && card.collection !== true && (card.collection == null || !Number.isFinite(card.pv))).length >= rule.slots);
  return { matches: max >= rule.slots ? true : unknown ? null : false,
    expected: `任一刷至少 ${rule.slots} 个商品坑位的配色曝光 PV ≥ ${rule.minPv}`,
    actual: data.groups.map((request, index) =>
      `${brush(request)}有 ${counts[index]} 个商品坑位的配色曝光 PV ≥ ${rule.minPv}，${counts[index] >= rule.slots ? '达到' : '低于'} ${rule.slots} 坑的触发线。`).join(' '),
    evidenceSections: firstHit ? [requestEvidence(firstHit.request, exposureFields,
      firstHit.cards.slice(0, rule.slots), `按坑位顺序展示 ${rule.slots} 个达标商品。`)] : [],
    reason: unknown ? '部分坑位或曝光证据未确认。' : undefined };
}

function history(area, mapping, first, offset, days, dimensions, minimumDays = days) {
  if (!ready(area)) return { reason: area?.reason ?? '未读取到本次查询的用户足迹。' };
  const cutoff = first - days * day;
  const coveredFrom = readTime(area.coverageStart, offset, area.coverageFormat ?? area.timeFormat);
  const shorter = coveredFrom > cutoff;
  const coverageNote = shorter ? `足迹起点未覆盖首刷前 ${days} 天。` : undefined;
  const reasons = [];
  if (!area.complete) reasons.push('用户足迹未确认加载完整。');
  if (!Number.isFinite(coveredFrom)) reasons.push('用户足迹的历史覆盖起点未确认。');
  else if (coveredFrom > first - minimumDays * day || (!area.complete && shorter)) reasons.push(coverageNote);
  if (reasons.length) return { reason: reasons.join(' '), reasons };
  const events = [];
  for (const row of area.rows) {
    const action = row.fields[mapping.action];
    if (action && !Object.hasOwn(mapping.weights, action)) continue;
    const time = readTime(row.time, offset, area.timeFormat);
    if (!Number.isFinite(time)) return { reason: `足迹第 ${row.position ?? '未知'} 行的行为时间未识别。` };
    if (time < Math.max(cutoff, coveredFrom) || time >= first) continue;
    if (!action) return { reason: `足迹第 ${row.position ?? '未知'} 行的行为类型未识别。` };
    const event = { time, weight: mapping.weights[action], id: row.id, action, row,
      l1: row.fields[mapping.l1], l2: row.fields[mapping.l2] };
    if (dimensions.some(dimension => !event[dimension])) {
      return { reason: `足迹第 ${row.position ?? '未知'} 行的类目未映射。` };
    }
    events.push(event);
  }
  return { area: area.label, events: events.sort((a, b) => a.time - b.time), coverageNote,
    ...(shorter && { observedFrom: area.coverageStart }) };
}

function historyEvidence(history, dimension, scope) {
  return {
    area: history.area, scope: [scope], unit: '结果行',
    rows: history.events.map(event => ({
      position: event.row.position, id: event.id,
      fields: [['行为时间', event.row.time], ['行为', event.action], ['行为分', event.weight],
        [dimension === 'l1' ? '一级类目' : '二级类目', event[dimension]]]
    }))
  };
}

function score(events, dimension) {
  const weights = new Map();
  let total = 0;
  for (const event of events) {
    total += event.weight;
    if (event[dimension]) weights.set(event[dimension], (weights.get(event[dimension]) ?? 0) + event.weight);
  }
  return { total, weights };
}

function shareCheck(data, history, rule, ratio) {
  const count = Math.min(rule.requestCount, requestLimit);
  const expected = '前 ' + count + ' 刷的兴趣坑位占比 < ' + percent(rule.minShare);
  const { events, reason } = history;
  if (reason) return missing(reason, expected);
  const groups = data.groups.slice(0, count);
  if (!(count === 1 ? data.firstComplete : data.complete) || groups.length < count ||
      new Set(groups.map(request => request.time)).size !== count) {
    return missing(`前 ${count} 刷的顺序或坑位完整性未确认。`, expected);
  }
  const strong = Object.fromEntries(['l2', 'id'].map(dimension => {
    const { weights, total } = score(events, dimension);
    return [dimension, new Set([...weights].filter(([, weight]) =>
      weight / total >= ratio).map(([key]) => key))];
  }));
  if (!strong.l2.size && !strong.id.size) return { matches: false, expected, actual: '近期无达标兴趣' };
  const cards = groups.flatMap(request => request.cards);
  const servesInterest = card => strong.l2.has(card.l2) || strong.id.has(card.id);
  const matched = cards.filter(card => !card.note && servesInterest(card)).length;
  const unknown = cards.filter(card => !card.note && !servesInterest(card) &&
    ((strong.l2.size && card.l2 == null) || (strong.id.size && card.id == null))).length;
  if (!cards.length) return missing('缺少前几刷坑位。', expected);
  const minimum = matched / cards.length;
  const maximum = (matched + unknown) / cards.length;
  const matches = maximum < rule.minShare ? true : minimum >= rule.minShare ? false : null;
  const observed = `${matched}/${cards.length} 坑${unknown ? ` · ${unknown} 坑归属待确认` : ''}`;
  const interests = [
    ...Array.from(strong.l2, value => `二级类目「${value}」`),
    ...Array.from(strong.id, value => `商品 ${value}`)
  ].join('、');
  return { matches, expected,
    actual: matches ? `前 ${count} 刷有 ${matched}/${cards.length} 个坑位匹配强兴趣（${interests}）。${unknown ? '计入 ' + unknown + ' 个待确认坑位，占比最多' : '占比'} ${percent(maximum)}，低于 ${percent(rule.minShare)}。` : observed,
    evidenceSections: matches ? [
      ...groups.map(request => requestEvidence(request, card => [['二级类目', card.l2]])),
      historyEvidence(history, 'l2', `首刷前 ${rule.recentDays} 天 · 兴趣得分占比门槛 ${percent(ratio)}`)
    ] : undefined,
    reason: matches === null ? '部分坑位的兴趣归属未确认。' : undefined };
}

function formedInterests(events, first, rule, ratio, allowShorterWindow) {
  const formed = new Map();
  const window = new Map();
  let total = 0;
  let left = 0;
  for (let right = 0; right < events.length;) {
    const time = events[right].time;
    while (left < right && events[left].time <= time - rule.screen.rollingDays * day) {
      const event = events[left++];
      const value = window.get(event.l1);
      value.count--;
      value.weight -= event.weight;
      total -= event.weight;
    }
    const categories = new Set();
    while (right < events.length && events[right].time === time) {
      const event = events[right++];
      const value = window.get(event.l1) ?? { count: 0, weight: 0 };
      value.count++;
      value.weight += event.weight;
      total += event.weight;
      window.set(event.l1, value);
      if (event.l1) categories.add(event.l1);
    }
    for (const category of categories) {
      const value = window.get(category);
      if (value.count >= rule.screen.formationCount && value.weight / total >= ratio &&
          (allowShorterWindow || time - rule.screen.rollingDays * day >= first - rule.screen.historyDays * day)) {
        formed.set(category, time);
      }
    }
  }
  const active = new Map();
  for (const event of events) {
    if (event.time >= first - rule.recentDays * day) active.set(event.l1, (active.get(event.l1) ?? 0) + 1);
  }
  return [...formed].filter(([category]) => (active.get(category) ?? 0) >= rule.screen.activeCount)
    .sort((a, b) => b[1] - a[1]);
}

function screenCheck(data, history, rule, ratio) {
  const expected = '首屏缺少仍活跃的强兴趣，或较早形成的强兴趣更靠前且坑位更多，或较早兴趣坑位更少且其首个坑位之前已有至少两个最近兴趣坑位';
  const { events, reason } = history;
  if (reason) return missing(reason, expected);
  const request = data.first;
  if (!data.firstComplete) {
    return missing('首刷顺序或坑位完整性未确认。', expected);
  }
  const interests = formedInterests(events, request.time, rule, ratio, Boolean(history.observedFrom));
  const noHit = actual => history.coverageNote ? { ...missing(history.coverageNote, expected), actual }
    : { matches: false, expected, actual };
  if (!interests.length) return noHit('已读取足迹中无仍活跃的达标兴趣');
  const explicit = request.cards.filter(card => card.screen === true);
  const screen = explicit.length && request.cards.every(card => card.screen != null)
    ? explicit : request.cards.slice(0, rule.screen.fallbackSlots);
  if (screen.some(card => !card.note && card.interestCategory == null)) {
    return missing('首屏部分坑位的兴趣类目待确认。', expected);
  }
  const [recent, formedAt] = interests[0];
  if (interests[1]?.[1] === formedAt) return missing('多个兴趣在同一时刻达标。', expected);
  const current = screen.filter(card => !card.note && card.interestCategory === recent);
  const hitScreen = actual => ({
    matches: true, expected, actual: `${brush(request)}首屏共 ${screen.length} 坑。${actual}。${history.observedFrom ? `按 ${history.observedFrom} 起已加载的足迹判断。` : ''}`,
    evidenceSections: [
      requestEvidence(request, card => [['兴趣类目', card.interestCategory]], screen),
      historyEvidence(history, 'l1', `${history.observedFrom ? `足迹自 ${history.observedFrom} 至首刷前` : `首刷前 ${rule.screen.historyDays} 天`} · 兴趣得分占比门槛 ${percent(ratio)}`)
    ]
  });
  if (!current.length) return hitScreen(`最近达标的「${recent}」占 0 坑`);
  for (const [earlier] of interests.slice(1)) {
    const older = screen.filter(card => !card.note && card.interestCategory === earlier);
    if (!older.length) return hitScreen(`仍活跃的「${earlier}」占 0 坑`);
    if (older.length > current.length && older[0].slot < current[0].slot) {
      return hitScreen(`较早达标的「${earlier}」占 ${older.length} 坑（首见第 ${older[0].slot} 坑），比最近达标的「${recent}」的 ${current.length} 坑（首见第 ${current[0].slot} 坑）更靠前且坑位更多`);
    }
    if (older.length >= current.length) continue;
    const leading = current.filter(card => card.slot < older[0].slot);
    if (leading.length >= 2) return hitScreen(
      `较早形成且仍活跃的「${earlier}」占 ${older.length} 坑（首见第 ${older[0].slot} 坑），「${recent}」占 ${current.length} 坑，其中 ${leading.length} 坑在首个「${earlier}」之前`);
  }
  return noHit('首屏已覆盖已识别的活跃强兴趣');
}

function interest(data, area, session, rule, offset, profile) {
  const first = data.first?.time;
  if (profile !== 'new' && profile !== 'existing') return missing('请确认用户类型。', '近期强兴趣承接');
  if (!Number.isFinite(first)) return missing('缺少首刷时间。', '近期强兴趣承接');
  const ratio = profile === 'new' ? rule.newRatio : rule.existingRatio;
  const events = history(area, session.events, first, offset, rule.recentDays, ['l2']);
  const share = shareCheck(data, events, rule, ratio);
  if (!rule.screen) return share;
  const extended = history(area, session.events, first, offset, rule.screen.historyDays, ['l1'],
    session.cards.interestCategory ? rule.recentDays : rule.screen.historyDays);
  const screen = screenCheck(data, extended, rule, ratio);
  const matches = combine(share.matches, screen.matches);
  const findings = [share, screen].filter(branch => matches !== true || branch.matches === true);
  const reasons = [...new Set([
    ...(events.reasons ?? [share.reason]), ...(extended.reasons ?? [screen.reason])
  ].filter(Boolean))];
  return { matches,
    expected: [share.expected, screen.expected].join('，或'),
    actual: findings.map(branch => branch.actual).join(' · '),
    evidenceSections: [...(share.evidenceSections ?? []), ...(screen.evidenceSections ?? [])],
    reason: reasons.join(' ') || undefined };
}

export function classifyRecallSource(source) {
  const sources = (source ?? '').toLowerCase().match(/[a-z0-9_-]+/g) ?? [];
  const known = ['s_pool_hot_v2', 'vertical_hot'];
  const hot = sources.filter(value => value.includes('hot'));
  if (hot.some(value => !known.includes(value))) return 'uncertain';
  return hot.length ? 'hot' : 'other';
}

export function applyManualCheck(check, decision) {
  if (!decision) return check;
  if (typeof decision.matches !== 'boolean') throw new Error('请选择通过或不通过。');
  if (check.status !== '存疑' || check.result?.modelScores?.length) {
    throw new Error('请在对应商品或分支更正，不能用整条确认覆盖已完成结论。');
  }
  const status = decision.matches ? check.rule.id === '15' ? '已记录' : '命中 Badcase' : '未命中';
  return { ...check, status, reason: undefined,
    result: { ...check.result, matches: decision.matches,
      expected: ruleCriteria[check.rule.id] ?? check.result?.expected ?? check.rule.name,
      actual: `人工确认${decision.matches ? '不通过' : '通过'}。`,
      manualDecision: { matches: decision.matches },
      automaticResult: { status: check.status, actual: check.result?.actual, reason: check.reason } } };
}

export function evaluateSession(snapshot, config, input, marks = { pairs: [], reviewed: false }) {
  if (!snapshot.ok) return { status: '存疑', reason: snapshot.message, areas: [], checks: [], problems: [] };
  const { session, offset } = config;
  const cards = snapshot.regions.find(area => area.id === session.cards.region);
  const events = snapshot.regions.find(area => area.id === session.events?.region);
  const coreData = ready(cards) ? requestData(cards, session.cards, input, offset) : { groups: [], complete: false };
  // Rule 26 alone uses a third brush; all other rules retain the first-two scope.
  const data = ready(cards) && session.rules.some(rule => rule.id === '26') ? requestData(cards, session.cards, input, offset, 3) : coreData;
  const orders = snapshot.orders ?? footprintOrders(events, session.events, input, offset);
  let checks = session.rules.map(rule => {
    const scope = rule.id === '26' ? data : coreData;
    let result;
    if (rule.type === 'qaxRule') result = evaluateQaxRule(rule, scope, orders, offset, readTime, requestEvidence);
    else if (!data.groups.length) result = missing(cards?.reason ?? '当前查询没有可核实的请求。', rule.name);
    else if (rule.type === 'similarityOrRate') result = similarityOrRate(scope, rule, marks);
    else if (rule.type === 'repeatedSlots') result = repeatedSlots(scope, rule);
    else if (rule.type === 'interest') result = interest(scope, events, session, rule, offset, marks.profile);
    if (rule.id === '10' && result.branches && config.workflow?.automatic?.adapter === 'qax') {
      const exposure = result.branches[1];
      const visual = { name: '图文相似度（模型）', matches: null, expected: ruleCriteria['10'], actual: '等待模型查看图片和标题。' };
      result = { ...result, matches: exposure.matches === true ? true : null, branches: [visual, exposure],
        actual: exposure.actual, reason: exposure.matches === true ? undefined : '图文分支等待模型判断。' };
    }
    if (rule.id === '12' && scope.complete && scope.groups.every(request => request.cards.every(card => card.note || card.collection !== null) && request.cards.filter(card => card.collection).length < 3)) {
      result = { matches: false, expected: ruleCriteria['12'], actual: '各刷清单均少于 3 个，不触发。' };
    }
    if (rule.id === '26' && (marks.profile === 'existing' || data.first && behaviorSummary(events, session.events, data.first, input, offset, marks.profile).total > 0)) result = { matches: false, notApplicable: true, expected: ruleCriteria['26'], actual: '非新用户或首刷前已有有效行为，本条无行为新用户规则不适用。' };
    result = modelOutcome(rule, scope, result, marks.modelChecks);
    if (marks.modelError && modelRules.includes(rule.id) && result.matches !== true && result.matches !== false && !result.notApplicable && result.status !== '范围外') {
      result = { ...result, status: undefined, matches: null, reason: '模型检查未完成：' + marks.modelError };
    }
    const { evidenceSections = [], ...outcome } = result;
    const locations = [...new Set(evidenceSections.filter(section => section.unit === '坑位')
      .map(section => section.scope.join(' · ')))];
    const position = locations.length ? `${cards.label} · ${locations.join(' / ')}` : undefined;
    const status = result.status ?? (result.matches === true ? '命中 Badcase' : result.matches === false ? '未命中' : '存疑');
    return { status, rule, result: outcome, area: cards?.label, position, evidenceSections,
      reason: result.matches === null ? result.reason : undefined };
  });
  if (session.rules.some(rule => rule.id === '17')) checks.push({ status: '未执行',
    rule: { id: '17C', name: '图中参数信息错误', assessment: '商品质量' },
    reason: '本轮明确暂不执行图中参数事实核对。', result: { matches: null, expected: '核对图中参数事实', actual: '不参与本次判定。' } });
  checks = checks.map(check => applyManualCheck(check, marks.manualChecks?.[check.rule.id]));
  const problems = checks.filter(check => check.status === '命中 Badcase').map(check => ({
    object: '用户 ' + snapshot.id, category: '用户list', assessment: check.rule.assessment, detail: check.rule.name,
    descriptions: [check.result.actual], hits: [check]
  }));
  const qax = config.workflow?.automatic?.adapter === 'qax';
  const inScopeChecks = checks.filter(check => !['范围外', '未执行'].includes(check.status));
  const status = problems.length ? '命中 Badcase'
    : inScopeChecks.some(check => check.status === '存疑') ? '存疑'
      : inScopeChecks.length ? '未命中' : checks.some(check => check.status === '未执行') ? '未执行' : '无适用检查项';
  if (status === '未命中') {
    problems.push({
      category: '无问题', assessment: '无问题', detail: '—',
      descriptions: ['本次参与判定的检查项未命中 Badcase；未执行项不参与结论。'], hits: []
    });
  }
  const visualCards = data.groups.flatMap(request => request.cards.map(card =>
    ({ position: card.position, label: card.label || card.id, request: request.number, slot: card.slot })));
  const areas = snapshot.regions.map(area => area === cards
    ? { ...area, complete: data.complete, assessedRequests: data.groups.length, read: visualCards.length }
    : { ...area, read: area.rows?.length ?? 0 });
  const incompleteCount = checks.filter(check => check.status === '存疑').length;
  return { status, areas, checks, problems, visualCards,
    ...(status === '存疑' && incompleteCount && { reason: `还有 ${incompleteCount} 项检查未完成，不能判为通过。` }), ...(qax && {
    acquisition: {
      brushes: data.groups.length, cards: visualCards.length, complete: data.complete,
      exposureExpected: data.groups.flatMap(request => request.cards).filter(card => !card.note).length,
      exposureRead: data.groups.flatMap(request => request.cards).filter(card => !card.note && Number.isFinite(card.pv)).length,
      imagesRead: data.groups.flatMap(request => request.cards).filter(card => card.image?.pixels || card.image?.dataUrl).length
    },
    profile: snapshot.profile,
    statistics: footprintStatistics(events, session.events, input, offset, data.groups),
    ...(marks.model && { model: modelEvidence(data, snapshot.profile, checks, events, session.events, input, offset, marks.profile, coreData) })
  }) };
}
