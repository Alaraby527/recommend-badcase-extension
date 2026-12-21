import { formatTime } from './time.mjs';

export function pageInputs(config, filters) {
  const applyFormat = format => {
    const end = filters.exclusiveEnd && format !== 'date' ? filters.end.slice(0, 10) + 'T23:59' : filters.end;
    const endValue = formatTime(end, config.offset, format);
    return { id: filters.id, start: formatTime(filters.start, config.offset, format),
      end: filters.exclusiveEnd && format === 'datetime-text' ? endValue.slice(0, -2) + '59' : endValue };
  };
  return {
    id: filters.id,
    range: { start: Date.parse(filters.start + config.offset),
      end: Date.parse((filters.exclusiveEnd ?? filters.end) + config.offset) },
    controls: applyFormat(config.filterFormat),
    footprint: config.workflow?.footprint ? applyFormat(config.workflow.footprint.format) : undefined,
    applied: Object.fromEntries(config.regions.map(region => [region.id, applyFormat(region.appliedFormat)]))
  };
}

// Chrome serializes this function into the document's isolated world.
export function interactWithPage(action, config, values, checkId, baseline = {}, workflowId, receiptConfirmed,
  completeConfirmed, recommendationCompleteConfirmed) {
  if (location.origin + location.pathname !== config.target) {
    return { ok: false, message: '当前标签页与配置的目标页不匹配。' };
  }
  if (action === 'verify') return { ok: globalThis.badcaseReviewVerify?.(checkId) === true };
  if (action === 'auto-stop') {
    if (globalThis.badcaseWorkflow?.id === workflowId) {
      for (const query of Object.values(globalThis.badcaseWorkflow.queries ?? {})) query.observer.disconnect();
      const scroll = globalThis.badcaseWorkflow.imageScroll;
      if (scroll) scrollTo(...scroll);
      globalThis.badcaseSetImageCapture?.(false);
      globalThis.badcaseSetPanelPassthrough?.(false);
      globalThis.badcaseWorkflow = undefined;
      globalThis.badcaseReviewStop?.();
    }
    return { ok: true };
  }
  if (action !== 'auto-click-verify') globalThis.badcaseReviewStop?.();

  const { workflow } = config;
  const labels = { id: workflow ? '用户 ID' : '商品 ID', start: '开始时间', end: '结束时间' };
  const selectOne = (root, selector) => {
    const matches = root.querySelectorAll(selector);
    return matches.length === 1 ? matches[0] : null;
  };
  // Extension message/script serialization may reorder object keys. Range pickers require start before end.
  const mapControls = (selectors, format, expected) => ['id', 'start', 'end']
    .filter(key => selectors[key] && Object.hasOwn(expected, key))
    .map(key => ({ key, format, selector: selectors[key], expected: expected[key],
      input: selectOne(document, selectors[key]) }));
  const top = () => mapControls(config.filters, config.filterFormat, values.controls);
  const footprint = () => mapControls(workflow.footprint, workflow.footprint.format, values.footprint);
  const field = control => selectOne(document, control.selector);
  const isVisible = node => node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility === 'visible';
  const isWritable = input => !input.matches(':disabled') && !input.readOnly &&
    !input.closest('[inert]') && isVisible(input);
  const validControls = mapped => mapped.every(({ key, format, input }) =>
    input instanceof HTMLInputElement && (key !== 'id' && format === 'local'
      ? ['datetime-local', 'text'].includes(input.type)
      : key !== 'id' && format === 'date' ? ['date', 'text'].includes(input.type) : ['text', 'search'].includes(input.type))) &&
    new Set(mapped.map(({ input }) => input)).size === mapped.length;
  const matches = controls => validControls(controls) && controls.every(control =>
    field(control) === control.input && control.input.value === control.expected && isVisible(control.input));
  const textOf = node => node?.textContent.trim() ?? '';
  const readText = (node, pattern) => {
    if (!node || !isVisible(node)) return null;
    const value = textOf(node);
    return pattern ? new RegExp(pattern, 'u').exec(value)?.[1]?.trim() ?? null : value;
  };
  const within = (root, selector) => root && (selector === ':scope' || root.matches(selector))
    ? root : root ? selectOne(root, selector) : null;
  const readRevision = region => selectOne(document, region.region)?.getAttribute(region.revision) ?? null;
  const revisions = () => Object.fromEntries(config.regions.filter(region => region.revision)
    .map(region => [region.id, readRevision(region)]));

  function fill(mapped) {
    if (!validControls(mapped)) return { ok: false, message: '请核对筛选映射并展开对应筛选区。' };
    const changes = mapped.filter(({ input, expected }) => input.value !== expected);
    const unavailable = changes.filter(({ input }) => !isWritable(input));
    if (unavailable.length) {
      return { ok: false, message: `筛选控件不可写。请用页面原有控件选择${unavailable.map(({ key }) => labels[key]).join('、')}，然后重试。` };
    }
    for (const { key, input, expected } of changes) {
      const probe = input.cloneNode();
      probe.value = expected;
      if (probe.value !== expected || !probe.validity.valid || (input.maxLength >= 0 && expected.length > input.maxLength)) {
        return { ok: false, message: `${labels[key]}不符合目标控件的输入限制。` };
      }
    }

    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const control of changes) {
      const { input, expected } = control;
      if (field(control) !== input || !isWritable(input)) break;
      setValue.call(input, expected);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      if (field(control) !== input) break;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const reread = mapped.map(control => ({ ...control, input: field(control) }));
    const mismatched = reread.filter(control => !matches([control])).map(({ key }) => labels[key]);
    return matches(reread) ? { ok: true } : { ok: false,
      message: '筛选值回读不一致。需核对：' + (mismatched.join('、') || '控件映射') + '。' };
  }

  const automatic = workflow?.automatic;
  const failure = message => ({ ok: false, message });
  const waiting = message => ({ ok: true, pending: true, message });
  const usable = node => node instanceof HTMLElement && isVisible(node) &&
    !node.matches(':disabled, [aria-disabled="true"]') && !node.closest('[inert]');
  const visible = (root, selector) => {
    if (!selector) return null;
    const found = [...root.querySelectorAll(selector)].filter(isVisible);
    return found.length === 1 ? found[0] : null;
  };
  const clickPoint = node => {
    const rect = node.getBoundingClientRect();
    const x = Math.round(Math.max(0, rect.left) + (Math.min(innerWidth, rect.right) - Math.max(0, rect.left)) / 2);
    const y = Math.round(Math.max(0, rect.top) + (Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top)) / 2);
    return node.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  };

  if (action === 'auto-start') {
    if (!automatic || !config.regions.length || !(config.rules.length || config.session?.rules.length)) {
      return failure('请先在设置中完成自动筛选、结果区和规则配置。');
    }
    if (config.regions.some(region => region.required && !region.contentReceipt && (region.manualReceipt || !region.revision))) {
      return failure('必需结果区需要可自动验证的查询批次和条件标记。');
    }
    globalThis.badcaseWorkflowStop?.();
    for (const query of Object.values(globalThis.badcaseWorkflow?.queries ?? {})) query.observer.disconnect();
    globalThis.badcaseWorkflow = {
      id: workflowId, href: location.href, phase: 'top-fields', fieldIndex: 0, baseline: {}, receipts: {}, monthSteps: 0,
      queries: {}, modelImages: receiptConfirmed?.modelImages === true
    };
    return { ok: true };
  }

  const stage = globalThis.badcaseWorkflow;
  if (action.startsWith('auto-') && (!automatic || !workflowId || stage?.id !== workflowId || stage.href !== location.href)) {
    return failure('页面或评测任务已经变化。');
  }

  if (action === 'auto-type-verify') {
    const control = stage.typeTarget;
    stage.typeTarget = undefined;
    if (!control || field(control) !== document.activeElement || !isWritable(control.input)) {
      return failure('日期输入框焦点发生变化。');
    }
    control.input.select();
    return { ok: true, text: control.expected };
  }
  if (action === 'auto-click-verify') {
    const point = stage.clickTarget?.isConnected && usable(stage.clickTarget) && clickPoint(stage.clickTarget);
    stage.clickTarget = undefined;
    return point ? { ok: true, point } : failure('点击目标发生变化或被遮挡。');
  }
  if (action === 'auto-click-end') {
    globalThis.badcaseSetPanelPassthrough?.(false);
    return { ok: true };
  }

  const qax = automatic?.adapter === 'qax';
  const brushLimit = config.session?.rules.some(rule => rule.id === '26') ? 3 : 2;
  const rowNodesIn = (region, mapping) => [...region.querySelectorAll(mapping.rows)].filter(isVisible);
  const timeInRange = value => {
    const time = Date.parse(value?.replace(' ', 'T') + config.offset);
    return time >= values.range.start && time < values.range.end;
  };
  const datetime = /\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/;
  function resolveRegion(mapping) {
    if (!qax || mapping.stage !== 'footprint') return selectOne(document, mapping.region);
    const known = visible(document,
      'div.ant-card.ant-card-small:has(> .ant-card-body > div > .ant-row > .main-body-app-col > .ant-card[data-v-8e16cfe4])');
    if (known) return known;
    const results = [...document.querySelectorAll(mapping.rows)].filter(node =>
      isVisible(node) && datetime.test(textOf(node)) && !node.closest('.container1'));
    const resultCard = results[0]?.parentElement?.closest('.ant-card');
    if (resultCard && results.every(node => resultCard.contains(node))) return resultCard;

    const picker = footprint()[0]?.input;
    const controls = picker?.closest('.ant-card');
    const button = visible(document, automatic.footprintQuery) ??
      [...document.querySelectorAll('button')].find(node => isVisible(node) && textOf(node).replace(/\s/g, '') === '搜索');
    for (let node = controls ?? button?.closest('.ant-card'); node && node !== document.body; node = node.parentElement) {
      if (node.querySelector('.container1')) break;
      if (node.querySelector(mapping.rows + ', .ant-empty')) return node;
    }
    return visible(document, mapping.region) ?? controls ?? null;
  }

  function footprintMore(region) {
    return [...region.querySelectorAll('button, [role="button"], a')].find(node =>
      isVisible(node) && /^(点击)?加载更多$/.test(textOf(node).replace(/\s/g, '')));
  }

  const loadingMore = node => Boolean(node?.matches('.ant-btn-loading, [aria-busy="true"]'));
  const disabledMore = node => node.matches(':disabled, [aria-disabled="true"], .ant-btn-disabled');

  function scrollFootprint(root, lastRow) {
    lastRow.scrollIntoView({ block: 'end', inline: 'nearest', behavior: 'instant' });
    for (let container = lastRow.parentElement; container && root.contains(container); container = container.parentElement) {
      if (/^(auto|scroll|overlay)$/.test(getComputedStyle(container).overflowY) &&
          container.scrollHeight > container.clientHeight) {
        container.scrollTo({ top: container.scrollHeight, behavior: 'instant' });
        break;
      }
    }
  }

  const cardImage = row => automatic?.image && row.querySelector(automatic.image);
  const imageLoaded = image => image instanceof HTMLImageElement && image.complete &&
    Math.min(image.naturalWidth, image.naturalHeight) >= 32 &&
    !/(?:%E5%8A%A0%E8%BD%BD|加载(?:中|失败)|placeholder)/i.test(image.currentSrc);

  function readCardImage(row) {
    const image = cardImage(row);
    const sampled = stage?.imageSamples?.get(image);
    if (sampled && sampled.source === image?.currentSrc) return { pixels: sampled.pixels, ...(sampled.dataUrl && { dataUrl: sampled.dataUrl }) };
    if (!imageLoaded(image)) return { reason: stage?.imageErrors?.get(row) ?? '商品头图或清单封面尚未加载' };
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    const pixels = canvas.getContext('2d', { willReadFrequently: true });
    if (!pixels) return { reason: '浏览器无法读取图片像素' };
    pixels.fillStyle = '#fff';
    pixels.fillRect(0, 0, 16, 16);
    try {
      pixels.drawImage(image, 0, 0, 16, 16);
      const data = pixels.getImageData(0, 0, 16, 16).data;
      const result = { pixels: Array.from(data).filter((_, index) => index % 4 !== 3) };
      if (stage?.modelImages) {
        const scale = Math.min(1, 384 / Math.max(image.naturalWidth, image.naturalHeight));
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        pixels.drawImage(image, 0, 0, canvas.width, canvas.height);
        result.dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      }
      return result;
    } catch {
      return { reason: stage?.imageErrors?.get(row) ?? '浏览器限制读取该图片的像素' };
    }
  }

  if (['auto-image-next', 'auto-image-save', 'auto-image-resource-save'].includes(action)) {
    if (stage.phase !== 'ready' || !matches(top()) || !matches(footprint()) || !qaxDeviceCompatible()) {
      return failure('正在读取图片时，查询条件或结果归属发生了变化。');
    }
    if (action === 'auto-image-resource-save') {
      const { image, source, row } = stage.imageTarget;
      if (image.isConnected && image.currentSrc === source && receiptConfirmed?.pixels) {
        stage.imageSamples.set(image, { source, ...receiptConfirmed });
        stage.imageQueue.shift();
        stage.imageDeadline = undefined;
      } else if (receiptConfirmed?.error) {
        stage.imageErrors.set(row, receiptConfirmed.error);
      }
      stage.imageTarget = undefined;
      return { ok: true };
    }
    const retryImage = (row, reason) => {
      const attempts = (stage.imageAttempts.get(row) ?? 0) + 1;
      stage.imageAttempts.set(row, attempts);
      stage.imageDeadline = undefined;
      if (attempts < 3) return waiting('图片读取未成功，正在重试。');
      stage.imageErrors.set(row, reason);
      stage.imageQueue.shift();
      return { ok: true };
    };
    if (action === 'auto-image-save') {
      const { image, source, rect } = stage.imageTarget;
      const current = image.getBoundingClientRect();
      if (receiptConfirmed && image.isConnected && image.currentSrc === source &&
          ['x', 'y', 'width', 'height'].every(key => Math.abs(current[key] - rect[key]) < 1)) {
        stage.imageSamples.set(image, { source, ...receiptConfirmed });
        stage.imageAttempts.delete(stage.imageTarget.row);
      } else if (!receiptConfirmed) {
        const result = retryImage(stage.imageTarget.row, '商品原图重试 3 次后仍无法读取像素。');
        stage.imageTarget = undefined;
        return result;
      }
      stage.imageQueue.shift();
      stage.imageTarget = undefined;
      stage.imageDeadline = undefined;
      return { ok: true };
    }
    if (!stage.imageQueue) {
      const mapping = config.regions.find(region => region.id === config.session.cards.region);
      const region = resolveRegion(mapping);
      const requests = [...(region?.querySelectorAll(mapping.group.selector) ?? [])].filter(isVisible)
        .map(node => ({ node, time: readText(within(node, mapping.rowTime.selector), mapping.rowTime.extract),
          id: readText(within(node, mapping.group.heading), mapping.group.extract) }))
        .filter(request => request.id && timeInRange(request.time)).sort((a, b) => a.time.localeCompare(b.time));
      const ids = new Set([...new Set(requests.map(request => request.id))].slice(0, brushLimit));
      stage.imageQueue = [...new Set(requests.filter(request => ids.has(request.id))
        .flatMap(request => rowNodesIn(request.node, mapping)))];
      stage.imageSamples = new Map();
      stage.imageResourceTried = new Set();
      stage.imageErrors = new Map();
      stage.imageAttempts = new Map();
      stage.imageScroll = [scrollX, scrollY];
    }
    const row = stage.imageQueue[0];
    if (!row) {
      scrollTo(...stage.imageScroll);
      stage.imageScroll = undefined;
      globalThis.badcaseSetImageCapture?.(false);
      return { ok: true, done: true };
    }
    if (readCardImage(row).pixels) {
      stage.imageDeadline = undefined;
      stage.imageQueue.shift();
      return { ok: true };
    }
    const image = cardImage(row);
    if (!stage.imageDeadline) {
      globalThis.badcaseSetImageCapture?.(true);
      (image ?? row).scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      stage.imageDeadline = Date.now() + 3000;
      return waiting('正在读取推荐卡片图片。');
    }
    if (!imageLoaded(image) && Date.now() < stage.imageDeadline) return waiting('正在等待卡片图片加载。');
    if (image && !stage.imageResourceTried.has(image)) {
      const urls = [...new Set([image.currentSrc, image.src, image.getAttribute('data-src'), image.getAttribute('data-original')]
        .filter(value => value && !/(?:%E5%8A%A0%E8%BD%BD|加载(?:中|失败)|placeholder)/i.test(value))
        .map(value => { try { return new URL(value, location.href).href; } catch { return ''; } })
        .filter(value => /^https?:\/\//.test(value)))];
      stage.imageResourceTried.add(image);
      if (urls.length) {
        stage.imageTarget = { image, source: image.currentSrc, row };
        return { ok: true, resources: urls };
      }
      stage.imageErrors.set(row, '页面只提供加载失败或占位图片，未取得商品原图地址。');
    }
    const rect = image?.getBoundingClientRect();
    const center = rect && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (!imageLoaded(image) || center !== image || rect.width < 32 || rect.height < 32 ||
        rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight) {
      return retryImage(row, !imageLoaded(image)
        ? '原图重试 3 次后仍未加载。' : '原图重试 3 次后仍被遮挡或超出可截图范围。');
    }
    stage.imageTarget = { image, source: image.currentSrc, rect };
    return { ok: true, clip: { x: rect.x + scrollX, y: rect.y + scrollY, width: rect.width, height: rect.height, scale: 1 } };
  }

  function qaxDeviceIds() {
    const labels = document.querySelectorAll('th, td, .ant-descriptions-item-label, [role="rowheader"]');
    return [...new Set([...labels].flatMap(label => {
      if (!/^设备号[：:]?$/.test(textOf(label)) || !isVisible(label)) return [];
      const value = label.nextElementSibling ?? label.closest('th, td')?.nextElementSibling;
      const text = textOf(value) || value?.innerText?.trim() || '';
      return text && !/^[-—–]+$/.test(text) ? [text] : [];
    }))];
  }

  function qaxDeviceMatches() {
    return qaxDeviceIds().includes(values.id);
  }

  function qaxDeviceCompatible() {
    const ids = qaxDeviceIds();
    return !ids.length || ids.every(id => id === values.id);
  }

  function readQaxProfile() {
    const tables = [...document.querySelectorAll('.ant-descriptions table')].map(table =>
      new Map([...table.querySelectorAll('th.ant-descriptions-item-label')].filter(isVisible)
        .map(label => [textOf(label).replace(/[：:]$/, ''), readText(label.nextElementSibling)])));
    const candidates = tables.filter(fields => fields.get('设备号') === values.id &&
      (fields.has('用户性别') || fields.has('地域')));
    if (candidates.length !== 1) return undefined;
    const [fields] = candidates;
    return Object.fromEntries(['用户性别', '地域', '人群画像标签', '消费档次', '用户年龄段', '年龄段', '年龄',
      '鞋码', '用户鞋码', '常用鞋码', '消费上限', '消费下限', '最高消费价格', '消费价格上限', '消费价格下限']
      .filter(label => fields.get(label) && fields.get(label) !== '-')
      .map(label => [label, fields.get(label)]));
  }

  if (action === 'auto-step') {
    function advance(node, message) {
      if (!usable(node)) return waiting(message);
      if (automatic.trustedClicks) {
        node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        let passthrough = false;
        if (!clickPoint(node)) {
          node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          if (!clickPoint(node) && globalThis.badcaseSetPanelPassthrough) {
            globalThis.badcaseSetPanelPassthrough(true);
            passthrough = true;
          }
          if (!clickPoint(node)) {
            if (passthrough) globalThis.badcaseSetPanelPassthrough(false);
            return failure('已绑定的控件被遮挡，无法执行' + message);
          }
        }
        stage.clickTarget = node;
        return { ...waiting(message), needsClick: true, passthrough };
      }
      node.click();
      return waiting(message);
    }
    function transitionClick(node, next, message) {
      if (!usable(node)) return waiting(message);
      const step = advance(node, message);
      if (step.ok) stage.phase = next;
      return step;
    }
    function antStep(control, controls, calendar, finish, message) {
      const popup = visible(document, calendar.popup);
      const trigger = calendar.trigger ? visible(document, calendar.trigger) : control.input;
      const rangeEnd = calendar.type === 'ant-range' && control.key === 'end';
      if (!stage.calendarStep) {
        if (!usable(trigger)) return waiting('正在定位日历入口。');
        stage.calendarStep = (qax || calendar.directInput) && automatic.trustedClicks ? 'ant-type' : 'ant-day';
        if (!popup || document.activeElement !== control.input) return advance(trigger, message);
      }
      if (stage.calendarStep === 'ant-type') {
        if (document.activeElement === control.input && isWritable(control.input)) {
          stage.calendarStep = 'ant-typed';
          stage.typedAt = Date.now();
          stage.typeTarget = control;
          return { ...waiting(message), needsType: true };
        }
        if (qax) {
          if (control.input.readOnly || control.input.disabled) return failure(labels[control.key] + '输入框当前不可写。');
          return advance(control.input, message);
        }
        stage.calendarStep = 'ant-day';
      }
      if (stage.calendarStep === 'ant-typed') {
        if (control.input.value === control.expected && (qax || !rangeEnd || matches(controls))) return finish();
        if (Date.now() - stage.typedAt < 450) return waiting('正在回读直接输入的日期。');
        if (qax) {
          stage.typeRetries = (stage.typeRetries ?? 0) + 1;
          if (stage.typeRetries >= 3) return failure(`${labels[control.key]}输入后未保留：期望 ${control.expected}，页面回读 ${control.input.value || '空'}。`);
          stage.calendarStep = 'ant-type';
          return advance(control.input, '正在重新输入日期。');
        }
        stage.calendarStep = 'ant-day';
        if (!popup || document.activeElement !== control.input) return advance(trigger, message);
      }
      if (stage.calendarStep === 'ant-verify') {
        if (!rangeEnd && calendar.type === 'ant-range') return finish();
        if (matches(rangeEnd ? controls : [control])) return finish();
        if (rangeEnd && control.input.value === control.expected) {
          const mismatched = controls.findIndex(item => item.input.value !== item.expected);
          if (mismatched >= 0 && (stage.rangeRetries ?? 0) < 3) {
            stage.rangeRetries = (stage.rangeRetries ?? 0) + 1;
            stage.fieldIndex = mismatched;
            stage.calendarStep = undefined;
            stage.monthSteps = 0;
            stage.lastCalendarMonth = undefined;
            return waiting('日期控件切换了当前端点，正在补填另一端。');
          }
        }
        return waiting('正在回读日期范围。');
      }
      if (!popup) return waiting('正在等待已绑定的 Ant Design 日历。');
      if (stage.calendarStep === 'ant-day') {
        const selectedDate = control.expected.slice(0, 10);
        const panels = [...popup.querySelectorAll('.ant-picker-date-panel')].filter(isVisible);
        const targetCells = panels.flatMap(panel => [...panel.querySelectorAll('.ant-picker-cell-in-view[title]')])
          .filter(cell => cell.getAttribute('title') === selectedDate);
        if (targetCells.length && targetCells.every(cell => cell.matches('.ant-picker-cell-disabled, [aria-disabled="true"]'))) {
          return failure(labels[control.key] + ' ' + selectedDate + ' 在页面日历中不可选，请调整评测日期后重试。');
        }
        const cells = panels.flatMap(panel => [...panel.querySelectorAll(
          '.ant-picker-cell-in-view[title]:not(.ant-picker-cell-disabled)')]);
        const day = cells.find(cell => cell.getAttribute('title') === selectedDate && usable(cell));
        if (day) {
          stage.calendarStep = control.expected.length > 10 ? 'ant-time' : 'ant-verify';
          stage.timePart = 0;
          return advance(day.querySelector('.ant-picker-cell-inner') ?? day, message);
        }
        const first = cells[0]?.getAttribute('title');
        const last = cells.at(-1)?.getAttribute('title');
        if (!first || !last) return waiting('正在定位日历月份。');
        if (first <= selectedDate && selectedDate <= last) return failure('日历中的目标日期不可选。');
        if (stage.monthSteps >= 120) return failure('日历翻月次数超过限制。');
        if (stage.lastCalendarMonth === first) return waiting('正在等待日历完成翻月。');
        const direction = selectedDate < first ? 'prev' : 'next';
        const months = value => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7));
        const useYear = Math.abs(months(selectedDate) - months(direction === 'prev' ? first : last)) >= 12;
        const buttons = [...popup.querySelectorAll('.ant-picker-header-' + direction + '-btn')].filter(usable);
        const years = [...popup.querySelectorAll('.ant-picker-header-super-' + direction + '-btn')].filter(usable);
        const preferred = useYear && years.length ? years : buttons;
        const turn = direction === 'prev' ? preferred[0] : preferred.at(-1);
        if (!turn) return failure('日历缺少可用的翻月按钮。');
        stage.lastCalendarMonth = first;
        stage.monthSteps++;
        return advance(turn, message);
      }
      if (stage.calendarStep === 'ant-time') {
        const columns = [...popup.querySelectorAll('.ant-picker-time-panel-column')].filter(isVisible);
        const clock = [control.expected.slice(11, 13), control.expected.slice(14, 16), control.expected.slice(17, 19) || '00'];
        if (!columns.length) {
          const toggle = [...popup.querySelectorAll('button, a')].find(node =>
            /^(选择时间|Select time)$/i.test(textOf(node)) && usable(node));
          return toggle ? advance(toggle, message) : waiting('正在等待时分秒面板。');
        }
        if (stage.timePart < columns.length) {
          const option = [...columns[stage.timePart].querySelectorAll('.ant-picker-time-panel-cell')].find(node =>
            textOf(node).padStart(2, '0') === clock[stage.timePart] &&
            !node.classList.contains('ant-picker-time-panel-cell-disabled') && usable(node));
          if (!option) return failure('日历中的目标时分秒不可选。');
          stage.timePart++;
          if (option.classList.contains('ant-picker-time-panel-cell-selected')) return waiting(message);
          option.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
          return advance(option.querySelector('.ant-picker-time-panel-cell-inner') ?? option, message);
        }
        const confirm = visible(popup, '.ant-picker-ok button');
        if (!usable(confirm)) return waiting('正在等待日历确认按钮。');
        stage.calendarStep = 'ant-verify';
        return advance(confirm, message);
      }
      return failure('日历状态无法确认。');
    }
    function fieldStep(controls, prefix, next) {
      if (!validControls(controls)) return waiting('正在定位' + (prefix ? '足迹' : '顶部') + '筛选控件。');
      if (stage.fieldIndex === controls.length) {
        if (!matches(controls)) return retryFields(controls, prefix);
        stage.fieldIndex = 0;
        stage.rangeRetries = 0;
        stage.phase = next;
        return waiting('筛选值已核对。');
      }
      const control = controls[stage.fieldIndex];
      const calendar = automatic.calendars[prefix && control.key !== 'id'
        ? 'foot' + control.key[0].toUpperCase() + control.key.slice(1) : control.key];
      const message = '正在设置' + labels[control.key] + '。';
      const finish = () => {
        stage.fieldIndex++;
        stage.typeRetries = 0;
        stage.calendarStep = undefined;
        stage.monthSteps = 0;
        stage.lastCalendarMonth = undefined;
        return waiting(message);
      };
      const ant = calendar?.type === 'ant' || calendar?.type === 'ant-range';
      if (control.input.value === control.expected && (!stage.calendarStep || stage.calendarStep === 'verify')) return finish();
      if (ant) return antStep(control, controls, calendar, finish, message);
      if (!calendar) {
        const result = fill([control]);
        return result.ok ? finish() : failure('无法自动设置' + labels[control.key] + '。请核对输入或配置日历。');
      }
      if (stage.calendarStep === 'verify') return waiting('正在回读日历选择结果。');
      const popup = visible(document, calendar.popup);
      if (!stage.calendarStep) {
        stage.calendarStep = 'day';
        if (popup) return waiting(message);
        const trigger = calendar.trigger ? visible(document, calendar.trigger) : control.input;
        if (!usable(trigger)) {
          stage.calendarStep = undefined;
          return waiting('正在定位日历入口。');
        }
        return advance(trigger, message);
      }
      if (!popup) return waiting('正在等待已绑定的日历弹层。');
      const date = control.expected.slice(0, 10);
      if (stage.calendarStep === 'day') {
        const desiredMonth = date.slice(0, 7);
        const actualMonth = calendar.monthAttribute && popup.getAttribute(calendar.monthAttribute);
        if (actualMonth && actualMonth !== desiredMonth) {
          if (!/^\d{4}-\d{2}$/.test(actualMonth) || stage.monthSteps >= 120) return failure('日历月份无法定位。');
          if (stage.lastCalendarMonth === actualMonth) return waiting('正在等待日历完成翻月。');
          const button = visible(popup, actualMonth < desiredMonth ? calendar.next : calendar.previous);
          if (!usable(button)) return failure('目标月份不可选。');
          stage.lastCalendarMonth = actualMonth;
          stage.monthSteps++;
          return advance(button, message);
        }
        stage.lastCalendarMonth = undefined;
        const days = [...popup.querySelectorAll(calendar.day)].filter(node =>
          usable(node) && node.getAttribute(calendar.dateAttribute) === date);
        if (days.length !== 1) return failure('日历中的目标日期不可用或无法唯一定位。');
        stage.calendarStep = ['hour', 'minute', 'second', 'confirm'].find(part => calendar[part]) ?? 'verify';
        return advance(days[0], message);
      }
      const part = stage.calendarStep;
      const option = part === 'confirm' ? visible(popup, calendar.confirm)
        : [...popup.querySelectorAll(calendar[part])].filter(node => usable(node) &&
          (node.getAttribute('data-value') ?? node.textContent.trim()).padStart(2, '0') ===
            control.expected.slice({ hour: 11, minute: 14, second: 17 }[part], { hour: 13, minute: 16, second: 19 }[part]));
      const button = Array.isArray(option) ? option.length === 1 && option[0] : option;
      if (!usable(button)) return waiting('正在定位日历的时间选项或确认按钮。');
      const parts = ['hour', 'minute', 'second', 'confirm'];
      stage.calendarStep = parts.slice(parts.indexOf(part) + 1).find(next => calendar[next]) ?? 'verify';
      return advance(button, message);
    }
    function retryFields(controls, prefix) {
      const key = prefix ? 'footDateRetries' : 'topDateRetries';
      if ((stage[key] ?? 0) >= 3) return failure((prefix ? '足迹' : '顶部') + '日期提交后仍不一致，请检查页面是否限制可查询日期。');
      stage[key] = (stage[key] ?? 0) + 1;
      stage.fieldIndex = Math.max(0, controls.findIndex(control => !matches([control])));
      stage.calendarStep = undefined;
      stage.monthSteps = 0;
      stage.lastCalendarMonth = undefined;
      stage.commitAt = undefined;
      stage.commitClicks = 0;
      stage.phase = prefix ? 'foot-fields' : 'top-fields';
      return waiting('日期被页面重排或重置，正在重新填写并提交。');
    }
    function commitFields(controls, prefix, next) {
      const popups = [...new Set(Object.values(automatic.calendars).map(calendar =>
        visible(document, calendar.popup)).filter(Boolean))];
      if (stage.commitAt && Date.now() - stage.commitAt < 200) return waiting('正在等待日期提交完成。');
      const focusedDate = controls.some(control => control.key !== 'id' && control.input === document.activeElement);
      if (popups.length || focusedDate) {
        if ((stage.commitClicks ?? 0) >= 4) return failure('日期输入后未能完成提交，请重试。');
        const confirm = popups.map(popup => visible(popup, '.ant-picker-ok button')).find(usable);
        // A real outside click commits range inputs whose displayed text is still only a draft.
        const destination = confirm ?? top().find(control => control.key === 'id')?.input;
        const result = advance(destination, confirm ? '正在确认日期范围。' : '正在提交日期并收起选择器。');
        if (result.ok) {
          stage.commitClicks = (stage.commitClicks ?? 0) + 1;
          stage.commitAt = Date.now();
        }
        return result;
      }
      if (!matches(controls)) return retryFields(controls, prefix);
      stage.commitAt = undefined;
      stage.commitClicks = 0;
      stage.phase = next;
      return waiting('日期提交后已回读一致。');
    }
    function watchQuery(button, name) {
      stage.queries ??= {};
      stage.queries[name]?.observer.disconnect();
      const query = { loadingSeen: false, complete: false };
      const busy = () => button.matches('.ant-btn-loading, [aria-busy="true"]');
      query.observer = new MutationObserver(records => {
        // oldValue also detects a loading pulse that starts and ends between polling steps.
        query.loadingSeen ||= busy() || records.some(record => record.attributeName === 'class'
          ? (record.oldValue ?? '').split(/\s+/).includes('ant-btn-loading') : record.oldValue === 'true');
        if (query.loadingSeen && !busy()) {
          query.complete = true;
          query.observer.disconnect();
        }
      });
      query.observer.observe(button, { attributes: true, attributeOldValue: true, attributeFilter: ['class', 'aria-busy'] });
      stage.queries[name] = query;
    }
    function stageReady(name) {
      return config.regions.filter(region => region.required && (region.stage ?? 'top') === name).every(region => {
        const result = selectOne(document, region.region);
        const current = result?.getAttribute(region.revision);
        return result && isVisible(result) && result.matches(region.ready) &&
          !(region.loading && result.matches(region.loading)) && current?.trim() &&
          current !== stage.baseline[region.id] && Object.entries(region.applied).every(([key, attribute]) =>
            result.getAttribute(attribute) === values.applied[region.id][key]);
      });
    }

    function namedButton(label, root = document) {
      const buttons = [...root.querySelectorAll('button, [role="button"]')].filter(node =>
        isVisible(node) && textOf(node).replace(/\s/g, '') === label);
      return buttons.length === 1 ? buttons[0] : null;
    }
    function recordArea() {
      const label = [...document.querySelectorAll('.ant-card-head-title, h2, h3, h4, span, div')].find(node =>
        node.childElementCount === 0 && textOf(node) === '推荐记录' && isVisible(node));
      for (let node = label?.parentElement; node && node !== document.body; node = node.parentElement) {
        if (node.querySelector('.ant-select') && !textOf(node).includes('曝光埋点信息展示')) return node;
      }
      return label?.closest('.ant-card') ?? label?.parentElement?.parentElement;
    }
    function qaxRecordText() {
      const root = recordArea();
      return root ? qaxRecordCandidates(root, false).map(record => textOf(record.node)).join('\n') : '';
    }
    function qaxCards() {
      const mapping = config.regions.find(region => region.id === config.session?.cards.region);
      const region = mapping && visible(document, mapping.region);
      const heads = region && [...region.querySelectorAll(mapping.group.selector)].filter(isVisible)
        .map(node => readText(within(node, mapping.rowTime.selector), mapping.rowTime.extract));
      return { region, mapping, heads: heads ?? [] };
    }
    function qaxCardReadiness(region, mapping) {
      if (!region || !mapping || !config.session?.cards) return null;
      const rules = config.session.rules ?? [];
      const groups = [...region.querySelectorAll(mapping.group.selector)].filter(isVisible)
        .map(node => ({ node, id: readText(within(node, mapping.group.heading), mapping.group.extract),
          time: readText(within(node, mapping.rowTime.selector), mapping.rowTime.extract),
          rows: rowNodesIn(node, mapping) }))
        .filter(group => group.id && timeInRange(group.time)).sort((a, b) => a.time.localeCompare(b.time)).slice(0, brushLimit);
      const requiredGroups = 1;
      if (groups.length < requiredGroups) return `已识别 ${groups.length}/${requiredGroups} 刷推荐结果。`;
      return null;
    }
    function qaxFootReceipt() {
      const mapping = config.regions.find(region => region.stage === 'footprint');
      const root = mapping && resolveRegion(mapping);
      if (!root || !isVisible(root)) return null;
      const rows = rowNodesIn(root, mapping);
      return {
        root, more: footprintMore(root), lastRow: rows.at(-1),
        timestamps: rows.map(row => readText(within(row, mapping.rowTime.selector), mapping.rowTime.extract)),
        fingerprint: rows.map(textOf).join('\n'),
        empty: !rows.length && Boolean(mapping.empty && root.matches(mapping.empty))
      };
    }
    function qaxLoading(label) {
      const button = namedButton(label);
      return Boolean(button?.matches('.ant-btn-loading, [aria-busy="true"]'));
    }
    function stable(key, fingerprint) {
      const now = Date.now();
      if (stage[key]?.fingerprint === fingerprint) return now - stage[key].since >= 200;
      stage[key] = { fingerprint, since: now };
      return false;
    }
    function qaxRecordCandidates(root, inRange = true) {
      const type = /首[鉴荐]/;
      const option = 'li, [role="option"], .ant-timeline-item, .ant-list-item, button, a, label';
      const dated = [...root.querySelectorAll('div, span, time, ' + option)].filter(node => {
        if (!isVisible(node)) return false;
        const timestamps = textOf(node).match(new RegExp(datetime.source, 'g'));
        return timestamps?.length === 1 && type.test(textOf(node));
      });
      const leaves = dated.filter(node => !dated.some(child => child !== node && node.contains(child)));
      return leaves.map(node => {
        const item = node.closest(option);
        return { node: item && root.contains(item) ? item : node, time: textOf(node).match(datetime)[0] };
      }).filter(record => !inRange || timeInRange(record.time)).sort((a, b) => b.time.localeCompare(a.time));
    }
    function selectQaxRecord() {
      const recordText = qaxRecordText();
      const { region } = qaxCards();
      if (recordText !== stage.topBefore.records || textOf(region) !== stage.topBefore.cards) stage.topChanged = true;
      if (!qaxDeviceCompatible()) return waiting('正在核对用户画像中的设备号。');
      if (qaxLoading('查询')) return waiting('正在等待顶部查询完成。');
      const root = recordArea();
      if (!root) return waiting('正在定位推荐记录区。');
      const records = qaxRecordCandidates(root);
      if (records.length && (stage.topChanged || stage.queries?.top?.complete)) {
        const record = records[0];
        const message = '正在打开查询时间范围内最新一条「首荐」。';
        stage.recordSelected = record.time;
        return transitionClick(record.node, 'qax-cards', message);
      }
      if (!records.length && stage.queries?.top?.complete) {
        return { ok: true, unexecuted: true, message: '查询已完成，所选时间范围内没有推荐结果，标记为未执行。' };
      }
      return waiting(records.length ? '正在对比查询前后的推荐记录。' : '正在等待范围内的「首荐」记录。');
    }
    if (!['top-fields', 'top-commit'].includes(stage.phase) && !matches(top())) return failure('顶部筛选条件在评测期间发生变化。');
    switch (stage.phase) {
      case 'top-fields':
        return fieldStep(top(), '', 'top-commit');
      case 'top-commit':
        return commitFields(top(), '', 'top-query');
      case 'top-query': {
        const button = visible(document, workflow.query) ?? (qax && namedButton('查询'));
        if (!usable(button)) return waiting('正在等待顶部查询按钮。');
        if (button.matches('.ant-btn-loading, [aria-busy="true"]')) return waiting('正在等待上一轮顶部查询结束。');
        if (qax) stage.topBefore = { records: qaxRecordText(), cards: textOf(qaxCards().region) };
        if (qax) watchQuery(button, 'top');
        stage.baseline = revisions();
        return transitionClick(button, 'top-wait', '正在发起顶部查询。');
      }
      case 'top-wait':
        if (qax) return selectQaxRecord();
        if (!stageReady('top')) return waiting('正在等待与本设备匹配的顶部结果。');
        stage.phase = 'foot-open';
        return waiting('顶部查询结果已核对。');
      case 'qax-cards': {
        if (!qaxDeviceCompatible() || qaxLoading('查询')) return waiting('正在等待首荐记录和画像加载。');
        const { region, mapping, heads } = qaxCards();
        if (!heads.length && stage.queries?.top?.complete) {
          return { ok: true, unexecuted: true, message: '查询已完成，但没有可评测的推荐刷次，标记为未执行。' };
        }
        const inRange = heads.length && heads.every(timeInRange);
        const changed = region && (textOf(region) !== stage.topBefore.cards || stage.topChanged || stage.queries?.top?.complete);
        if (!inRange || !changed) return waiting('正在核对推荐请求标题时间与查询前后的变化。');
        const exposure = visible(region, '[role="switch"], button.ant-switch') ??
          visible(document, '.container1 button.ant-switch') ?? visible(document, 'button.ant-switch[role="switch"]');
        if (exposure?.getAttribute('aria-checked') === 'false') {
          return advance(exposure, '正在开启卡片曝光数据。');
        }
        const readiness = qaxCardReadiness(region, mapping);
        if (readiness) {
          stage.cardReadinessSince ??= Date.now();
          if (Date.now() - stage.cardReadinessSince < 10000) {
            return waiting('正在采集推荐结果字段：' + readiness);
          }
          return failure('推荐结果刷次采集未完成：' + readiness + '。');
        }
        stage.cardReadinessSince = undefined;
        if (!stable('cardsStable', textOf(region))) return waiting('正在等待推荐卡片加载完成。');
        stage.receipts[mapping.id] = true;
        stage.phase = 'foot-open';
        return waiting('推荐结果已核对。');
      }
      case 'foot-open':
        if (footprint().every(({ input }) => input && isVisible(input))) {
          stage.phase = 'foot-fields';
          for (const region of config.regions.filter(region => region.stage === 'footprint' && region.revision)) {
            stage.baseline[region.id] = readRevision(region);
          }
          return waiting('正在填写足迹条件。');
        }
        return transitionClick(visible(document, automatic.expandFootprint) ?? (qax && namedButton('展开')), 'foot-open-wait', '正在展开足迹。');
      case 'foot-open-wait':
        if (footprint().every(({ input }) => input && isVisible(input))) stage.phase = 'foot-open';
        return waiting('正在等待足迹筛选控件。');
      case 'foot-fields':
        return fieldStep(footprint(), 'foot', 'foot-commit');
      case 'foot-commit':
        return commitFields(footprint(), 'foot', automatic.footprintQuery ? 'foot-query' : 'foot-wait');
      case 'foot-query': {
        const button = visible(document, automatic.footprintQuery) ?? (qax && namedButton('搜索'));
        const controls = footprint();
        if (qax && controls.some(({ input }) => input && input === document.activeElement)) {
          document.activeElement.blur();
          return waiting('正在收起足迹日期选择器。');
        }
        if (!matches(controls)) {
          if (!qax || stage.footRetries >= 2) return failure('足迹筛选条件在提交前发生变化。');
          stage.footRetries = (stage.footRetries ?? 0) + 1;
          stage.phase = 'foot-fields';
          return waiting('足迹日期被页面重置，正在重新设置。');
        }
        if (!usable(button)) return waiting('正在等待足迹查询按钮。');
        if (button.matches('.ant-btn-loading, [aria-busy="true"]')) return waiting('正在等待上一轮足迹查询结束。');
        for (const region of config.regions.filter(region => region.stage === 'footprint' && region.revision)) {
          stage.baseline[region.id] = readRevision(region);
        }
        if (qax) {
          stage.footBefore = qaxFootReceipt();
          stage.footStable = undefined;
          stage.footScroll = undefined;
          stage.footPage = undefined;
          stage.footComplete = false;
          stage.footLoadingSeen = false;
          watchQuery(button, 'footprint');
        }
        const step = transitionClick(button, 'foot-wait', '正在发起足迹查询。');
        if (qax && !step.ok) {
          stage.footObscuredSince ??= Date.now();
          if (Date.now() - stage.footObscuredSince < 1500) return waiting('正在等待足迹搜索按钮解除遮挡。');
        }
        return step;
      }
      case 'foot-wait':
        if (qax) {
          if (qaxLoading('搜索')) {
            stage.footLoadingSeen = true;
            return waiting('正在等待足迹查询结果。');
          }
          if (!matches(footprint())) {
            if (stage.footRetries >= 2) return failure('足迹日期多次被页面重置。');
            stage.footRetries = (stage.footRetries ?? 0) + 1;
            stage.phase = 'foot-fields';
            return waiting('足迹日期被页面重置，正在重新设置并搜索。');
          }
          const result = qaxFootReceipt();
          if (!result) return waiting('正在定位足迹结果区。');
          if (!qaxDeviceCompatible()) return waiting('正在核对足迹对应的设备号。');
          if (!result.empty && !result.timestamps.length) return waiting('正在定位足迹结果行。');
          if (!result.empty && !result.timestamps.every(timeInRange)) return waiting('足迹中有时间无法核对或超出所选范围。');
          const changed = stage.queries?.footprint?.complete || result.fingerprint !== stage.footBefore?.fingerprint ||
            result.empty && (stage.footLoadingSeen || !stage.footBefore?.empty);
          if (!changed) return waiting('正在等待足迹搜索后的内容变化。');
          const mapping = config.regions.find(region => region.stage === 'footprint');
          stage.receipts[mapping.id] = true;
          const { root, more, lastRow, fingerprint, timestamps } = result;
          const loading = loadingMore(more) || Boolean(mapping.loading && root.matches(mapping.loading));
          if (loading) {
            stage.footStable = undefined;
            return waiting('正在等待更多足迹加载。');
          }
          const page = stage.footPage;
          const count = timestamps.length;
          const noPageGrowth = page && count <= page.count;
          if (noPageGrowth && Date.now() - page.clickedAt < 4500) {
            return waiting('正在等待更多足迹加载。');
          }
          if (lastRow && (stage.footScroll?.root !== root || stage.footScroll?.count !== count)) {
            scrollFootprint(root, lastRow);
            stage.footScroll = { root, count };
            stage.footStable = undefined;
            return waiting('正在滚动足迹列表以加载剩余记录。');
          }
          const moreState = !more ? 'absent' : disabledMore(more) ? 'disabled' : 'available';
          if (!stable('footStable', moreState + '\n' + fingerprint)) return waiting('正在等待足迹结果稳定。');
          if (moreState === 'available' && usable(more) && !noPageGrowth) {
            stage.footPage = { count, clickedAt: Date.now() };
            return advance(more, '正在加载剩余的足迹。');
          }
          // A control can briefly disappear while its request is pending.
          stage.footComplete = moreState !== 'available' && !noPageGrowth;
        }
        if (!matches(footprint())) return failure('足迹筛选条件在评测期间发生变化。');
        if (!qax && (!stageReady('top') || !stageReady('footprint'))) return waiting('正在等待与本设备匹配的完整查询。');
        stage.phase = 'ready';
        return { ok: true };
      default:
        return { ok: stage.phase === 'ready' };
    }
  }

  if (action === 'fill') {
    globalThis.badcaseWorkflowStop?.();
    const result = fill(top());
    if (!result.ok || !workflow) return { ...result, baseline: revisions(),
      ...(result.ok && { message: '筛选已回读一致。' + (config.filters.id ? '请在页面发起查询。' : '检查时定位商品。') }) };

    const state = { id: workflowId, queried: false, footprintFilled: false, baseline: {} };
    const click = event => {
      const button = selectOne(document, workflow.query);
      if (!event.isTrusted || !button || !event.composedPath().includes(button) ||
          button.matches(':disabled, [aria-disabled="true"]')) return;
      state.queried = matches(top());
      state.footprintFilled = false;
      state.baseline = revisions();
      if (!globalThis.badcaseReviewInvalidate?.()) {
        chrome.runtime.sendMessage({ type: 'query-changed', workflowId }).catch(() => {});
      }
    };
    const onTopChange = event => {
      if (top().some(control => control.input === event.target) && !matches(top())) {
        state.queried = state.footprintFilled = false;
      }
    };
    globalThis.badcaseWorkflow = state;
    globalThis.badcaseWorkflowStop = () => {
      document.removeEventListener('click', click, true);
      document.removeEventListener('input', onTopChange, true);
      document.removeEventListener('change', onTopChange, true);
      globalThis.badcaseWorkflow = globalThis.badcaseWorkflowStop = undefined;
    };
    document.addEventListener('click', click, true);
    document.addEventListener('input', onTopChange, true);
    document.addEventListener('change', onTopChange, true);
    return { ok: true, message: '顶部日期和 ID 已核对。请点击页面的「查询」，再填写用户足迹日期。' };
  }

  if (action === 'auto-check') {
    if (stage.phase !== 'ready') return failure('本设备的自动查询尚未完成。');
    if (qax && config.session?.cards) {
      const mapping = config.regions.find(region => region.id === config.session.cards.region);
      const region = mapping && resolveRegion(mapping);
      if (!mapping?.group || !mapping.rowTime || !region) return failure('前两刷推荐结果无法定位，本次未生成判定。');
      const groups = [...region.querySelectorAll(mapping.group.selector)].filter(isVisible)
        .map(node => ({ id: readText(within(node, mapping.group.heading), mapping.group.extract),
          time: readText(within(node, mapping.rowTime.selector), mapping.rowTime.extract), rows: rowNodesIn(node, mapping) }))
        .filter(group => group.id && timeInRange(group.time)).sort((a, b) => a.time.localeCompare(b.time)).slice(0, brushLimit);
      if (!groups.length) return failure('未取得本次时间范围内的推荐刷次。');
    }
    baseline = stage.baseline;
    receiptConfirmed = completeConfirmed = recommendationCompleteConfirmed = false;
  } else if (workflow) {
    if (!workflow.footprint) return { ok: false, message: '顶部控件已绑定。请展开用户足迹并绑定两处足迹日期。' };
    const stage = globalThis.badcaseWorkflow;
    if (!workflowId || stage?.id !== workflowId || !stage.queried || !matches(top())) {
      return { ok: false, message: '请先通过侧栏填写顶部条件，再点击页面的「查询」。' };
    }
    if (action === 'footprint') {
      const topRegions = config.regions.filter(region => region.stage !== 'footprint');
      if (topRegions.some(region => region.loading && selectOne(document, region.region)?.matches(region.loading))) {
        return { ok: false, message: '顶部查询仍在加载，完成后再填足迹日期。' };
      }
      const all = [...top(), ...footprint()];
      if (!validControls(all)) return { ok: false, message: '请展开用户足迹并核对两处日期的控件映射。' };
      const beforeFill = revisions();
      const result = fill(footprint());
      if (result.ok && !stage.footprintFilled) {
        for (const region of config.regions.filter(region => region.stage === 'footprint' && region.revision)) {
          stage.baseline[region.id] = beforeFill[region.id];
        }
      }
      stage.footprintFilled = result.ok;
      return result.ok ? { ok: true, message: '两处日期已填写。请通过页面原有控件完成足迹查询后检查。' } : result;
    }
    if (!stage.footprintFilled) return { ok: false, message: '请先填写用户足迹日期。' };
    baseline = stage.baseline;
  }

  const mapped = workflow ? [...top(), ...footprint()] : top();
  const controlsMatch = () => matches(mapped);
  if (!controlsMatch()) {
    return { ok: false, message: '页面筛选值与侧栏输入不一致，请重新填入并查询。' };
  }

  if (workflow && !config.regions.length) {
    return { ok: false, message: '两处日期已核对。绑定结果区和本地规则后才可判定。' };
  }
  const mappedRegions = config.regions.map(mapping => ({ mapping, region: resolveRegion(mapping) }));
  const regionCounts = new Map();
  for (const { region } of mappedRegions) regionCounts.set(region, (regionCounts.get(region) ?? 0) + 1);

  function readRegion({ mapping, region }) {
    const record = { id: mapping.id, label: mapping.label, required: mapping.required };
    const unknown = reason => ({ ...record, status: '无法确认', reason });
    if (!region || regionCounts.get(region) > 1 || !isVisible(region)) {
      return unknown('结果区无法唯一定位或不可见。');
    }
    if (mapping.loading && region.matches(mapping.loading)) {
      return { ...record, status: '查询中', reason: '页面仍在加载。' };
    }
    if (!region.matches(mapping.ready)) return unknown('结果区尚未就绪。');
    if (mapping.contentReceipt && (!stage?.receipts?.[mapping.id] || !qaxDeviceCompatible())) {
      return unknown('当前结果无法确认属于此次输入。');
    }
    if (mapping.manualReceipt && !receiptConfirmed) return unknown('请先确认当前结果属于本次查询。');
    if (Object.entries(mapping.applied).some(([key, attribute]) =>
      region.getAttribute(attribute) !== values.applied[mapping.id][key])) {
      return unknown('当前结果无法确认属于此次输入，请完成页面查询。');
    }
    if (mapping.revision) {
      const current = region.getAttribute(mapping.revision);
      if (!current?.trim() || (Object.hasOwn(baseline, mapping.id) && baseline[mapping.id] === current)) {
        return unknown('结果区未确认新的查询批次，请完成页面查询。');
      }
    }
    let rowNodes = rowNodesIn(region, mapping);
    const empty = mapping.empty && region.matches(mapping.empty);
    if (rowNodes.length && empty) return unknown('空结果信号与已读取行冲突。');
    if (!rowNodes.length && !empty && !mapping.legacyEmpty) return unknown('缺少明确空结果信号。');

    const groupNodes = mapping.group ? [
      ...(region.matches(mapping.group.selector) ? [region] : []),
      ...region.querySelectorAll(mapping.group.selector)
    ].filter(isVisible) : [];
    const groupKeys = groupNodes.map(node => mapping.group.heading
      ? readText(within(node, mapping.group.heading), mapping.group.extract)
      : node.getAttribute(mapping.group.key)?.trim());
    const keyCounts = new Map();
    for (const key of groupKeys) keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
    const groupIds = new Map(groupNodes.map((node, index) => {
      const key = groupKeys[index];
      return [node, key && (mapping.group?.merge || keyCounts.get(key) === 1) ? key : undefined];
    }));
    const groupPositions = new Map();
    const fieldsToRead = Object.entries(mapping.fields).map(([key, field]) => [key, field,
      field.textValues?.map(({ pattern, value }) => ({ pattern: new RegExp(pattern, 'u'), value })) ?? []]);
    const recommendation = mapping.id === config.session?.cards.region;
    if (qax && recommendation && mapping.group && mapping.rowTime) {
      const groups = [...region.querySelectorAll(mapping.group.selector)].filter(isVisible)
        .map(node => ({ node, id: readText(within(node, mapping.group.heading), mapping.group.extract),
          time: readText(within(node, mapping.rowTime.selector), mapping.rowTime.extract) }))
        .filter(group => group.id && timeInRange(group.time)).sort((a, b) => a.time.localeCompare(b.time));
      const selectedIds = new Set([...new Map(groups.map(group => [group.id, group])).keys()].slice(0, brushLimit));
      const selectedRows = new Set(groups.filter(group => selectedIds.has(group.id))
        .flatMap(group => rowNodesIn(group.node, mapping)));
      rowNodes = rowNodes.filter(row => selectedRows.has(row));
    }
    const compareImages = recommendation && automatic?.image && (qax ||
      stage?.modelImages || config.session.rules.some(rule => rule.type === 'similarityOrRate'));
    const rows = rowNodes.map((row, index) => {
      const fields = Object.fromEntries(fieldsToRead.map(([key, fieldMap, textValues]) => {
        const node = within(row, fieldMap.selector);
        if (node && isVisible(node)) {
          const value = readText(node);
          const match = textValues.find(entry => entry.pattern.test(value));
          return [key, match ? match.value : readText(node, fieldMap.extract)];
        }
        if (!row.querySelector(fieldMap.selector) && fieldMap.missing && selectOne(row, fieldMap.missing)) {
          return [key, ''];
        }
        return [key, null];
      }));
      if (qax && mapping.stage === 'footprint') {
        fields.observedPrice = readText(row, '价格\\s*[:：]\\s*[¥￥]?\\s*(\\d+(?:\\.\\d+)?)\\s*(?=月销|热度|行为|时间)');
        fields.observedTitle = readText(row.querySelector('.goods_name_one, .goods_name, [data-field="title"]')) || readText(row, '(?:商品名称|商品标题|标题)\\s*[:：]\\s*([^\\n【]+)');
        fields.searchQuery = readText(row, '搜索词\\s*[:：]\\s*([^\\n【]+?)(?=行为|时间|$)');
        fields.observedSize = readText(row, '(?:鞋码|尺码)\\s*[:：]\\s*([^,，;；\\n【]+)');
        fields.color = readText(row, '(?:配色ID|配色id|配色 Id)\\s*[:：]\\s*([a-zA-Z0-9_-]+)');
        const rowText = textOf(row);
        if (/行为\s*[:：]\s*(?:购买|已购|订单)|订单状态\s*[:：]/.test(rowText)) fields[config.session?.events?.action ?? 'action'] = 'order';
        const orderAction = fields[config.session?.events?.action ?? 'action'];
        if (['buy', 'purchase', 'order'].includes(orderAction)) {
          fields.orderValid = /已取消|已关闭|全额退款|待支付|未支付|待付款|支付失败/.test(rowText) ? false
            : /已支付|已付款|已购|交易成功|已完成|待发货|待收货|行为\s*[:：]\s*购买/.test(rowText) || ['buy', 'purchase'].includes(orderAction) ? true : null;
        }

      }
      if (qax && recommendation) {
        fields.specification = readText(row, '(?:规格|SKU)\\s*[:：]\\s*([^\\n【]+)');
        fields.monthlySales = readText(row, '月销\\s*[:：]?\\s*(\\d+)');
        fields.keyNewProduct = /行业重点新品/.test(textOf(row)) ? true : undefined;
      }
      const product = mapping.product ? within(row, mapping.product) : null;
      const groupNode = mapping.group ? row.closest(mapping.group.selector) : null;
      const time = mapping.rowTime ? within(mapping.rowTime.fromGroup ? groupNode : row, mapping.rowTime.selector) : null;
      const group = groupIds.get(groupNode);
      const groupPosition = group ? (groupPositions.get(group) ?? 0) + 1 : undefined;
      if (group) groupPositions.set(group, groupPosition);
      return {
        position: index + 1, groupPosition, id: readText(product, mapping.productExtract) || (qax && mapping.stage === 'footprint' ? readText(row, '商品[iI][dD]\\s*[:：]\\s*([a-zA-Z0-9_-]+)') : null),
        time: readText(time, mapping.rowTime?.extract), group, fields
      };
    });
    if (compareImages) {
      const firstGroups = new Set(rows.filter(row => row.group && timeInRange(row.time))
        .sort((a, b) => a.time.localeCompare(b.time)).map(row => row.group));
      const selected = new Set([...firstGroups].slice(0, brushLimit));
      rows.forEach((row, index) => {
        if (selected.has(row.group)) row.image = readCardImage(rowNodes[index]);
      });
    }
    const qaxFootprint = qax && mapping.contentReceipt && mapping.stage === 'footprint';
    const more = qaxFootprint && footprintMore(region);
    const incomplete = Boolean(mapping.incomplete && region.matches(mapping.incomplete) ||
      qaxFootprint && (!stage.footComplete || more && (loadingMore(more) || !disabledMore(more))));
    const manualComplete = mapping.manualComplete && receiptConfirmed;
    return {
      ...record, status: rows.length ? '已读取' : '已确认空结果',
      complete: !incomplete && (!rows.length || Boolean(mapping.contentReceipt && !recommendation) || Boolean(mapping.complete && region.matches(mapping.complete)) ||
        Boolean(!recommendation && manualComplete && completeConfirmed)),
      ...(recommendation && { scopeComplete: Boolean((mapping.contentReceipt && action === 'auto-check' && stage.receipts[mapping.id] && !incomplete) ||
        (manualComplete && recommendationCompleteConfirmed)) }),
      timeFormat: mapping.rowTime?.format,
      coverageStart: mapping.coverageFromFilter ? values.footprint.start
        : mapping.coverageStart ? region.getAttribute(mapping.coverageStart) : undefined,
      coverageFormat: mapping.coverageFromFilter ? workflow.footprint.format : mapping.coverageFormat,
      groups: [...new Set(groupIds.values())].filter(Boolean), rows
    };
  }

  const regions = mappedRegions.map(readRegion);
  // Verify after injection returns and invalidate for changes to mapped page evidence.
  const href = location.href;
  const regionMappingsMatch = () => mappedRegions.every(({ mapping, region }) =>
    resolveRegion(mapping) === region);
  const inputs = new Set(mapped.map(({ input }) => input));
  const stop = () => {
    observer.disconnect();
    document.removeEventListener('input', onInput, true);
    document.removeEventListener('change', onInput, true);
    navigation.removeEventListener('currententrychange', invalidate);
    globalThis.badcaseReviewStop = undefined;
    globalThis.badcaseReviewVerify = undefined;
    globalThis.badcaseReviewInvalidate = undefined;
  };
  const invalidate = () => {
    stop();
    chrome.runtime.sendMessage({ type: 'invalidate-review', checkId }).catch(() => {});
    return true;
  };
  const onInput = event => {
    if (inputs.has(event.target)) invalidate();
  };
  const observer = new MutationObserver(records => {
    if (!controlsMatch() || !regionMappingsMatch() || records.some(({ target }) =>
      inputs.has(target) || mappedRegions.some(({ region }) => region?.contains(target)))) invalidate();
  });
  observer.observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true
  });
  document.addEventListener('input', onInput, true);
  document.addEventListener('change', onInput, true);
  navigation.addEventListener('currententrychange', invalidate);
  globalThis.badcaseReviewStop = stop;
  globalThis.badcaseReviewInvalidate = invalidate;
  globalThis.badcaseReviewVerify = id => id === checkId && location.href === href && controlsMatch() && regionMappingsMatch();
  const profile = qax && action === 'auto-check' && qaxDeviceMatches() ? readQaxProfile() : undefined;
  return { ok: true, id: values.id, regions, ...(profile && { profile }) };
}
