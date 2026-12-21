import { evaluate } from './engine.mjs';
import { interactWithPage, pageInputs } from './page.mjs';
import { evaluateSession } from './session.mjs';
import { assertModelPermission, modelAssessments } from './model.mjs';

const sleep = (ms, signal) => new Promise(resolve => {
  const stop = () => {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    resolve();
  };
  const timer = setTimeout(stop, ms);
  signal.addEventListener('abort', stop, { once: true });
});

async function assessDeviceOnce({ config, context, filters, profile, model, signal, progress, onResultUpdate }) {
  const timings = {};
  let phase = '页面查询';
  let phaseStarted = performance.now();
  const report = (message, nextPhase = phase, detail = {}) => {
    const now = performance.now();
    if (nextPhase !== phase) {
      timings[phase] = (timings[phase] ?? 0) + now - phaseStarted;
      phase = nextPhase;
      phaseStarted = now;
    }
    progress?.({ phase, message, elapsedMs: now - phaseStarted, timings: { ...timings }, ...detail });
  };
  const key = crypto.randomUUID();
  const values = pageInputs(config, filters);
  const target = { tabId: context.tabId, documentIds: [context.documentId] };
  const debuggee = { tabId: context.tabId };
  let attached = false;
  async function page(action, detail, stopping = false) {
    if (!stopping) signal.throwIfAborted();
    const [response] = await chrome.scripting.executeScript({
      target, func: interactWithPage, args: [action, config, values, key, {}, key, detail ?? null]
    });
    if (!stopping) signal.throwIfAborted();
    if (!response?.result?.ok) throw new Error(response?.result?.message ?? '页面或查询证据已变化。');
    return response.result;
  }

  async function debug(command, params) {
    signal.throwIfAborted();
    if (!attached) {
      await chrome.debugger.attach(debuggee, '1.3');
      attached = true;
    }
    signal.throwIfAborted();
    return chrome.debugger.sendCommand(debuggee, command, params);
  }

  async function click(passthrough) {
    try {
      const { point } = await page('auto-click-verify');
      await debug('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
      await chrome.debugger.sendCommand(debuggee, 'Input.dispatchMouseEvent',
        { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 });
    } finally {
      if (passthrough) await page('auto-click-end', undefined, true).catch(() => {});
    }
  }

  async function typeDate() {
    const { text } = await page('auto-type-verify');
    await debug('Input.insertText', { text });
    const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await debug('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...enter });
    await chrome.debugger.sendCommand(debuggee, 'Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
  }

  const decode64 = data => Uint8Array.from(atob(data), character => character.charCodeAt(0));
  async function sampleBlob(blob) {
    const image = await createImageBitmap(blob);
    try {
      if (Math.min(image.width, image.height) < 32) throw new Error('商品图片尺寸不足。');
      const canvas = new OffscreenCanvas(16, 16);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0, 16, 16);
      const sample = { pixels: Array.from(context.getImageData(0, 0, 16, 16).data).filter((_, index) => index % 4 !== 3) };
      if (model) {
        const scale = Math.min(1, 384 / Math.max(image.width, image.height));
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        sample.dataUrl = 'data:image/jpeg;base64,' + btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
      }
      return sample;
    } finally {
      image.close();
    }
  }

  async function sampleImages() {
    report('正在逐坑读取规则需要的原图，并在必要时用页面截图兜底。', '采集图片');
    for (;;) {
      const step = await page('auto-image-next');
      if (step.done) return;
      if (step.pending) await sleep(90, signal);
      if (step.resources) {
        let sample;
        for (const url of step.resources) {
          try {
            const { frameTree } = await debug('Page.getFrameTree');
            let blob;
            try {
              const cached = await debug('Page.getResourceContent', { frameId: frameTree.frame.id, url });
              blob = new Blob([cached.base64Encoded ? decode64(cached.content) : cached.content]);
              sample = await sampleBlob(blob);
            } catch {
              signal.throwIfAborted();
              const { resource } = await debug('Network.loadNetworkResource', {
                frameId: frameTree.frame.id, url, options: { disableCache: false, includeCredentials: true }
              });
              if (!resource.success || !resource.stream) throw new Error('商品原图请求失败。');
              const chunks = [];
              let size = 0;
              try {
                for (;;) {
                  const chunk = await debug('IO.read', { handle: resource.stream, size: 65536 });
                  const bytes = chunk.base64Encoded ? decode64(chunk.data) : new TextEncoder().encode(chunk.data);
                  size += bytes.length;
                  if (size > 12_000_000) throw new Error('商品原图超过读取大小限制。');
                  chunks.push(bytes);
                  if (chunk.eof) break;
                }
              } finally {
                await chrome.debugger.sendCommand(debuggee, 'IO.close', { handle: resource.stream }).catch(() => {});
              }
              sample = await sampleBlob(new Blob(chunks));
            }
            if (sample) break;
          } catch {
            signal.throwIfAborted();
          }
        }
        await page('auto-image-resource-save', sample ?? { error: '商品原图缓存及重新读取失败，正在尝试页面截图。' });
        continue;
      }
      if (!step.clip) continue;
      let sample;
      try {
        const { data } = await debug('Page.captureScreenshot', { format: 'png', clip: step.clip, fromSurface: true });
        sample = await sampleBlob(new Blob([decode64(data)], { type: 'image/png' }));
      } catch {
        signal.throwIfAborted();
      }
      await page('auto-image-save', sample);
    }
  }

  try {
    await page('auto-start', { modelImages: Boolean(model) });
    const deadline = Date.now() + (config.workflow.automatic.adapter === 'qax' ? 100_000 : 60_000);
    let step;
    do {
      step = await page('auto-step');
      if (step.message) report(step.message, '页面查询');
      if (step.needsClick) await click(step.passthrough);
      if (step.needsType) await typeDate();
      if (step.pending) await sleep(75, signal);
    } while (step.pending && Date.now() < deadline);
    if (step.pending) throw new Error('自动筛选或查询超时。' + step.message);

    if (step.unexecuted) return {
      status: '未执行',
      findings: { status: '未执行', reason: step.message, areas: [], checks: [], problems: [], visualCards: [] }
    };

    if (config.workflow.automatic.adapter === 'qax' && config.workflow.automatic.image) await sampleImages();
    else report('查询完成，正在读取推荐结果字段。', '采集结果');
    const snapshot = await page('auto-check');
    await page('verify');
    report('推荐结果已采集，正在运行本地规则并整理模型输入。', '本地规则');
    let findings = config.session
      ? evaluateSession(snapshot, config, filters, { profile, reviewed: false, pairs: [], model: Boolean(model) })
      : evaluate(snapshot, config, filters);
    const review = findings.model;
    let modelReview = review?.evidence ? { assessments: [], evidence: review.evidence, pending: true } : review;
    if (review?.evidence) {
      report('正在准备规则任务；页面查询和图片采集已完成。', '模型判定');
      try {
        await assertModelPermission(model);
      } catch (error) {
        modelReview = { reason: error.message, evidence: review.evidence };
        findings = evaluateSession(snapshot, config, filters, { profile, reviewed: false, pairs: [], modelError: error.message });
      }
    }
    await page('verify');
    report('各阶段采集与判定已完成。', '完成');
    const { model: omitted, ...localFindings } = findings;
    const result = {
      findings: localFindings,
      modelReview,
      status: modelReview?.pending && findings.status !== '命中 Badcase' ? '评测中' : findings.status === '命中 Badcase' ? '不通过'
        : findings.status === '未命中' ? '通过' : findings.status === '未执行' ? '未执行' : findings.status === '无适用检查项' ? '范围外' : '未判定'
    };
    const manualChecks = {};
    const recalculate = () => {
      result.findings = evaluateSession(snapshot, config, filters, {
        profile, reviewed: false, pairs: [], modelChecks: modelReview?.assessments, manualChecks,
        ...(modelReview?.reason && review?.evidence && { modelError: modelReview.reason })
      });
      result.status = modelReview?.pending && result.findings.status !== '命中 Badcase' ? '评测中' : result.findings.status === '命中 Badcase' ? '不通过'
        : result.findings.status === '未命中' ? '通过' : result.findings.status === '未执行' ? '未执行' : result.findings.status === '无适用检查项' ? '范围外' : '未判定';
    };
    if (config.session) result.confirmRule = (ruleId, matches) => {
      const check = result.findings.checks.find(check => check.rule.id === ruleId);
      if (!check || check.result?.modelScores?.length ||
          (!check.result?.manualDecision && check.status !== '存疑')) {
        throw new Error('请在对应商品或分支更正，不能覆盖已完成结论。');
      }
      if (typeof matches !== 'boolean') throw new Error('请选择通过或不通过。');
      manualChecks[ruleId] = { matches };
      recalculate();
    };
    if (modelReview?.assessments) result.confirmModel = (index, matches, pair = []) => {
      const previous = modelReview.assessments[index];
      if (!previous || typeof matches !== 'boolean') throw new Error('人工确认目标无效。');
      const requestCards = review.evidence.brushes.find(brush => brush.brush === previous.brush).cards;
      if (['09', '10', '12'].includes(previous.rule) && matches) {
        if (previous.rule === '12') {
          if (pair.length < 3 || new Set(pair).size !== pair.length || !pair.every(slot => requestCards.some(card => card.slot === slot && card.kind === '清单'))) throw new Error('请填写本刷三个不同清单坑位。');
        } else if (previous.rule === '09') {
          const [a, b] = [...pair].sort((a, b) => a - b);
          if (pair.length !== 2 || b !== a + 1 || !pair.every(slot => requestCards.some(card => card.slot === slot && card.kind === '商品'))) throw new Error('请填写本刷两个相邻商品坑位。');
        } else {
        const [a, b] = [...pair].sort((a, b) => a - b);
        if (pair.length !== 2 || a === b || !requestCards.some(card => card.slot <= a && card.slot + 3 >= b &&
            Array.from({ length: 4 }, (_, i) => card.slot + i).every(slot => requestCards.some(card => card.slot === slot)))) {
          throw new Error('请填写同刷连续 4 坑内的两个不同坑位。');
        }
        }
      }
      modelReview.assessments[index] = { ...previous, matches, manual: true, automatic: false,
        slots: matches ? ['09', '10', '12'].includes(previous.rule) ? pair : [previous.slot] : [],
        gateReason: `人工确认${matches ? '不通过' : '通过'}。` };
      recalculate();
    };
    if (review?.evidence && modelReview?.pending) {
      const completed = [];
      result.modelPending = modelAssessments(model, review.evidence, signal, undefined, update => {
        report(update.message, '模型判定', update);
      }, group => {
        completed.push(...group);
        modelReview = { assessments: [...completed], evidence: review.evidence, pending: true };
        result.modelReview = modelReview;
        recalculate();
        onResultUpdate?.(result);
      }).then(assessments => {
        modelReview = { assessments, evidence: review.evidence, pending: false };
        result.modelReview = modelReview;
        recalculate();
        report('模型判定已完成。', '完成');
        onResultUpdate?.(result);
      }).catch(error => {
        if (signal.aborted) return;
        modelReview = { assessments: [...completed], evidence: review.evidence, pending: false, reason: error.message };
        result.modelReview = modelReview;
        recalculate();
        report('模型任务已结束，未完成项已标记待复核；其他规则已继续。', '完成');
        onResultUpdate?.(result);
      });
    }
    return result;
  } finally {
    await page('auto-stop', undefined, true).catch(() => {});
    if (attached) await chrome.debugger.detach(debuggee).catch(() => {});
  }
}

// QAX redraws the result cards while the query and exposure panel settle. A
// redraw can invalidate the injected workflow state for one polling tick. That
// is recoverable: restart the same device workflow instead of returning a
// useless "页面已变化" row with no rule details.
export async function assessDevice(args) {
  const retryable = error => /页面或评测任务已经变化|页面或查询证据已变化|页面筛选或结果归属发生了变化|页面筛选条件在评测期间发生变化|本设备的自动查询尚未完成|当前结果无法确认属于此次输入|结果区未确认新的查询批次|推荐结果字段采集未完成|前两刷推荐结果未采齐|前两刷图片未采齐/.test(error?.message ?? '');
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await assessDeviceOnce(args);
    } catch (error) {
      if (args.signal.aborted || !retryable(error) || attempt === 2) throw error;
      lastError = error;
      args.progress?.(`页面正在重绘，重新采集（${attempt + 2}/3）。`);
      await sleep(350, args.signal);
    }
  }
  throw lastError;
}
