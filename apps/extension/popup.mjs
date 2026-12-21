document.getElementById('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
document.getElementById('bind').addEventListener('click', async () => {
  const message = document.getElementById('message');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !/^https?:/.test(tab.url ?? '')) throw new Error('请先打开需要绑定的网页。');
    const response = await chrome.runtime.sendMessage({ type: 'bind-query-controls', tabId: tab.id });
    if (response?.error) throw new Error(response.error);
    window.close();
  } catch (error) {
    message.textContent = error.message;
  }
});
