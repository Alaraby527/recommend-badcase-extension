import { assessDevice } from './batch.mjs';
import { deviceDisplayStatus, reportStatusLabel } from './conclusion.mjs';
import { validateInput } from './review.mjs';
import { validateConfig } from './config.mjs';
import { evaluate } from './engine.mjs';
import { evaluateSession } from './session.mjs';
import { interactWithPage, pageInputs } from './page.mjs';
import { loadModelSettings, modelSettingsKey } from './model.mjs';
import { ruleCriteria } from './rule-criteria.mjs';

const get = id => document.getElementById(id);
const controls = ['id', 'start', 'end'].map(get);
const completenessControls = ['complete', 'recommendation-complete'].map(get);
const operation = get('operation');
const report = get('report');
const mountId = location.hash.slice(1);
let config;
let busy = true;
let revision = 0;
let context;
let checkId;
let baseline = {};
let workflowId;
let visualReview;
let batch;
let modelAvailable = false;
let reviewControl = 0;
let progressState;
let progressTimer;

function updateBatchProgress(update) {
  if (typeof update === 'string') update = { phase: '评测', message: update };
  const phaseChanged = update.phase && update.phase !== progressState?.phase;
  progressState = { ...(phaseChanged ? { rules: undefined, completed: undefined, total: undefined } : progressState),
    ...update, receivedAt: performance.now() };
  get('batch-progress').hidden = false;
  get('progress-phase').textContent = progressState.phase ?? '评测中';
  get('progress-message').textContent = progressState.message ?? '';
  const rules = get('progress-rules');
  rules.hidden = !progressState.rules;
  rules.textContent = progressState.rules ? `当前模型任务：${progressState.rules}` : '';
  const bar = get('progress-bar');
  if (Number.isFinite(progressState.completed) && Number.isFinite(progressState.total) && progressState.total > 0) {
    bar.max = progressState.total;
    bar.value = progressState.completed;
  } else {
    bar.removeAttribute('value');
  }
  const timings = get('progress-timings');
  const entries = Object.entries(progressState.timings ?? {});
  timings.hidden = entries.length === 0;
  timings.textContent = entries.length ? `阶段耗时：${entries.map(([name, ms]) => `${name} ${formatSeconds(ms)}`).join(' · ')}` : '';
  renderProgressElapsed();
}

function formatSeconds(ms) {
  return `${(ms / 1000).toFixed(1)} 秒`;
}

function renderProgressElapsed() {
  if (!progressState) return;
  const ms = (progressState.elapsedMs ?? 0) + performance.now() - progressState.receivedAt;
  get('progress-elapsed').textContent = formatSeconds(ms);
}

function setBusy(value) {
  busy = value;
  for (const id of ['fill', 'footprint', 'check']) get(id).disabled = busy || !config || !context;
  for (const control of [...controls, get('devices')]) control.disabled = busy;
  get('start-batch').disabled = busy || !config || !context;
  get('cancel-batch').hidden = !batch;
  get('settings').disabled = !context || Boolean(batch);
  get('review-visual').disabled = busy || !visualReview;
  get('profile').disabled = busy;
  get('use-model').disabled = busy || !modelAvailable;
  get('receipt').disabled = busy;
  for (const control of completenessControls) control.disabled = busy || !get('receipt').checked;
}

function resetReceipt() {
  get('receipt').checked = false;
  for (const control of completenessControls) {
    control.checked = false;
    control.disabled = true;
  }
}

function clearVisualReview() {
  visualReview = undefined;
  get('visual').hidden = true;
  get('visual-cards').replaceChildren();
  get('pairs').value = '';
  get('reviewed').checked = false;
}

function invalidate(message) {
  revision++;
  checkId = undefined;
  report.hidden = true;
  report.replaceChildren();
  delete report.dataset.status;
  operation.textContent = message;
}

function textNode(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function renderEvidence(sections, area, position) {
  const wrapper = document.createElement('div');
  if (position) wrapper.append(textNode('p', position, 'meta'));
  if (!sections?.length) return wrapper;
  const details = document.createElement('details');
  details.className = 'rule-evidence';
  const unit = sections.every(section => section.unit === '坑位') ? '个坑位' : '条记录';
  const count = sections.reduce((total, section) => total + section.rows.length, 0);
  details.append(textNode('summary', count ? `查看证据（${count} ${unit}）` : '查看证据（空集合）'));
  for (const section of sections) {
    const scope = [section.area ?? area, ...section.scope].filter(Boolean).join(' · ');
    details.append(textNode('p', scope, 'evidence-source'));
    if (section.summary) details.append(textNode('p', section.summary, 'meta'));
    if (!section.rows.length) continue;
    const table = document.createElement('table');
    table.setAttribute('aria-label', scope);
    const header = table.createTHead().insertRow();
    for (const label of [section.unit, '商品 ID', '实际字段']) {
      const cell = textNode('th', label);
      cell.scope = 'col';
      header.append(cell);
    }
    const body = table.createTBody();
    for (const row of section.rows) {
      const line = body.insertRow();
      const key = textNode('th', row.position);
      key.scope = 'row';
      if (row.matched) {
        line.className = 'evidence-match';
        key.append(textNode('div', '达标'));
      }
      const fields = document.createElement('td');
      for (const [label, value] of row.fields) {
        fields.append(textNode('div', `${label} · ${value ?? '无法读取'}`));
      }
      line.append(key, textNode('td', row.id || '未读取'), fields);
    }
    details.append(table);
  }
  wrapper.append(details);
  return wrapper;
}

function renderComparison(expected, actual, hit, batchView = false) {
  const comparison = document.createElement('dl');
  comparison.className = 'rule-comparison';
  for (const [label, value, className] of [
    [hit || batchView ? '不通过条件' : '判定条件', hit ? expected + '，即触发。' : expected, 'rule-condition'],
    ['实际情况', actual, 'rule-observed']
  ]) {
    const field = document.createElement('div');
    field.className = className;
    field.append(textNode('dt', label), textNode('dd', value));
    comparison.append(field);
  }
  return comparison;
}

function renderRuleCard(check, headingTag, problem, batchView = false, modelReview, confirmModel, refresh) {
  const { status, rule, reason, result, evidenceSections, area, position } = check;
  const hit = status === '命中 Badcase';
  const card = document.createElement(batchView ? 'details' : 'section');
  card.className = hit ? 'rule-card triggered-rule' : 'rule-card';
  card.dataset.status = status;
  // Batch results should expose the concrete rule evidence immediately. The
  // device row and the group are already collapsible, so a second collapsed
  // rule card made the report look like it only contained a generic status.
  if (batchView && status !== '未命中') card.open = true;
  const heading = document.createElement(batchView ? 'summary' : 'header');
  heading.className = 'rule-heading';
  const title = document.createElement('div');
  title.className = 'rule-title';
  const category = problem?.category ?? (rule.scope === 'item' ? '商品item' : '用户list');
  const assessment = problem?.assessment ?? rule.assessment;
  if (batchView) {
    const label = assessment === '商品质量' ? '商品信息' : assessment ?? category;
    const badge = textNode('span', label, 'rule-category');
    badge.dataset.category = label;
    const name = textNode('span', `${rule.id} ${rule.name}`, 'rule-name');
    title.append(badge, textNode('span', ' – ', 'rule-separator'), name);
    heading.append(title);
    const description = hit
      ? (result?.branches?.find(branch => branch.matches)?.actual ?? check.actual ?? result?.actual)
      : reason ?? result?.branches?.find(branch => branch.matches === null)?.reason ?? result?.actual;
    if (description) heading.append(textNode('span', description, 'rule-summary'));
  } else {
    title.append(textNode(headingTag, `${rule.id} ${rule.name}`), textNode('span', hit ? '已触发' : status, 'rule-status'));
    const fields = document.createElement('dl');
    fields.className = 'rule-classification';
    fields.append(textNode('dt', '问题大类'), textNode('dd', category));
    if (assessment) fields.append(textNode('dt', '问题评估'), textNode('dd', assessment));
    heading.append(title, fields);
  }
  card.append(heading);

  const body = document.createElement('div');
  body.className = 'rule-body';
  if (reason && !batchView) body.append(textNode('p', reason, 'rule-reason'));
  if (!hit && area) body.append(textNode('p', area, 'meta'));
  if (result?.manualDecision) {
    body.append(renderComparison(ruleCriteria[rule.id] ?? result.expected, result.actual, hit, batchView));
    const prior = result.automaticResult;
    if (prior) body.append(textNode('p', `原自动检查：${prior.status}。${prior.actual ?? ''} ${prior.reason ?? ''}`, 'meta'));
  } else if (result?.branches) {
    for (const branch of result.branches) {
      const section = document.createElement('section');
      section.className = 'rule-branch';
      const title = document.createElement('div');
      title.className = 'rule-branch-title';
      const status = branch.matches === null ? '存疑' : branch.matches ? '命中' : '未命中';
      const badge = textNode('span', status);
      badge.dataset.status = status;
      title.append(textNode('strong', branch.name), badge);
      section.append(title, renderComparison(branch.expected, branch.actual, false, batchView));
      if (branch.reason) section.append(textNode('p', branch.reason, 'rule-reason'));
      if (branch.evidenceSections?.length) section.append(renderEvidence(branch.evidenceSections, area));
      body.append(section);
    }
  } else if (result) body.append(renderComparison(ruleCriteria[rule.id] ?? result.expected, check.actual ?? result.actual, hit, batchView));
  if (check.exception) body.append(textNode('p', `例外条件为 ${check.exception.expected}，实际值为 ${check.exception.actual}。`));
  if (check.range) body.append(textNode('p', check.range, 'meta'));
  if (!result?.branches && (position || evidenceSections?.length)) {
    body.append(renderEvidence(evidenceSections, area, position));
  }
  if (batchView && result?.modelScores?.length) {
    body.append(renderModelAssessments(check, modelReview, confirmModel, refresh));
  }
  card.append(body);
  return card;
}

function renderModelAssessments(check, modelReview, confirmModel, refresh) {
  const reviews = check.result.modelScores;
  const group = document.createElement('details');
  group.className = 'inline-model-review';
  group.open = true;
  group.append(textNode('summary', `模型复核 · ${reviews.length} 项`));
  const brushes = Map.groupBy(reviews, item => item.brush);
  const hasUnresolved = reviews.some(item => item.matches === null);
  for (const [brush, items] of brushes) {
    const brushGroup = document.createElement('section');
    brushGroup.className = 'inline-model-brush';
    brushGroup.append(textNode('h5', `第 ${brush} 刷 · 首荐列表`));
    for (const item of items) {
      const entry = document.createElement('details');
      entry.className = 'inline-model-item';
      entry.open = item.matches === null;
      const scope = item.slot !== null ? `第 ${item.slot} 坑` : '本刷列表';
      const verdict = item.matches === null ? '待复核' : item.matches ? '不通过' : '通过';
      const verdictLine = textNode('p', `${scope} · ${verdict}${item.rule === '06' ? ` · 价格等级 ${item.priceLevel ?? '未知'} / 置信 ${item.confidence ?? '未知'}` : ''}`, 'model-verdict');
      verdictLine.dataset.status = verdict;
      const title = document.createElement('div');
      title.className = 'model-result-title';
      title.append(verdictLine, textNode('span', `${item.rule} ${ruleCriteria[item.rule] ?? ''}`));
      const summary = document.createElement('summary');
      summary.append(title);
      entry.append(summary, textNode('p', item.reason, 'rule-reason'));
      if (item.gateReason) entry.append(textNode('p', item.gateReason, 'meta'));
      const evidence = document.createElement('details');
      evidence.append(textNode('summary', '查看核对事实'));
      evidence.append(textNode('pre', modelFacts(item, modelReview?.evidence), 'model-facts'));
      entry.append(evidence);
      if (item.missing?.length) entry.append(textNode('p', `缺少：${item.missing.join('；')}`, 'meta'));
      // Keep already confirmed items editable while another model item is
      // unresolved; once the whole model set is resolved, remove the forms.
      if (confirmModel && (item.matches === null || item.manual && hasUnresolved)) {
        const index = modelReview.assessments.indexOf(item);
        entry.append(renderDecisionForm({
          scope: '模型结论不确定，请只核对本项缺失或有歧义的证据。',
          confirmed: item.manual ? item.matches : undefined,
          pair: ['09', '10', '12'].includes(item.rule) ? item.slots : null,
          pairCount: item.rule === '12' ? 3 : 2,
          commit: (matches, pair) => {
            confirmModel(index, matches, pair);
            refresh();
          }
        }));
      }
      brushGroup.append(entry);
    }
    group.append(brushGroup);
  }
  return group;
}

function renderRuleCards(findings, headingTag) {
  const list = document.createElement('div');
  list.className = 'rule-cards';
  for (const problem of findings.problems) {
    for (const check of problem.hits) list.append(renderRuleCard(check, headingTag, problem));
  }
  for (const check of findings.checks) {
    if (check.status === '存疑') list.append(renderRuleCard(check, headingTag));
  }
  return list;
}

function renderCheck(check, modelReview, confirmModel, refresh) {
  const { status, rule, reason, result, position, range, evidence, evidenceSections, area, object, exception } = check;
  const details = document.createElement('details');
  details.append(textNode('summary', `${status} · ${rule.id} ${rule.name}`),
    textNode('p', [area, object].filter(Boolean).join(' · '), 'meta'));
  if (reason) details.append(textNode('p', reason));
  if (result) {
    details.append(textNode('p', `条件为 ${result.expected}，实际值为 ${result.actual}。`));
  }
  if (exception) details.append(textNode('p', `例外条件为 ${exception.expected}，实际值为 ${exception.actual}。`));
  if (position) details.append(textNode('p', `证据位置为 ${position}。`, 'meta'));
  if (range) details.append(textNode('p', range, 'meta'));
  if (evidence) {
    for (const [field, value] of Object.entries(evidence)) {
      details.append(textNode('p', `${field}为 ${value}`, 'meta'));
    }
  }
  if (evidenceSections?.length) details.append(renderEvidence(evidenceSections, area));
  if (result?.modelScores?.length) details.append(renderModelAssessments(check, modelReview, confirmModel, refresh));
  return details;
}

function render(result, container = report) {
  container.dataset.status = result.status;
  container.replaceChildren(
    textNode('h2', reportStatusLabel(result.status, result)),
    textNode('p', `检查于 ${new Date().toLocaleString()} · 配置 ${config.version}`, 'meta')
  );
  if (result.reason) container.append(textNode('p', result.reason));
  if (result.areas.length) {
    const coverage = document.createElement('ul');
    coverage.className = 'coverage';
    for (const area of result.areas) {
      let count = '';
      if (area.assessedRequests != null && area.status === '已读取') {
        count = ` · 普通规则前两刷，26另含第三刷；已识别 ${area.assessedRequests} 刷、${area.read} 个坑位 · ${area.complete ? '评测范围完整' : '评测范围待确认'}`;
      } else if (area.rows) {
        count = ` · 已加载 ${area.read} 行${config.session ? '' : `，确认属于时间范围 ${area.rows.length} 行`} · ${area.complete ? '范围完整' : '当前已加载范围'}`;
      }
      const issues = [
        area.reason,
        area.timeUnknown && `${area.timeUnknown} 行时间不明`,
        area.unidentified && `${area.unidentified} 行商品 ID 不明`
      ].filter(Boolean).join(' · ');
      coverage.append(textNode('li', `${area.label} · ${area.status}${count}${issues ? ' · ' + issues : ''}`));
    }
    container.append(coverage);
  }
  if (config.session) {
    const rules = renderRuleCards(result, 'h3');
    if (rules.childElementCount) container.append(rules);
  }
  for (const problem of result.problems) {
    if (config.session && problem.hits.length) continue;
    const card = document.createElement('section');
    card.className = 'problem';
    const fields = document.createElement('dl');
    for (const [label, value] of [
      ['问题大类', problem.category], ['问题评估', problem.assessment], ['商品问题细分', problem.detail]
    ]) {
      fields.append(textNode('dt', label), textNode('dd', value));
    }
    if (problem.object) card.append(textNode('h3', problem.object));
    const descriptions = document.createElement('dd');
    for (const description of problem.descriptions) descriptions.append(textNode('p', description));
    fields.append(textNode('dt', '问题描述'), descriptions);
    card.append(fields);
    for (const check of problem.hits) card.append(renderRuleCard(check, 'h4', problem));
    container.append(card);
  }
  const otherChecks = result.checks.filter(check => check.status !== '命中 Badcase' &&
    (!config.session || check.status !== '存疑'));
  if (otherChecks.length) {
    const group = document.createElement('details');
    group.className = 'other-checks';
    group.open = otherChecks.some(check => ['存疑', '豁免', '未执行'].includes(check.status));
    group.append(textNode('summary', `其他规则结果 · ${otherChecks.length} 项`));
    for (const check of otherChecks) group.append(renderCheck(check));
    container.append(group);
  }
  container.hidden = false;
}

function showConfig(value) {
  batch?.abort();
  config = undefined;
  baseline = {};
  workflowId = undefined;
  resetReceipt();
  clearVisualReview();
  get('configuration').textContent = '尚未保存可用配置';
  try {
    if (value) config = validateConfig(value, selector => document.querySelector(selector), { allowRetiredMappings: true });
  } catch (error) {
    invalidate(error.message);
    return;
  }
  get('configuration').textContent = config
    ? `配置 ${config.version} · UTC${config.offset}`
    : '尚未保存本地配置';
  const staged = Boolean(config?.workflow);
  const automatic = Boolean(config?.workflow?.automatic);
  get('id-label').textContent = automatic ? '设备 ID' : staged ? '用户或设备 ID' : '商品 ID';
  get('id-label').htmlFor = automatic ? 'devices' : 'id';
  get('id').hidden = automatic;
  get('devices').hidden = !automatic;
  get('devices-format').hidden = !automatic;
  get('start-batch').hidden = !automatic;
  get('fill').hidden = get('check').hidden = automatic;
  get('footprint').hidden = !staged || automatic;
  get('fill').textContent = staged ? '填写顶部查询条件' : '填入查询条件';
  get('profile-field').hidden = !automatic && !config?.session?.rules.some(rule => rule.type === 'interest');
  get('model-field').hidden = config?.workflow?.automatic?.adapter !== 'qax';
  get('receipt-field').hidden = automatic || !config?.regions.some(region => region.manualReceipt);
  const recommendation = config?.session?.cards.region;
  const otherManualRegions = config?.regions.filter(region => region.manualComplete && region.id !== recommendation) ?? [];
  get('recommendation-complete-field').hidden = automatic || !config?.regions.some(region =>
    region.manualComplete && region.id === recommendation);
  get('complete-field').hidden = automatic || otherManualRegions.length === 0;
  get('complete-label').textContent = otherManualRegions.length === 1 && otherManualRegions[0].id === config?.session?.events?.region
    ? '已核对用户足迹的全部记录均已加载' : '已核对映射结果区的全部记录均已加载';
  const mode = config?.workflow?.automatic?.timePrecision;
  for (const id of ['start', 'end']) get(id).type = staged && mode !== 'minute' ? 'date' : 'datetime-local';
  markErrors({});
  invalidate(config ? '填写条件后即可操作。' : '请先在设置中保存配置。');
}

function markErrors(errors) {
  for (const { id } of [...controls, get('devices'), get('profile')]) {
    const error = get(id + '-error');
    error.textContent = errors[id] || '';
    error.hidden = !errors[id];
    get(id).setAttribute('aria-invalid', String(Boolean(errors[id])));
  }
}

async function run(action) {
  if (busy || !config || config.workflow?.automatic) return;
  const values = Object.fromEntries(controls.map(control => [control.id, control.value]));
  const { errors, filters } = validateInput(values, config.offset, Boolean(config.workflow));
  markErrors(errors);
  if (Object.keys(errors).length) {
    invalidate('请核对标出的输入。');
    get(Object.keys(errors)[0]).focus();
    return;
  }
  clearVisualReview();
  if (action !== 'check') resetReceipt();
  invalidate(action === 'check' ? '正在检查当前页…' : '正在填入筛选条件…');
  const currentRevision = revision;
  const currentConfig = config;
  const currentCheck = crypto.randomUUID();
  const valuesForPage = pageInputs(currentConfig, filters);
  if (action === 'fill') workflowId = crypto.randomUUID();
  checkId = currentCheck;
  setBusy(true);
  async function pageAction(name) {
    try {
      const [response] = await chrome.scripting.executeScript({
        target: { tabId: context.tabId, documentIds: [context.documentId] },
        func: interactWithPage,
        args: [name, currentConfig, valuesForPage, currentCheck, baseline, workflowId ?? null, get('receipt').checked,
          get('complete').checked, get('recommendation-complete').checked]
      });
      return response?.result;
    } catch {
      throw new Error('无法访问目标页，请检查站点授权或重新打开目标页。');
    }
  }

  try {
    const result = await pageAction(action);
    if (revision !== currentRevision) return;
    if (!result) throw new Error('页面状态已变化，请重试。');
    if (action !== 'check') {
      if (result.baseline) baseline = result.baseline;
      operation.textContent = result.message;
    } else {
      const profile = get('profile').value;
      const findings = currentConfig.session
        ? evaluateSession(result, currentConfig, filters, { pairs: [], reviewed: false, profile })
        : evaluate(result, currentConfig, filters);
      if (result.ok) {
        const verified = await pageAction('verify');
        if (revision !== currentRevision) return;
        if (!verified?.ok) {
          invalidate('页面筛选或结果已变化，请重新检查。');
          return;
        }
      }
      if (findings.visualCards?.length && currentConfig.session.rules.some(rule => rule.type === 'similarityOrRate')) {
        visualReview = { snapshot: result, config: currentConfig, filters, verify: () => pageAction('verify'),
          positions: new Set(findings.visualCards.map(card => card.position)) };
        get('visual-cards').replaceChildren(...findings.visualCards.map(card =>
          textNode('li', `第 ${card.position} 行 · 第 ${card.request} 刷 · 坑位 ${card.slot}${card.label ? ' · ' + card.label : ''}`)));
        get('visual').hidden = false;
      }
      render(findings);
      operation.textContent = result.ok ? '检查完成。' : result.message;
    }
  } catch (error) {
    if (revision === currentRevision) operation.textContent = error.message;
  } finally {
    setBusy(false);
  }
}

function renderFootprint(findings) {
  const { statistics, profile } = findings;
  const details = document.createElement('details');
  details.className = 'device-rule-group';
  details.append(textNode('summary', '用户画像与足迹统计', 'group-title'));
  if (profile && Object.keys(profile).length) {
    const fields = document.createElement('dl');
    for (const [name, value] of Object.entries(profile)) fields.append(textNode('dt', name), textNode('dd', value));
    details.append(fields);
  }
  if (statistics.reason) {
    details.append(textNode('p', statistics.reason, 'meta'));
    return details;
  }
  details.append(textNode('p', `${statistics.start} 至 ${statistics.end} · ${statistics.count} 条足迹 · ${statistics.complete ? '范围完整' : '当前已加载范围'}`, 'meta'));
  if (statistics.excluded) details.append(textNode('p', `${statistics.excluded} 条时间待核对或超出所选日期。`, 'meta'));
  for (const brush of statistics.brushes) {
    const overlap = brush.earlierCategories && brush.comparable
      ? `${brush.overlap}/${brush.comparable} 个可比商品坑位与该刷之前的足迹二级类目一致`
      : '当前查询范围内缺少该刷之前可对照的类目';
    details.append(textNode('p', `第 ${brush.number} 刷 · ${overlap}。`));
  }
  for (const [label, counts] of [['一级类目', statistics.l1], ['二级类目', statistics.l2], ['价格', statistics.prices]]) {
    if (!counts.length) continue;
    const group = document.createElement('details');
    group.append(textNode('summary', label));
    const entries = document.createElement('dl');
    for (const [name, count] of counts) {
      entries.append(textNode('dt', name), textNode('dd', `${count} 条（${(100 * count / statistics.count).toFixed(1)}%）`));
    }
    group.append(entries);
    details.append(group);
  }
  return details;
}

function renderDecisionForm({ scope, confirmed, pair = null, pairCount = 2, commit }) {
  const form = document.createElement('section');
  form.className = 'manual-decision';
  form.append(textNode('p', scope, 'meta'));
  if (confirmed !== undefined) form.append(textNode('p', `已人工确认：${confirmed ? '不通过' : '通过'}。可重新选择并确认更正。`, 'manual-result'));
  const choices = document.createElement('fieldset');
  choices.append(textNode('legend', '人工选择'));
  const name = `review-choice-${++reviewControl}`;
  const radios = [false, true].map(matches => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio'; input.name = name; input.value = matches ? 'fail' : 'pass';
    label.append(input, textNode('span', matches ? '不通过' : '通过'));
    choices.append(label);
    return input;
  });
  form.append(choices);
  const pairFields = document.createElement('div');
  pairFields.className = 'manual-pairs'; pairFields.hidden = true;
  const pairs = pair === null ? [] : Array.from({ length: pairCount }, (_, index) => {
    const label = document.createElement('label');
    label.textContent = `待核对坑位 ${index + 1}`;
    const input = document.createElement('input');
    input.type = 'number'; input.min = '0'; input.step = '1'; input.value = pair[index] ?? '';
    label.append(input); pairFields.append(label); return input;
  });
  if (pairs.length) form.append(pairFields);
  const button = textNode('button', '确认本项结论', 'outline');
  button.type = 'button'; button.disabled = true;
  const update = () => {
    pairFields.hidden = !radios[1].checked;
    button.disabled = !radios.some(input => input.checked);
  };
  radios.forEach(input => input.addEventListener('change', update));
  const message = textNode('p', '选择后点击确认，才会更新结论。未核清时请保留待确认。', 'meta');
  message.setAttribute('role', 'status');
  button.addEventListener('click', () => {
    if (!form.isConnected || busy) { message.textContent = '请在本批评测完成后确认。'; return; }
    if (!radios.some(input => input.checked)) return;
    try { commit(radios[1].checked, pairs.map(input => input.valueAsNumber)); }
    catch (error) { message.textContent = error.message; }
  });
  form.append(button, message);
  return form;
}

function modelFacts(item, evidence) {
  const brush = evidence?.brushes.find(brush => brush.brush === item.brush);
  const cards = brush?.cards.filter(card => item.slot === null || card.slot === item.slot) ?? [];
  const facts = [
    evidence?.shoeSize && `画像鞋码：${evidence.shoeSize}（仅辅助）`, evidence?.gender && `用户性别：${evidence.gender}`, evidence?.age && `年龄：${evidence.age}`,
    evidence?.region && `地区：${evidence.region}`, brush?.date && `推荐日期：${brush.date}`
  ].filter(Boolean);
  for (const card of cards) {
    facts.push(`第 ${card.slot} 坑：${card.title || '标题未读取'}；类目 ${card.category || '未读取'}；` +
      `图片${card.image ? '已读取' : '未读取'}${card.price != null ? `；推荐价 ${card.price}` : ''}` +
      (card.comparison ? `；参考最高价 ${card.comparison.maximum}（${card.comparison.reference}），` +
        `价差 ${card.comparison.difference}，倍数 ${card.comparison.ratio.toFixed(2)}` : ''));
  }
  if (item.rule === '06' && brush?.priceHistory) {
    const history = brush.priceHistory;
    facts.push(`价格样本范围：${history.start} 至 ${history.end} 前；${history.complete ? '已读范围完整' : '范围未确认完整'}。`);
    if (history.profilePrice) facts.push(`画像消费范围：${history.profilePrice.min ?? '下限未知'}–${history.profilePrice.max}；${history.profilePrice.window}。`);
    for (const [label, group] of [['购买行为商品价（非核验实付）', history.purchases], ['点击等互动商品价', history.interactions]]) {
      if (group) facts.push(`${label}：${group.count} 个样本，最低 ${group.min ?? '未知'}，中位 ${group.median ?? '未知'}，最高 ${group.max ?? '未知'}。`);
    }
  }
  if (['01', '02', '05', '18', '26'].includes(item.rule) && brush?.behavior) {
    const behavior = brush.behavior;
    facts.push(`行为摘要：${behavior.total ?? 0} 次；近14天点击${behavior.clicks14Complete ? '覆盖完整' : '覆盖不足'}。`);
    for (const group of behavior.groups ?? []) facts.push(`${group.action} × ${group.count}：${[group.title, group.query, group.category, group.size].filter(Boolean).join(' / ')}；近14天点击 ${group.clicks14Days} 次。`);
  }
  for (const tool of item.toolEvidence ?? []) facts.push(`工具 ${tool.name}：${tool.available ? [tool.date, tool.region, tool.weekday, tool.chineseCalendar,
    tool.minimumC != null ? `${tool.minimumC}–${tool.maximumC}°C` : '', tool.source].filter(Boolean).join('；') : tool.reason}`);
  return facts.join('\n') || '未取得可展示的商品事实，请在原页面核对。';
}

function appendDevice(groups, id, deviceResult, existingRow) {
  const { status, findings, modelReview, error, confirmModel, confirmRule } = deviceResult;
  const displayStatus = deviceDisplayStatus(status, findings);
  const row = existingRow ?? groups.get(displayStatus).insertRow();
  const wasOpen = existingRow?.querySelector('.device-details')?.open;
  row.replaceChildren();
  row.className = 'device';
  row.dataset.device = id;
  row.dataset.status = displayStatus;
  const details = document.createElement('details');
  details.className = 'device-details';
  details.open = Boolean(wasOpen);
  const summary = document.createElement('summary');
  summary.setAttribute('aria-label', `${id}，${displayStatus}`);
  summary.append(textNode('span', id), textNode('span', displayStatus, 'device-status'));
  const body = document.createElement('div');
  body.className = 'device-detail';
  if (findings) {
    if (findings.acquisition) {
      const read = findings.acquisition;
      body.append(textNode('p', `已读取 ${read.brushes} 刷、${read.cards} 个坑位；曝光 ${read.exposureRead}/${read.exposureExpected} 坑；图片 ${read.imagesRead}/${read.cards} 张。`, 'meta'));
    }
    const sections = [
      ['已触发', findings.checks.filter(check => check.status === '命中 Badcase'), false],
      ['未完成检查', findings.checks.filter(check => check.status === '存疑'), true],
      ['通过', findings.checks.filter(check => ['未命中', '豁免'].includes(check.status)), true],
      ['场景记录', findings.checks.filter(check => check.status === '已记录'), false],
      ['本次范围外', findings.checks.filter(check => check.status === '范围外'), true],
      ['未执行', findings.checks.filter(check => check.status === '未执行'), true]
    ];
    for (const [label, checks, collapsed] of sections) {
      if (!checks.length) continue;
      const section = document.createElement(collapsed ? 'details' : 'section');
      section.className = 'device-rule-group';
      section.dataset.group = label;
      if (collapsed && label === '未完成检查') section.open = true;
      section.append(textNode(collapsed ? 'summary' : 'h3', `${label} ${checks.length} 条`, 'group-title'));
      const cards = document.createElement('div');
      cards.className = 'rule-cards';
      for (const check of checks) {
        const refresh = () => appendDevice(groups, id, deviceResult, row);
        const card = renderRuleCard(check, 'h4', undefined, true, modelReview, confirmModel, refresh);
        if (confirmRule && !check.result?.modelScores?.length &&
            (check.status === '存疑' || check.result?.manualDecision)) {
          if (!check.result) card.append(renderComparison(ruleCriteria[check.rule.id] ?? check.rule.name, check.reason ?? '待核对', false, true));
          card.append(renderDecisionForm({
            scope: `确认范围：${check.rule.id} 整条规则。本次自动数据不足或尚未接入，请核对完整范围后再决定。` +
              (check.rule.id === '15' ? '场景问题仅记录，不独立判设备不通过。' : ''),
            confirmed: check.result?.manualDecision?.matches,
            commit: matches => { confirmRule(check.rule.id, matches); appendDevice(groups, id, deviceResult, row); }
          }));
        }
        cards.append(card);
      }
      section.append(cards);
      body.append(section);
    }
    if (findings.reason) body.append(textNode('p', findings.reason));
    if (modelReview?.pending && !modelReview.assessments?.length) {
      body.append(textNode('p', '本地规则已先完成，正在核对规则未能直接判定的项目。', 'meta'));
    }
    if (modelReview?.reason && !modelReview.assessments?.length) {
      body.append(textNode('p', `模型复核未完成：${modelReview.reason}`, 'meta'));
    }
    if (findings.statistics) body.append(renderFootprint(findings));
    if (displayStatus === '通过') {
      for (const problem of findings.problems) {
        for (const description of problem.descriptions) body.append(textNode('p', description));
      }
    }
  }
  if (error) body.append(textNode('p', error));
  details.append(summary, body);
  row.insertCell().append(details);
  report.hidden = false;
  return row;
}

async function startBatch() {
  if (busy || !config?.workflow?.automatic) return;
  const devices = [...new Set(get('devices').value.split(/[,，\n]+/).map(value => value.trim()).filter(Boolean))];
  const start = get('start').value;
  const end = get('end').value;
  const profile = get('profile').value;
  const useModel = !get('model-field').hidden && get('use-model').checked;
  const dayRange = config.workflow.automatic.timePrecision === 'day';
  const { filters, errors } = validateInput({ id: devices[0] ?? '', start, end }, config.offset, dayRange);
  if (errors.id) {
    errors.devices = '请输入设备 ID。';
    delete errors.id;
  }
  if (!['new', 'existing'].includes(profile)) errors.profile = '请选择本批用户类型。';
  markErrors(errors);
  if (Object.keys(errors).length) {
    invalidate('请核对标出的输入。');
    get(Object.keys(errors)[0]).focus();
    return;
  }

  invalidate('正在开始评测…');
  const table = document.createElement('table');
  table.className = 'device-table';
  table.setAttribute('aria-label', '设备评测结果');
  const column = textNode('th', '设备 ID');
  column.scope = 'col';
  column.append(textNode('span', '评测状态'));
  table.createTHead().insertRow().append(column);
  const rows = table.createTBody();
  const groups = new Map(['评测中', '待评测', '不通过', '存疑', '通过', '未执行', '范围外', '评测失败', '已取消'].map(status => [status, rows]));
  const deviceRows = new Map();
  report.append(table);
  const controller = new AbortController();
  const currentConfig = config;
  batch = controller;
  setBusy(true);
  const { signal } = controller;
  progressState = undefined;
  get('batch-progress').hidden = false;
  updateBatchProgress({ phase: '准备', message: '准备开始顺序评测。', elapsedMs: 0, timings: {} });
  clearInterval(progressTimer);
  progressTimer = setInterval(renderProgressElapsed, 250);
  let processed = 0;
  let activeIndex = -1;
  for (const id of devices) {
    deviceRows.set(id, appendDevice(groups, id, { status: '待评测' }));
  }
  try {
    let model;
    let modelReason;
    if (useModel) {
      try {
        model = await loadModelSettings();
        if (!model) modelReason = '模型 API 尚未配置。';
      } catch (error) {
        modelReason = error.message;
      }
    }
    for (const [index, id] of devices.entries()) {
      signal.throwIfAborted();
      activeIndex = index;
      const row = deviceRows.get(id);
      await new Promise(resolve => requestAnimationFrame(resolve));
      signal.throwIfAborted();
      appendDevice(groups, id, { status: '评测中' }, row);
      const progress = update => {
        // Model work can finish after assessDevice has returned. Ignore those
        // late callbacks so they cannot overwrite another device or the final
        // batch status.
        if (!signal.aborted && activeIndex === index) {
          updateBatchProgress(update);
          operation.textContent = `已完成 ${processed}/${devices.length} · 正在评测第 ${index + 1} 个 · ${id} · ${progressState.message ?? ''}`;
        }
      };
      progress('正在评测。');
      let result;
      try {
        result = await assessDevice({ context, config: currentConfig, filters: { ...filters, id }, profile, model, signal, progress,
          onResultUpdate: updated => appendDevice(groups, id, updated, row) });
        if (modelReason) result.modelReview = { reason: modelReason };
      } catch (error) {
        signal.throwIfAborted();
        result = { status: '评测失败', error: error.message };
      }
      signal.throwIfAborted();
      processed++;
      appendDevice(groups, id, result, row);
      activeIndex = -1;
    }
    operation.textContent = `评测完成 · ${processed}/${devices.length}`;
    updateBatchProgress({ phase: '完成', message: `已按顺序完成 ${processed}/${devices.length} 条评测。`, elapsedMs: 0 });
  } catch (error) {
    if (currentConfig !== config) return;
    if (activeIndex >= 0) {
      const activeId = devices[activeIndex];
      if (activeId && deviceRows.has(activeId)) {
        appendDevice(groups, activeId, { status: '已取消', error: '本批评测已取消。' }, deviceRows.get(activeId));
      }
    }
    operation.textContent = `评测已取消 · 已完成 ${processed}/${devices.length}`;
  } finally {
    clearInterval(progressTimer);
    progressTimer = undefined;
    batch = undefined;
    setBusy(false);
  }
}

get('start-batch').addEventListener('click', startBatch);
get('cancel-batch').addEventListener('click', () => batch?.abort());
window.addEventListener('pagehide', () => batch?.abort());
get('devices').addEventListener('input', () => {
  markErrors({});
  invalidate('设备 ID 已更新。');
});

for (const control of controls) {
  control.addEventListener('input', () => {
    markErrors({});
    workflowId = undefined;
    resetReceipt();
    clearVisualReview();
    invalidate('输入已更新，请重新检查。');
  });
}
get('fill').addEventListener('click', () => run('fill'));
get('footprint').addEventListener('click', () => run('footprint'));
get('check').addEventListener('click', () => run('check'));
get('receipt').addEventListener('change', () => {
  if (!get('receipt').checked) resetReceipt();
  setBusy(busy);
  clearVisualReview();
  invalidate('结果归属确认已更新，请重新检查。');
});
for (const control of completenessControls) {
  control.addEventListener('change', () => {
    clearVisualReview();
    invalidate('结果范围确认已更新，请重新检查。');
  });
}
get('profile').addEventListener('change', () => {
  markErrors({});
  if (visualReview) get('review-visual').click();
  else invalidate('用户类型已更新，请重新检查。');
});
get('review-visual').addEventListener('click', async () => {
  const current = visualReview;
  if (!current || busy) return;
  const pairs = get('pairs').value.trim().split(/[,，\n]+/).map(value => value.trim()).filter(Boolean);
  const parsed = pairs.map(pair => /^(\d+)\s*[-–]\s*(\d+)$/.exec(pair)?.slice(1).map(Number));
  if (parsed.some(pair => !pair || pair[0] === pair[1] || pair.some(position => !current.positions.has(position)))) {
    operation.textContent = '请用当前卡片行号填写相似对，格式为 1-2。';
    return;
  }
  setBusy(true);
  try {
    if (!(await current.verify())?.ok || current !== visualReview) {
      clearVisualReview();
      invalidate('页面结果已变化，请重新检查后再复核图文。');
      return;
    }
    render(evaluateSession(current.snapshot, current.config, current.filters, {
      pairs: parsed, reviewed: get('reviewed').checked, profile: get('profile').value
    }));
    operation.textContent = '已应用图文复核。';
  } catch (error) {
    operation.textContent = error.message;
  } finally {
    setBusy(false);
  }
});
get('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
get('collapse').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'collapse-panel', mountId }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!context || sender.tab?.id !== context.tabId || sender.documentId !== context.documentId) return;
  if (message.type === 'query-changed' && message.workflowId === workflowId) resetReceipt();
  if (message.type === 'invalidate-review' && message.checkId === checkId) {
    resetReceipt();
    clearVisualReview();
    invalidate('页面筛选或结果已变化，请重新检查。');
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !context) return;
  if (changes[modelSettingsKey]) {
    batch?.abort();
    showModelScope(changes[modelSettingsKey].newValue);
    invalidate('模型设置已变化，请重新评测。');
  }
  if (changes.reviewConfig) showConfig(changes.reviewConfig.newValue);
  setBusy(busy);
});

function showModelScope(settings) {
  modelAvailable = Boolean(settings);
  get('use-model').checked = false;
  get('model-scope').textContent = settings
    ? `按所选规则判断商品与需求是否存在明显问题。仅消费价格使用0–3等级，置信阈值 ${settings.confidenceThreshold ?? 90}；其他规则直接判断通过、不通过或待人工确认。必要商品图文、画像、行为及价格摘要发送至 ${settings.endpoint}，设备号、原始足迹和链接不发送。`
    : '请在设置中配置模型 API。';
}

setBusy(true);
try {
  const response = await chrome.runtime.sendMessage({ type: 'panel-context', mountId });
  if (!response?.value) throw new Error('当前审核面板无法确认目标页。');
  context = response.value;
  const { reviewConfig, [modelSettingsKey]: settings } = await chrome.storage.local.get(['reviewConfig', modelSettingsKey]);
  showConfig(reviewConfig);
  showModelScope(settings);
  get('settings').disabled = get('collapse').disabled = false;
} catch (error) {
  operation.textContent = error.message;
} finally {
  setBusy(false);
}
