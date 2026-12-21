// Runs only after the reviewer starts binding in the active tab.
export function bindQueryControls(bindingId) {
  if (globalThis.badcaseBindingActive) return null;
  globalThis.badcaseBindingActive = true;
  {
    const target = location.origin + location.pathname;
    const fields = [
      ['id', '顶部用户或设备 ID'],
      ['start', '顶部开始日期'],
      ['startCalendar', '顶部开始日期日历弹层', 'calendar', 'start'],
      ['end', '顶部结束日期'],
      ['endCalendar', '顶部结束日期日历弹层', 'calendar', 'end'],
      ['query', '顶部「查询」按钮', 'button'],
      ['expandFootprint', '展开用户足迹的按钮', 'button'],
      ['footStart', '用户足迹开始日期'],
      ['footStartCalendar', '用户足迹开始日期日历弹层', 'calendar', 'footStart'],
      ['footEnd', '用户足迹结束日期'],
      ['footEndCalendar', '用户足迹结束日期日历弹层', 'calendar', 'footEnd'],
      ['footprintQuery', '用户足迹「搜索」按钮', 'button']
    ];
    const selections = {};
    let index = 0;
    let selecting = false;

    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      :host { position: fixed; right: 20px; bottom: 20px; z-index: 2147483647; width: min(350px, 90vw);
        background: white; color: #19283f; border: 1px solid #dce4ef; border-radius: 12px; padding: 16px;
        box-shadow: 0 4px 24px #19283f36; font: 14px/1.5 system-ui, sans-serif; }
      h2 { font-size: 16px; margin: 0; }
      p { margin: 8px 0; }
      button { font: inherit; border: 1px solid #1b4b8e; border-radius: 6px; color: #1b4b8e;
        background: white; padding: 5px 9px; margin: 3px 5px 0 0; cursor: pointer; }
    `);
    shadow.adoptedStyleSheets = [sheet];
    const title = document.createElement('h2');
    title.textContent = '绑定查询控件';
    const hint = document.createElement('p');
    hint.setAttribute('role', 'status');
    const choose = document.createElement('button');
    const previous = document.createElement('button');
    previous.textContent = '上一步';
    const cancel = document.createElement('button');
    cancel.textContent = '取消';
    const defer = document.createElement('button');
    defer.textContent = '只保存顶部控件';
    const skip = document.createElement('button');
    const detect = document.createElement('button');
    detect.textContent = '自动识别 QAX 控件';
    detect.hidden = location.hostname !== 'qax.shizhi-inc.com' || location.pathname !== '/Recommend/NewSession' ||
      !document.querySelector('input[placeholder="请输入手机设备号"]');
    shadow.append(title, hint, detect, choose, previous, skip, defer, cancel);
    document.documentElement.append(host);

    function update() {
      const [key, label, kind] = fields[index];
      hint.textContent = selecting ? '请在页面点击' + label + '。'
        : '下一项为' + label + '。' + (kind === 'calendar' ? '请先在页面打开对应日历。'
          : '可先展开所需的页面区域。');
      skip.hidden = kind !== 'calendar' && key !== 'expandFootprint';
      skip.textContent = kind === 'calendar' ? '输入框可直接填写' : '足迹已展开';
      choose.textContent = selecting ? '暂停选择' : '开始选择';
      previous.disabled = index === 0;
      defer.hidden = key !== 'expandFootprint';
    }
    function finish(value) {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('pagehide', onPageHide);
      delete globalThis.badcaseBindingActive;
      host.remove();
      if (value) chrome.runtime.sendMessage({ type: 'query-controls-bound', bindingId, binding: value }).catch(() => {});
    }
    const onPageHide = () => finish(null);
    function selector(node) {
      const path = [];
      for (let current = node; current; current = current.parentElement) {
        if (current.id) {
          const byId = '#' + CSS.escape(current.id);
          if (document.querySelectorAll(byId).length === 1) return [byId, ...path].join(' > ');
        }
        const tag = CSS.escape(current.localName);
        const siblings = [...(current.parentElement?.children ?? [])].filter(sibling => sibling.localName === current.localName);
        path.unshift(siblings.length ? tag + ':nth-of-type(' + (siblings.indexOf(current) + 1) + ')' : tag);
      }
      return path.join(' > ');
    }
    function next() {
      index++;
      selecting = false;
      if (index === fields.length) finish({ target, selections });
      else update();
    }
    function onClick(event) {
      if (!selecting || event.target === host || !event.isTrusted || !(event.target instanceof Element)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const [key, , kind, inputKey] = fields[index];
      if (kind === 'calendar') {
        const popup = event.target.closest('.ant-picker-dropdown');
        if (!popup?.querySelector('.ant-picker-date-panel')) {
          hint.textContent = '请点击已打开的 Ant Design 日期面板。';
          return;
        }
        const input = document.querySelector(selections[inputKey].selector);
        selections[key] = { calendar: {
          popup: '.ant-picker-dropdown:has(.ant-picker-date-panel)',
          type: input?.closest('.ant-picker-range') ? 'ant-range' : 'ant'
        } };
        next();
        return;
      }
      const node = kind === 'button'
        ? event.target.closest('button, [role="button"], a, input[type="button"], input[type="submit"]') ?? event.target
        : event.target instanceof HTMLInputElement ? event.target : event.target.closest('label')?.control;
      if (!node || (kind !== 'button' && !['date', 'text', 'search', 'datetime-local'].includes(node.type))) {
        hint.textContent = '请直接点击日期或 ID 输入框。';
        return;
      }
      const value = selector(node);
      if (Object.values(selections).some(selection => selection.selector === value)) {
        hint.textContent = '该控件已绑定，请选择对应的另一个控件。';
        return;
      }
      selections[key] = { selector: value, type: node.type, placeholder: node.placeholder };
      next();
    }
    choose.addEventListener('pointerdown', event => event.preventDefault());
    skip.addEventListener('click', next);
    detect.addEventListener('click', () => finish({ target, auto: true }));
    choose.addEventListener('click', () => {
      selecting = !selecting;
      update();
    });
    previous.addEventListener('click', () => {
      index--;
      delete selections[fields[index][0]];
      selecting = false;
      update();
    });
    cancel.addEventListener('click', () => finish(null));
    defer.addEventListener('click', () => finish({ target, selections }));
    document.addEventListener('click', onClick, true);
    window.addEventListener('pagehide', onPageHide, { once: true });
    update();
  }
}
