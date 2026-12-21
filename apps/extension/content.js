(() => {
  if (globalThis.badcasePanelRefresh) {
    globalThis.badcasePanelRefresh();
    return;
  }

  let route;
  let mounted;
  let revision = 0;

  function removePanel() {
    mounted?.host.remove();
    mounted = undefined;
    globalThis.badcaseReviewStop?.();
    globalThis.badcaseWorkflowStop?.();
  }

  function mountPanel() {
    const mountId = crypto.randomUUID();
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'closed' });
    const styles = new CSSStyleSheet();
    styles.replaceSync(`
      :host { all: initial !important; position: fixed !important; top: 0 !important;
        right: 0 !important; bottom: 0 !important; z-index: 2147483647 !important;
        pointer-events: none !important; }
      iframe { display: block; pointer-events: auto; width: min(320px, 80vw);
        height: 100%; border: 0; background: #f2f5fa; box-shadow: -4px 0 20px #19283f26; }
      button { position: absolute; pointer-events: auto; top: min(40vh, 240px); right: 0;
        color: white; background: #1b4b8e; border: 0; border-radius: 8px 0 0 8px;
        padding: 10px 7px; font: 650 14px/1.2 system-ui, sans-serif;
        writing-mode: vertical-rl; cursor: pointer; }
      button:focus-visible { outline: 2px solid #2062bd; outline-offset: -3px; }
      [hidden] { display: none; }
    `);
    shadow.adoptedStyleSheets = [styles];

    const frame = document.createElement('iframe');
    frame.title = '推荐 Badcase 审核面板';
    frame.src = chrome.runtime.getURL('panel.html') + '#' + mountId;
    const expand = document.createElement('button');
    expand.type = 'button';
    expand.textContent = '展开审核面板';
    expand.setAttribute('aria-label', expand.textContent);
    expand.hidden = true;
    expand.addEventListener('click', () => {
      frame.hidden = false;
      expand.hidden = true;
      frame.focus();
    });

    shadow.append(frame, expand);
    mounted = { host, frame, expand, mountId };
    document.documentElement.append(host);
  }

  function syncRoute() {
    if (route?.target === location.origin + location.pathname) {
      if (!mounted) mountPanel();
    } else if (mounted) {
      removePanel();
    }
  }

  async function refreshConfig() {
    const current = ++revision;
    const response = await chrome.runtime.sendMessage({ type: 'configured-target' }).catch(() => null);
    if (current !== revision) return;
    route = response?.value;
    syncRoute();
  }

  globalThis.badcasePanelRefresh = refreshConfig;
  globalThis.badcaseSetImageCapture = capture => {
    if (mounted) mounted.frame.style.visibility = capture ? 'hidden' : '';
  };
  globalThis.badcaseSetPanelPassthrough = enabled => {
    if (!mounted) return;
    mounted.frame.style.pointerEvents = enabled ? 'none' : '';
    mounted.expand.style.pointerEvents = enabled ? 'none' : '';
  };
  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message.type === 'reload-target') {
      refreshConfig();
      return;
    }
    if (!mounted || message.mountId !== mounted.mountId ||
        route?.target !== location.origin + location.pathname) return;
    if (message.type === 'collapse-panel') {
      mounted.frame.hidden = true;
      mounted.expand.hidden = false;
      mounted.expand.focus();
    } else if (message.type !== 'panel-context') {
      return;
    }
    respond(route.documentId);
  });

  navigation.addEventListener('currententrychange', syncRoute);
  window.addEventListener('pagehide', () => {
    revision++;
    route = undefined;
    removePanel();
  });
  window.addEventListener('pageshow', refreshConfig);
  refreshConfig();
})();
