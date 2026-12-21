const rules = [
  ['01', '商品性别不一致', '相关性', '由模型先核对画像与鞋码、行为需求的一致性，再判断商品与点击豁免。'],
  ['02', '召回商品与用户行为类目／商品关联度低', '相关性', '由模型根据行为摘要判断同类、相似用途或配套相关，不要求 TOP 表。'],
  ['04', '稀疏的次要行为被发散推荐', '相关性', '需请求前 30 天点击及可关联到点击配色的 i2i 触发记录。召回来源名称只能定位候选。'],
  ['05', '年龄段画风不匹配', '相关性', '由模型依据行为推断需求年龄层，没有明显错配通过。'],
  ['06', '消费价格段不匹配', '相关性', '需已有消费上下限或购买行为价格及推荐价；启用模型后判断价格差距与相关豁免。'],
  ['08', '用户已买过配色', '多样性'],
  ['09', '商品完全重复', '多样性', '由模型核对相邻商品图片与标题是否完全重复。'],
  ['11', '清单重复', '多样性'],
  ['12', '清单体感重复', '多样性', '由模型检查同刷至少三个清单是否同类或相似二级类目。'],
  ['13', '品牌多样性', '多样性'],
  ['14', '类目多样性', '多样性'],
  ['15', '商品场景不匹配', '时效性', '启用模型后结合商品图文、请求日期和地区判断场景；具体活动过期需有期限依据。'],
  ['16', '较多商品明显过时过季', '时效性', '启用模型后逐商品判断过时过季，由代码计算单刷占比是否达到 50%。'],
  ['17', '主图低质', '商品质量', '启用模型后检查商品主图，关键证据不确定交人工。'],
  ['18', '模特图性别不匹配', '相关性', '启用模型后检查模特图；确认冲突后仍需核对点击豁免。'],
  ['19', '标题内容低质', '商品质量', '启用模型后结合主图主体和标题判断，关键证据不确定交人工。'],
  ['20', '异常高低价', '商品质量', '由模型结合商品与展示价判断明显异常，不做细微价格挑错。'],
  ['21', '商品维护导致价格欺骗感', '商品质量', '需业务复核展示价对应的定金或 SKU 件数。', true],
  ['22', '商品信息不一致', '商品质量', '由模型核对已有图文与规格是否存在明显冲突。'],
  ['23', '商品渠道关联错误', '商品质量', '需业务复核站内商品与渠道商品的对应关系。', true],
  ['24', '规格利益点问题', '商品质量', '本轮暂不执行规格利益点检查。', true],
  ['25', '敏感商品', '红线', '由模型依据计生、情趣、药物、政治敏感等范围判断，无需禁推表。'],
  ['26', '冷门、小众、非心智商品过多', '相关性', '由模型粗略判断冷门、小众及非心智商品；心智商品为鞋服和数码，代码统计前三刷。']
];

export const qaxRules = Object.fromEntries(rules.map(([id, name, assessment, reason, manual]) =>
  [id, { id, name, assessment, type: 'qaxRule', reason, manual }]));

const unknown = (expected, reason, actual = '待确认') => ({ matches: null, expected, actual, reason });
const outcome = (matches, expected, actual, cards = [], reason) => ({ matches, expected, actual, cards, reason });
const item = card => card.collection === false && !card.note;
const category = card => card.l2 || null;
const variant = (id, color) => id && color ? JSON.stringify([id, color]) : null;

function collectionRepeat(cards, adjacent) {
  const expected = `同一刷${adjacent ? '连续' : '内'} 3 个清单的二级类目相同`;
  const candidates = cards.filter(card => card.collection !== false);
  const exact = group => group.every(card => card.collection && category(card) && category(card) === category(group[0]));
  const possible = group => new Set(group.filter(card => card.collection).map(category).filter(Boolean)).size <= 1
    && group.every(card => card.collection !== false);
  const groups = adjacent ? cards.map((_, index) => cards.slice(index, index + 3))
    .filter(group => group.length === 3 && group[2].slot - group[0].slot === 2) : [];
  const byCategory = Map.groupBy(candidates.filter(card => card.collection && category(card)), category);
  const hit = adjacent ? groups.find(exact) : [...byCategory.values()].find(group => group.length >= 3);
  if (hit) return outcome(true, expected, `${hit.length} 个清单同属「${hit[0].l2}」。`, hit);
  const uncertain = adjacent ? groups.some(possible)
    : Math.max(0, ...[...byCategory.values()].map(group => group.length)) +
      candidates.filter(card => !card.collection || !category(card)).length >= 3;
  return outcome(uncertain ? null : false, expected, `已读取 ${candidates.filter(card => card.collection).length} 个清单。`, [],
    uncertain ? '部分清单类型或类目无法确认。' : undefined);
}

function brandDiversity(cards, ordered) {
  const expected = '同一品牌占该刷实际坑位的比例超过 80%';
  if (!ordered) return unknown(expected, '本刷坑位未确认完整。');
  const brands = Map.groupBy(cards.filter(card => card.brand), card => card.brand);
  const top = [...brands.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  const over = count => count * 5 > cards.length * 4;
  const actual = top.length ? `「${top[0].brand}」占 ${top.length}/${cards.length} 坑；空品牌忽略。` : '无已知品牌触发集中问题；空品牌忽略。';
  return outcome(over(top.length), expected, actual, over(top.length) ? top : []);
}

function categoryDiversity(cards, ordered) {
  const expected = '单刷一级类目少于 2 个，或二级类目少于 3 个';
  if (!ordered) return unknown(expected, '本刷坑位未确认完整。');
  const candidates = cards.filter(card => !card.note);
  if (!candidates.length) return outcome(false, expected, '本刷没有参与类目统计的卡片。');
  const groups = new Set(candidates.map(card => card.categoryGroup).filter(Boolean));
  const leaves = new Set(candidates.map(card => card.l2).filter(Boolean));
  const actual = `已读取 ${groups.size} 个一级类目、${leaves.size} 个二级类目；缺失类目忽略，不记存疑。`;
  const matches = (groups.size > 0 && groups.size < 2) || (leaves.size > 0 && leaves.size < 3);
  return outcome(matches, expected, actual, matches ? candidates : []);
}

function externalPrice(cards) {
  const expected = '人民币外展价等于 0.1 元或 10,000,000 元';
  const goods = cards.filter(item);
  const hits = goods.filter(card => card.price && [0.1, 10_000_000].includes(Number(card.price.replaceAll(',', ''))));
  if (hits.length) return outcome(true, expected, `${hits.length} 个商品坑位的外展价命中。`, hits);
  if (goods.some(card => !card.price) || cards.some(card => card.collection == null)) {
    return unknown(expected, '部分商品外展价或卡片类型无法确认。');
  }
  return outcome(false, expected, `核对了 ${goods.length} 个商品坑位的外展价。`);
}

function orderedVariants(request, orders, offset, readTime) {
  const expected = '单刷至少 3 个商品配色在请求前 30 天有有效订单';
  if (!orders) return unknown(expected, '订单视图未取得可确认归属的结果。');
  const start = request.time - 30 * 86400000;
  const matched = new Set();
  let uncertain = false;
  for (const order of orders.rows) {
    const key = variant(order.id, order.color);
    const time = readTime(order.time, offset, orders.timeFormat);
    if (Number.isFinite(time) && (time < start || time >= request.time) || order.valid === false) continue;
    if (key && Number.isFinite(time) && order.valid === true) matched.add(key);
    else uncertain = true;
  }
  const hits = new Map();
  let missingVariant = false;
  for (const card of request.cards) {
    if (card.collection == null) missingVariant = true;
    if (!item(card)) continue;
    const key = variant(card.id, card.color);
    if (!key) missingVariant = true;
    if (matched.has(key)) hits.set(key, card);
  }
  const actual = `已确认 ${hits.size} 个配色有有效订单。`;
  if (hits.size >= 3) return outcome(true, expected, actual, [...hits.values()]);
  if (!orders.complete || orders.start > start || orders.end < request.time) {
    return unknown(expected, '订单结果未确认覆盖该刷请求前 30 天。', actual);
  }
  if (uncertain || missingVariant) return unknown(expected, '部分订单的支付、取消、退款或商品配色信息无法核实。', actual);
  return outcome(false, expected, actual);
}

export function evaluateQaxRule(rule, data, orders, offset, readTime, requestEvidence) {
  const spec = qaxRules[rule.id];
  if (spec.reason) return { ...unknown(spec.name, spec.reason), ...(spec.manual && { status: '未执行' }) };
  const results = data.groups.map(request => {
    const { cards, ordered } = request;
    let result;
    switch (rule.id) {
      case '08': result = orderedVariants(request, orders, offset, readTime); break;
      case '11': result = collectionRepeat(cards, true); break;
      case '12': result = collectionRepeat(cards, false); break;
      case '13': result = brandDiversity(cards, ordered); break;
      case '14': result = categoryDiversity(cards, ordered); break;
      case '20': result = externalPrice(cards); break;
    }
    return { request, ...result };
  });
  const hits = results.filter(result => result.matches === true);
  const reasons = new Set(results.map(result => result.reason).filter(Boolean));
  if (!data.complete) reasons.add('前两刷坑位范围未确认完整。');
  const matches = hits.length ? true : reasons.size ? null : false;
  return { matches, expected: results[0]?.expected ?? rule.name,
    actual: results.map(result => `第 ${result.request.number} 刷 ${result.actual}`).join(' '),
    reason: [...reasons].join(' ') || undefined,
    evidenceSections: hits.map(({ request, cards }) => requestEvidence(request, card => [
      ['标题', card.label], ...(rule.id === '14' ? [['一级类目', card.categoryGroup]] : []),
      ['二级类目', card.l2], ['品牌', card.brand],
      ['外展价', card.price], ['配色 ID', card.color]
    ].filter(([, value]) => value), cards)) };
}
