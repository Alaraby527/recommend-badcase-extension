import assert from 'node:assert/strict';
import test from 'node:test';
import { runContextTool, weatherOrigin } from '../apps/extension/context-tools.mjs';
const evidence = { region: '虚构市', brushes: [{ brush: 1, date: '2026-12-08', cards: [{ rules: ['15'] }] }] };

test('calendar and weather tools are restricted to existing scope and validated source facts', async () => {
  const date = await runContextTool('get_calendar', { brush: 1 }, evidence, {});
  assert.equal(date.weekday, '星期二');
  await assert.rejects(runContextTool('get_weather', { brush: 1, region: '外部输入' }, evidence, {}), /本批/);
  assert.equal((await runContextTool('get_weather', { brush: 1 }, evidence, {})).available, false);
  assert.throws(() => weatherOrigin('http://localhost/weather'), /HTTPS/);
  const options = { weatherEndpoint: 'https://weather.example.invalid/lookup', weatherApiKey: 'fictional' };
  const send = async (url, request) => {
    assert.equal(url, options.weatherEndpoint);
    assert.deepEqual(JSON.parse(request.body), { region: '虚构市', date: '2026-12-08' });
    return { ok: true, json: async () => ({ available: true, region: '虚构市', date: '2026-12-08', minimumC: 1, maximumC: 10, source: '虚构气象样本' }) };
  };
  assert.equal((await runContextTool('get_weather', { brush: 1 }, evidence, options, undefined, send)).maximumC, 10);
  const invalid = async () => ({ ok: true, json: async () => ({ available: true, region: '另一城市', date: '2026-12-09', minimumC: 1, maximumC: 10 }) });
  assert.equal((await runContextTool('get_weather', { brush: 1 }, evidence, options, undefined, invalid)).available, false);
});
