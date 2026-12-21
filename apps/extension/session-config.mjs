import { qaxRules } from './qax-rules.mjs';

export function validateSession(input, regions, qax = false) {
  if (input == null) return undefined;
  function requireValue(condition, label) {
    if (!condition) throw new Error('会话配置无效。请核对' + label + '。');
  }
  function field(area, key, optional = false) {
    const name = area?.[key];
    requireValue((optional && name == null) || Object.hasOwn(area.region.fields, name), key + '字段');
    return name;
  }
  function area(mapping, groupRequired) {
    const region = regions.find(item => item.id === mapping?.region);
    requireValue(region?.rowTime && (!groupRequired || region.group) && (region.revision || region.manualReceipt || region.contentReceipt), '结果区、时间及查询批次');
    return { ...mapping, region };
  }
  const cards = area(input.cards, true);
  const events = input.events == null ? undefined : area(input.events, false);
  const types = ['similarityOrRate', 'repeatedSlots', 'interest', ...(qax ? ['qaxRule'] : [])];
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const ratio = value => finite(value) && value >= 0 && value <= 1;
  const count = value => Number.isSafeInteger(value) && value >= 1;
  const positive = value => finite(value) && value > 0;
  const text = value => typeof value === 'string' && value.trim() !== '';
  requireValue(Array.isArray(input.rules) && input.rules.length > 0, '规则列表');
  const rules = input.rules.map(rule => {
    requireValue(text(rule?.id) && text(rule.name) && text(rule.assessment) && types.includes(rule.type), '规则名称、编号及类型');
    const base = { id: rule.id, name: rule.name, assessment: rule.assessment, type: rule.type };
    if (rule.type === 'qaxRule') {
      requireValue(Object.hasOwn(qaxRules, rule.id), 'QAX 规则编号');
      return base;
    }
    if (rule.type === 'similarityOrRate') {
      requireValue(count(rule.window) && rule.window >= 2 && ratio(rule.rate) && positive(rule.minPv), rule.name + '的滑窗及曝光阈值');
      return { ...base, window: rule.window, rate: rule.rate, minPv: rule.minPv,
        includeCollections: rule.includeCollections === true };
    }
    if (rule.type === 'repeatedSlots') {
      requireValue(count(rule.slots) && positive(rule.minPv), rule.name + '的坑位及曝光阈值');
      return { ...base, slots: rule.slots, minPv: rule.minPv };
    }
    requireValue(events && count(rule.recentDays) && count(rule.requestCount) && ratio(rule.minShare) &&
      ratio(rule.newRatio) && ratio(rule.existingRatio), rule.name + '的窗口及占比');
    let screen;
    if (rule.screen != null) {
      const { historyDays, rollingDays, formationCount, activeCount, fallbackSlots } = rule.screen;
      requireValue([historyDays, rollingDays, formationCount, activeCount, fallbackSlots].every(count) &&
        historyDays >= rollingDays && historyDays >= rule.recentDays, rule.name + '的首屏参数');
      screen = { historyDays, rollingDays, formationCount, activeCount, fallbackSlots };
    }
    return { ...base, recentDays: rule.recentDays, requestCount: rule.requestCount, minShare: rule.minShare,
      newRatio: rule.newRatio, existingRatio: rule.existingRatio, ...(screen && { screen }) };
  });
  requireValue(new Set(rules.map(rule => rule.id)).size === rules.length, '规则编号');
  const exposure = rules.some(rule => ['similarityOrRate', 'repeatedSlots'].includes(rule.type));
  const interest = rules.some(rule => rule.type === 'interest');
  const screen = rules.some(rule => rule.screen);
  requireValue(!exposure || cards.pvAtRequest === true || cards.pvTime, '曝光统计截止时间');
  requireValue(!exposure || text(cards.collectionValue), '清单标记值');
  requireValue(cards.noteValue == null || (text(cards.noteValue) && cards.noteValue !== cards.collectionValue), '笔记标记值');
  let eventMapping;
  if (events) {
    requireValue(events.weights && !Array.isArray(events.weights) && Object.keys(events.weights).length > 0 &&
      Object.entries(events.weights).every(([key, value]) => text(key) && positive(value)), '行为权重');
    if (interest) requireValue(events.region.coverageStart || events.region.coverageFromFilter, '足迹历史覆盖起点');
    eventMapping = { region: events.region.id, action: field(events, 'action'), l1: field(events, 'l1', !screen),
      l2: field(events, 'l2', !interest), weights: events.weights };
  }
  return { cards: {
    region: cards.region.id, slot: field(cards, 'slot', cards.slotByGroup === true), slotByGroup: cards.slotByGroup === true,
    pv: field(cards, 'pv', !exposure), color: field(cards, 'color', !exposure),
    pvTime: field(cards, 'pvTime', true), pvAtRequest: cards.pvAtRequest === true,
    kind: field(cards, 'kind', !exposure), collectionValue: cards.collectionValue, noteValue: cards.noteValue,
    l1: field(cards, 'l1', !screen), l2: field(cards, 'l2', !interest),
    screen: field(cards, 'screen', true), screenValue: cards.screenValue ?? '1',
    label: field(cards, 'label', true), recallSource: field(cards, 'recallSource', true),
    brand: field(cards, 'brand', true), price: field(cards, 'price', true),
    interestCategory: field(cards, 'interestCategory', true)
  }, ...(eventMapping && { events: eventMapping }), rules };
}
