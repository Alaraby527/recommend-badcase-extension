import { qaxRules } from './qax-rules.mjs';

export const qaxTarget = 'https://qax.shizhi-inc.com/Recommend/NewSession';
export const antPopup = '.ant-picker-dropdown:has(.ant-picker-date-panel)';
const category = (prefix = '') => ({
  l1: { selector: ':scope', extract: prefix + '类目\\s*[:：]\\s*([^()（）,，]+?)\\s*[（(]' },
  l2: { selector: ':scope', extract: prefix + '类目\\s*[:：][^()（）,，]*[（(](?:[^()（）,，]*[）)]\\s*(?=[^()（）,，]+[）)]))?\\s*([^()（）,，]+?)\\s*[）)]' }
});

const cardRegion = '.container1 > .ant-card';
const heading = ':scope > div:first-child';
const time = '(\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2})';
const footprint = '.ant-card-small:has(input[placeholder="开始时间"]):has(input[placeholder="结束时间"])';
const antCalendar = { type: 'ant-range', popup: antPopup, directInput: true };
const calendars = Object.fromEntries(['start', 'end', 'footStart', 'footEnd'].map(key => [key, antCalendar]));
const diversityRules = { '07': '用户已看过配色', '10': '商品体感重复' };
const cardKind = { selector: ':scope', extract: '(清单ID|笔记ID|商品ID)(?:】|\\s*[:：])' };
const cardCategory = '【基础信息】\\s*类目\\s*[:：][^()（）,，]*[（(]';
const leafCategory = '[^()（）,，\\s][^()（）,，]*?';
const categoryEnd = '\\s*[）)]?\\s*(?=[,，]|$)';
const exposureField = { selector: ':scope', extract: '近\\s*30\\s*天\\s*配色\\s*的?\\s*曝光\\s*[pP][vV]\\s*[:：]\\s*([0-9][0-9,，]*)' };
const cardFields = {
  ...category('【基础信息】\\s*'),
  l2: { selector: ':scope', extract: cardCategory + `(?:[^()（）,，]+[）)]\\s*(?=${leafCategory}))?\\s*(${leafCategory})` + categoryEnd },
  interestCategory: { selector: ':scope', extract: cardCategory + `\\s*(${leafCategory})\\s*[）)]\\s*${leafCategory}` + categoryEnd },
  brand: { selector: ':scope', extract: '【基础信息】\\s*类目[^,，]*[,，]\\s*品牌\\s*[:：]\\s*([^,，()（）]+)' },
  price: { selector: ':scope', extract: '^.*?([¥￥]\\s*[0-9][0-9,]*(?:\\.[0-9]+)?)\\s*(?:(?:[0-9.]+[万千]?人付款)|【召回】)' }
};
const mergeRules = rules => [...rules, ...Object.values(qaxRules).filter(rule =>
  !rules.some(existing => existing.id === rule.id))];

export function qaxConfig(previous = {}) {
  const existing = previous.target === qaxTarget ? previous : {};
  const rules = existing.session?.rules;
  const outdatedAssessment = rule => rule.assessment === '相关性问题' && diversityRules[rule.id] === rule.name;
  const sessionRules = rules?.some(rule => outdatedAssessment(rule) ||
      (rule.type === 'interest' && !(Number(rule.requestCount) >= 2))) ? rules.map(rule => ({
    ...rule,
    ...(outdatedAssessment(rule) && { assessment: '多样性' }),
    ...(rule.type === 'interest' && !(Number(rule.requestCount) >= 2) && { requestCount: 2 })
  })) : rules;
  const automatic = existing.workflow?.automatic;
  if (automatic?.adapter === 'qax' && automatic.calendars?.start?.directInput) {
    const cards = existing.session?.cards;
    if (cards && sessionRules?.length) {
      const merged = mergeRules(sessionRules);
      const savedFields = existing.regions.find(region => region.id === cards.region)?.fields;
      if (automatic.image && sessionRules === rules && cards.noteValue &&
          cards.brand && cards.price && cards.interestCategory && merged.length === rules.length &&
          savedFields?.pv?.extract === exposureField.extract && savedFields?.l2?.extract === cardFields.l2.extract &&
          savedFields?.interestCategory?.extract === cardFields.interestCategory.extract) return existing;
      return { ...existing, workflow: { ...existing.workflow, automatic: { ...automatic, image: automatic.image ?? 'img' } },
        regions: existing.regions.map(region => region.id === cards.region
          ? { ...region, fields: { ...region.fields, [cards.kind]: cardKind, [cards.pv]: exposureField, ...cardFields } } : region),
        session: { ...existing.session, cards: { ...cards, noteValue: cards.noteValue ?? '笔记ID',
          brand: 'brand', price: 'price', interestCategory: 'interestCategory' }, rules: merged } };
    }
  }
  const previousCards = existing.regions?.find(region => region.id === 'cards');
  const previousFootprint = existing.regions?.find(region => region.id === 'footprint');
  const controls = existing.workflow ?? {};
  return {
    schemaVersion: 2, target: qaxTarget, version: existing.version ?? 'QAX 本机配置', offset: '+08:00',
    filters: {
      id: 'input[placeholder="请输入手机设备号"]', start: 'input[placeholder="Start date"]',
      end: 'input[placeholder="End date"]'
    },
    filterFormat: 'date',
    workflow: {
      query: controls.query ?? 'button:has(.anticon-sync)',
      footprint: {
        start: 'input[placeholder="开始时间"]', end: 'input[placeholder="结束时间"]', format: 'datetime-text'
      },
      automatic: { adapter: 'qax', footprintQuery: footprint + ' button.ant-btn-primary:not(.ant-btn-loading)',
        image: automatic?.image ?? 'img', trustedClicks: true, calendars }
    },
    regions: [
      {
        ...previousCards, id: 'cards', label: 'QAX 推荐结果', region: cardRegion,
        ready: ':has(.main-body-app-col)', rows: '.main-body-app-col',
        product: ':scope', productExtract: '商品ID\\s*[:：]\\s*(\\d+)',
        group: { selector: cardRegion + ' > .ant-card-body > div:has(.main-body-app-col)', heading,
          extract: '请求ID\\s*[:：]\\s*(\\S+)', merge: true },
        rowTime: { selector: heading, format: 'datetime-text', fromGroup: true, extract: time },
        fields: {
          ...previousCards?.fields,
          color: { selector: ':scope', extract: '配色ID\\s*[:：]\\s*(\\d+)' },
          kind: cardKind,
          label: { selector: '.goods_name_one' },
          pv: exposureField,
          ...cardFields,
          recallSource: { selector: ':scope', extract: '(?:【召回】|(?:召回来源|召回源|召回通道|召回策略)\\s*[:：])\\s*([^【\\n]+)' }
        },
        manualReceipt: false, manualComplete: false, contentReceipt: true
      },
      {
        ...previousFootprint, id: 'footprint', label: 'QAX 用户足迹', region: footprint, ready: ':scope',
        rows: '.main-body-app-col > .ant-card', empty: ':has(.ant-empty)',
        loading: ':has(.ant-btn-loading, .ant-spin-spinning)',
        incomplete: ':has(.ant-pagination-next:not(.ant-pagination-disabled))',
        stage: 'footprint', product: ':scope', productExtract: '商品id\\s*[:：]\\s*(\\d+)',
        rowTime: { selector: ':scope', format: 'datetime-text', extract: time },
        fields: {
          ...previousFootprint?.fields,
          action: previousFootprint?.fields.action ?? { selector: ':scope', extract: '行为\\s*[:：]\\s*([a-zA-Z_]+)',
            textValues: [{ pattern: '搜索词\\s*[:：]', value: 'search' }] },
          ...category()
        },
        coverageFromFilter: true, manualReceipt: false, manualComplete: false, contentReceipt: true
      }
    ],
    options: existing.options ?? { assessments: [], details: [] },
    rules: existing.rules ?? [],
    session: {
      cards: { region: 'cards', slotByGroup: true, pv: 'pv', color: 'color', pvAtRequest: true,
        kind: 'kind', collectionValue: '清单ID', noteValue: '笔记ID',
        l1: 'l1', l2: 'l2', label: 'label', recallSource: 'recallSource', brand: 'brand', price: 'price',
        interestCategory: 'interestCategory' },
      events: existing.session?.events ?? { region: 'footprint', action: 'action', l1: 'l1', l2: 'l2',
        weights: { clk: 1, collect: 1, fav: 1, go: 1, buy: 1, purchase: 1, order: 1, queryClk: 1, search: 3 } },
      rules: mergeRules(sessionRules ?? [
        { id: '10', name: '商品体感重复', assessment: '多样性', type: 'similarityOrRate',
          window: 4, rate: 0.5, minPv: 2 },
        { id: '07', name: '用户已看过配色', assessment: '多样性', type: 'repeatedSlots', slots: 5, minPv: 2 },
        { id: '03', name: '近期强兴趣承接不足', assessment: '时效性', type: 'interest',
          recentDays: 14, requestCount: 2, minShare: 0.2, newRatio: 0.15, existingRatio: 0.2,
          screen: { historyDays: 30, rollingDays: 7, formationCount: 3, activeCount: 2, fallbackSlots: 10 } }
      ])
    }
  };
}
