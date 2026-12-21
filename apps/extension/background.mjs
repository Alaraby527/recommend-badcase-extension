import { pageKey, sitePattern } from './review.mjs';
import { validateConfig } from './config.mjs';
import { bindQueryControls } from './bind.mjs';
import { qaxConfig, qaxTarget } from './qax.mjs';

const scriptId = 'badcase-panel';
let pending = Promise.resolve();

function queue(operation) {
  const result = pending.then(operation);
  pending = result.catch(() => {});
  return result;
}

async function configFromStorage() {
  return (await chrome.storage.local.get('reviewConfig')).reviewConfig;
}

async function register(pattern) {
  const [existing] = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
  if (pattern) {
    const script = { id: scriptId, matches: [pattern], js: ['content.js'], runAt: 'document_idle' };
    if (existing) await chrome.scripting.updateContentScripts([script]);
    else await chrome.scripting.registerContentScripts([script]);
  } else if (existing) {
    await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
  }
}

async function authorizedPattern(config) {
  if (!config) return null;
  const pattern = sitePattern(config.target);
  return await chrome.permissions.contains({ origins: [pattern] }) ? pattern : null;
}

async function notifyTabs(pattern, type) {
  if (!pattern) return;
  const tabs = await chrome.tabs.query({ url: pattern });
  await Promise.allSettled(tabs.map(({ id }) => {
    if (type === 'refresh') {
      return chrome.scripting.executeScript({ target: { tabId: id }, files: ['content.js'] });
    }
    return chrome.tabs.sendMessage(id, { type: 'reload-target' }, { frameId: 0 });
  }));
}

async function saveConfig(input) {
  const config = validateConfig(input);
  const pattern = await authorizedPattern(config);
  if (!pattern) throw new Error('请先允许访问配置的目标站点。');
  const previous = await configFromStorage();
  const previousPattern = await authorizedPattern(previous);
  await register(pattern);
  try {
    await chrome.storage.local.set({ reviewConfig: config });
  } catch (error) {
    await register(previousPattern);
    throw error;
  }
  if (previousPattern && previousPattern !== pattern) {
    await notifyTabs(previousPattern, 'reset');
    await chrome.permissions.remove({ origins: [previousPattern] });
  }
  await notifyTabs(pattern, 'refresh');
}

async function getTarget(sender) {
  if (!sender.tab?.id || sender.frameId !== 0) return null;
  const config = await configFromStorage();
  const pattern = await authorizedPattern(config);
  if (!pattern || sitePattern(sender.url) !== pattern) return null;
  return { target: config.target, documentId: sender.documentId };
}

async function panelContext(sender, mountId, type) {
  if (!sender.tab?.id || !sender.frameId || pageKey(sender.url) !== chrome.runtime.getURL('panel.html')) {
    return null;
  }
  const config = await configFromStorage();
  if (!await authorizedPattern(config) || pageKey(sender.tab.url) !== config.target) return null;
  const documentId = await chrome.tabs.sendMessage(
    sender.tab.id, { type, mountId }, { frameId: 0 }
  ).catch(() => null);
  return documentId ? { tabId: sender.tab.id, documentId } : null;
}

function bindingDraft({ target, selections }, previous) {
  const { id, start, end, query, footStart, footEnd, expandFootprint, footprintQuery } = selections;
  const defaults = target === qaxTarget ? qaxConfig(previous) : previous;
  const selectedCalendar = key => selections[key + 'Calendar']?.calendar;
  const calendars = Object.fromEntries(['start', 'end', 'footStart', 'footEnd']
    .filter(selectedCalendar).map(key => [key, selectedCalendar(key)]));
  const format = selection => selection.type === 'datetime-local' ? 'local'
    : selection.placeholder?.includes('时间') ? 'datetime-text' : 'date';
  const existing = defaults?.target === target ? defaults : null;
  const footprint = footStart && footEnd ? { start: footStart.selector, end: footEnd.selector,
    format: existing?.workflow?.footprint?.format ?? format(footStart) } : existing?.workflow?.footprint;
  const automatic = footprintQuery && footStart && footEnd ? { ...existing?.workflow?.automatic,
    ...(expandFootprint && { expandFootprint: expandFootprint.selector }), footprintQuery: footprintQuery.selector,
    calendars: { ...existing?.workflow?.automatic?.calendars, ...calendars } } : existing?.workflow?.automatic;
  return { schemaVersion: 2, version: '本地配置', offset: '+08:00', regions: [],
    rules: [], options: { assessments: [], details: [] }, ...existing, target,
    filters: { id: id.selector, start: start.selector, end: end.selector },
    filterFormat: existing?.filterFormat ?? format(start),
    workflow: { ...existing?.workflow, query: query.selector, ...(footprint && { footprint }), ...(automatic && { automatic }) }
  };
}

async function bindControls(tabId) {
  const bindingId = 'binding:' + crypto.randomUUID();
  await chrome.storage.session.set({ [bindingId]: tabId });
  try {
    await chrome.scripting.executeScript({ target: { tabId }, func: bindQueryControls, args: [bindingId] });
  } catch (error) {
    await chrome.storage.session.remove(bindingId);
    throw error;
  }
}

async function saveBinding(message, sender) {
  if (!sender.tab?.id || sender.frameId !== 0 || typeof message.bindingId !== 'string' ||
      !message.bindingId.startsWith('binding:')) return;
  const { binding, bindingId } = message;
  const pending = await chrome.storage.session.get(bindingId);
  if (pending[bindingId] !== sender.tab.id) return;
  await chrome.storage.session.remove(bindingId);
  if (!binding || pageKey(sender.url) !== binding.target) return;
  const previous = await configFromStorage();
  const draft = binding.auto && binding.target === qaxTarget ? qaxConfig(previous) : bindingDraft(binding, previous);
  await chrome.storage.session.set({ bindingDraft: draft });
  await chrome.runtime.openOptionsPage();
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  let operation;
  switch (message.type) {
    case 'bind-query-controls':
      if (pageKey(sender.url) !== chrome.runtime.getURL('popup.html')) return;
      operation = bindControls(message.tabId);
      break;
    case 'query-controls-bound':
      operation = queue(() => saveBinding(message, sender));
      break;
    case 'save-config':
      if (pageKey(sender.url) !== chrome.runtime.getURL('options.html')) return;
      operation = queue(() => saveConfig(message.config));
      break;
    case 'configured-target':
      operation = getTarget(sender);
      break;
    case 'panel-context':
    case 'collapse-panel':
      operation = panelContext(sender, message.mountId, message.type);
      break;
    default:
      return;
  }
  operation.then(value => respond({ value }), error => respond({ error: error.message }));
  return true;
});

async function reconcile() {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  let config = await configFromStorage();
  if (config?.target === qaxTarget && qaxConfig(config) !== config) {
    config = validateConfig(qaxConfig(config));
    await chrome.storage.local.set({ reviewConfig: config });
  }
  const pattern = await authorizedPattern(config);
  await register(pattern);
  await notifyTabs(pattern, 'refresh');
}

chrome.runtime.onInstalled.addListener(() => queue(reconcile).catch(() => {}));
chrome.runtime.onStartup.addListener(() => queue(reconcile).catch(() => {}));
chrome.permissions.onRemoved.addListener(({ origins }) => {
  if (!origins?.length) return;
  queue(async () => {
    const config = await configFromStorage();
    const pattern = await authorizedPattern(config);
    await register(pattern);
    if (config && !pattern) {
      // A running content script can still remove its UI after Chrome revokes access.
      const tabs = await chrome.tabs.query({});
      await Promise.allSettled(tabs.map(({ id }) =>
        chrome.tabs.sendMessage(id, { type: 'reload-target' }, { frameId: 0 })
      ));
    }
  }).catch(() => {});
});
