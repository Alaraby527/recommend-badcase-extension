export function weatherOrigin(endpoint) {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('天气接口须为不含账号、查询参数或片段的 HTTPS 地址。');
  return url.origin + '/*';
}

export const contextToolDefinitions = ['get_calendar', 'get_weather'].map(name => ({ type: 'function', function: {
  name, description: name === 'get_calendar' ? '查询本次指定刷次的推荐日期、公历星期和中国农历；不提供法定调休或活动期限。'
    : '查询本次指定刷次已有地区在推荐日的天气。只用已提供地区日期；缺配置、地区歧义或失败返回缺口。',
  parameters: { type: 'object', properties: { brush: { type: 'integer' } }, required: ['brush'], additionalProperties: false }
} }));

export async function runContextTool(name, args, evidence, settings, signal, send = fetch) {
  const brush = evidence.brushes.find(item => item.brush === args?.brush);
  if (!brush || !brush.cards.some(card => card.rules.some(rule => ['15', '16'].includes(rule))) ||
      Object.keys(args).some(key => key !== 'brush')) throw new Error('工具只能查询本批场景规则的刷次。');
  const date = brush.date;
  const day = new Date(date + 'T12:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) {
    return { available: false, reason: '推荐日期无效。' };
  }
  if (name === 'get_calendar') return { available: true, date,
    weekday: new Intl.DateTimeFormat('zh-CN', { weekday: 'long', timeZone: 'UTC' }).format(day),
    chineseCalendar: new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(day),
    source: '浏览器日期与中国农历计算', limitation: '不代表法定放假／调休安排，也不证明商品活动期限。' };
  if (name !== 'get_weather') throw new Error('未知查询工具。');
  if (!settings.weatherEndpoint) return { available: false, reason: '未配置天气查询接口；不能把实际气温当作已查询事实。' };
  if (!evidence.region || evidence.region.length > 80 || /[\d@/:]/.test(evidence.region)) return { available: false, reason: '未取得可用城市。' };
  const origin = weatherOrigin(settings.weatherEndpoint);
  if (typeof chrome !== 'undefined' && !await chrome.permissions.contains({ origins: [origin] })) {
    return { available: false, reason: '天气接口尚未授权，请在设置页保存并授权。' };
  }
  try {
    const response = await send(settings.weatherEndpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(settings.weatherApiKey && { Authorization: 'Bearer ' + settings.weatherApiKey }) },
      body: JSON.stringify({ region: evidence.region, date }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer'
    });
    if (!response.ok) throw new Error('天气查询失败');
    const result = await response.json();
    if (result.date !== date || result.region !== evidence.region || result.available !== true ||
        !Number.isFinite(result.minimumC) || !Number.isFinite(result.maximumC) || result.minimumC > result.maximumC ||
        result.minimumC < -100 || result.maximumC > 70 || typeof result.source !== 'string' || !result.source.trim() || result.source.length > 200) {
      throw new Error('天气返回缺少有效气温、来源或地区日期归属');
    }
    return { available: true, date, region: evidence.region, minimumC: result.minimumC, maximumC: result.maximumC,
      source: result.source, limitation: '仅证明接口返回的地区日期天气；不证明商品活动期限。' };
  } catch {
    signal?.throwIfAborted();
    return { available: false, reason: '天气接口未返回可核对的有效结果，请勿据此推测气温。' };
  }
}
