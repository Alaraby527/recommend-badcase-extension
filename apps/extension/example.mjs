export const exampleInput = {
  id: '00042',
  start: '2026-11-20T09:00',
  end: '2026-11-20T10:00'
};

const applied = { id: 'data-product', start: 'data-start', end: 'data-end' };
const product = '[data-field="product"]';
const status = {
  ready: '[data-ready]', loading: '[data-loading]', empty: '[data-empty]', complete: '[data-complete]',
  revision: 'data-batch', applied
};

export const exampleConfig = {
  schemaVersion: 2,
  version: '虚构样例 2',
  target: 'http://127.0.0.1:4174/index.html',
  offset: '+08:00',
  filters: { id: '#product', start: '#start', end: '#end' },
  regions: [
    {
      id: 'result', label: '演示商品', region: '#results', ...status,
      rows: 'tbody tr', product,
      fields: {
        metric: { selector: '[data-field="score"]' },
        flag: { selector: '[data-field="flag"]' },
        exception: { selector: '[data-field="exception"]' }
      }
    },
    {
      id: 'lists', label: '演示列表', region: '#lists', ...status,
      rows: 'tbody tr', product,
      group: { selector: '[data-demo-list]', key: 'data-demo-list' },
      fields: { color: { selector: '[data-field="color"]' } }
    }
  ],
  options: {
    assessments: ['模拟质量问题', '模拟列表问题'],
    details: ['演示分值达到上限', '演示列表颜色重复']
  },
  rules: [
    {
      id: 'MOCK-001', name: '演示分值过高', region: 'result', scope: 'item',
      condition: { op: 'range', field: 'metric', min: 80 },
      exception: { op: 'equals', field: 'exception', value: '演示校准' },
      evidence: ['metric'],
      assessment: '模拟质量问题', detail: '演示分值达到上限',
      description: '{{object}}的演示分值为 {{field.metric}}，触发 {{condition}}。'
    },
    {
      id: 'MOCK-002', name: '演示复核标记', region: 'result', scope: 'item',
      condition: { op: 'equals', field: 'flag', value: '复核' },
      assessment: '模拟质量问题', detail: '演示分值达到上限',
      description: '{{object}}的复核标记为 {{actual}}。'
    },
    {
      id: 'MOCK-003', name: '演示列表颜色重复', region: 'lists', scope: 'list',
      condition: { op: 'duplicate', field: 'color', min: 2 },
      assessment: '模拟列表问题', detail: '演示列表颜色重复',
      description: '{{object}}中发现颜色重复，实际为 {{actual}}。'
    }
  ]
};
