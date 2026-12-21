import { weatherOrigin } from './context-tools.mjs';
import { sitePattern } from './review.mjs';
import { validateConfig } from './config.mjs';
import { assertModelPermission, loadModelSettings, modelEndpoint as normalizeEndpoint,
  modelOrigin, modelSettings, modelSettingsKey, testModel } from './model.mjs';

const editor = document.getElementById('config');
const message = document.getElementById('settings-message');
const save = document.getElementById('save');
save.addEventListener('click', async () => {
  save.disabled = editor.readOnly = true;
  try {
    let input;
    try {
      input = JSON.parse(editor.value);
    } catch {
      throw new Error('配置 JSON 格式无效。');
    }
    const config = validateConfig(input, selector => document.querySelector(selector));
    const granted = await chrome.permissions.request({ origins: [sitePattern(config.target)] });
    if (!granted) throw new Error('站点未授权。仍使用此前保存的配置。');
    const response = await chrome.runtime.sendMessage({ type: 'save-config', config });
    if (response.error) throw new Error(response.error);
    await chrome.storage.session.remove('bindingDraft');
    editor.value = JSON.stringify(config, null, 2);
    message.textContent = '配置已保存。进入目标页即可开始审核。';
  } catch (error) {
    message.textContent = error.message;
  } finally {
    save.disabled = editor.readOnly = false;
  }
});

try {
  async function loadDraft(draft) {
    if (!draft) return;
    editor.value = JSON.stringify(draft, null, 2);
    message.textContent = '已记录页面控件。请保存并授权站点。';
  }
  const [{ reviewConfig }, { bindingDraft }] = await Promise.all([
    chrome.storage.local.get('reviewConfig'), chrome.storage.session.get('bindingDraft')
  ]);
  if (bindingDraft) await loadDraft(bindingDraft);
  else if (reviewConfig) {
    const config = validateConfig(reviewConfig, undefined, { allowRetiredMappings: true });
    editor.value = JSON.stringify(config, null, 2);
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.bindingDraft?.newValue) loadDraft(changes.bindingDraft.newValue);
  });
} catch {
  message.textContent = '读取本地配置失败，请重新打开设置。';
} finally {
  save.disabled = false;
}

const modelEndpoint = document.getElementById('model-endpoint');
const modelName = document.getElementById('model-name');
const modelKey = document.getElementById('model-key');
const modelConfidence = document.getElementById('model-confidence');
const weatherEndpoint = document.getElementById('weather-endpoint');
const weatherKey = document.getElementById('weather-key');
const modelMessage = document.getElementById('model-message');
const saveModel = document.getElementById('save-model');
const testConnection = document.getElementById('test-model');
const clearModel = document.getElementById('clear-model');
let savedModel;

function showModelSettings(settings) {
  savedModel = settings;
  modelEndpoint.value = settings?.endpoint ?? '';
  modelName.value = settings?.model ?? '';
  modelKey.value = '';
  modelKey.placeholder = settings?.apiKey ? '已保存密钥' : '';
  modelConfidence.value = settings?.confidenceThreshold ?? 90;
  weatherEndpoint.value = settings?.weatherEndpoint ?? '';
  weatherKey.value = '';
  weatherKey.placeholder = settings?.weatherApiKey ? '已保存密钥，留空沿用同一接口密钥' : '';
}

async function modelAction(operation) {
  for (const control of [saveModel, testConnection, clearModel, modelEndpoint, modelName, modelKey, modelConfidence, weatherEndpoint, weatherKey]) control.disabled = true;
  try {
    modelMessage.textContent = await operation();
  } catch (error) {
    modelMessage.textContent = error.message;
  } finally {
    for (const control of [saveModel, modelEndpoint, modelName, modelKey, modelConfidence, weatherEndpoint, weatherKey]) control.disabled = false;
    testConnection.disabled = clearModel.disabled = !savedModel;
  }
}

saveModel.addEventListener('click', () => modelAction(async () => {
  const input = { endpoint: modelEndpoint.value, model: modelName.value, apiKey: modelKey.value,
    confidenceThreshold: modelConfidence.valueAsNumber, weatherEndpoint: weatherEndpoint.value.trim(), weatherApiKey: weatherKey.value.trim() };
  if (!input.weatherApiKey && input.weatherEndpoint && input.weatherEndpoint === savedModel?.weatherEndpoint) input.weatherApiKey = savedModel.weatherApiKey;
  if (!input.apiKey && savedModel?.apiKey && normalizeEndpoint(input.endpoint).href === savedModel.endpoint) {
    input.apiKey = savedModel.apiKey;
  }
  const settings = modelSettings(input);
  const granted = await chrome.permissions.request({ origins: [modelOrigin(settings.endpoint), ...(settings.weatherEndpoint ? [weatherOrigin(settings.weatherEndpoint)] : [])] });
  if (!granted) throw new Error('请允许访问模型 API 站点。');
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  await chrome.storage.local.set({ [modelSettingsKey]: settings });
  showModelSettings(settings);
  return '模型 API 设置已保存。';
}));

testConnection.addEventListener('click', () => modelAction(async () => {
  modelMessage.textContent = '正在用已保存的设置测试连接…';
  await assertModelPermission(savedModel);
  await testModel(savedModel);
  return '连接成功，模型已返回测试结果。';
}));

clearModel.addEventListener('click', () => modelAction(async () => {
  await chrome.storage.local.remove(modelSettingsKey);
  showModelSettings(null);
  return '模型 API 设置已清除。';
}));

await modelAction(async () => {
  showModelSettings(await loadModelSettings());
  return savedModel ? '已配置模型 API。' : '请填写模型服务连接信息。';
});
