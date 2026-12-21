const host = 'cn.badcase.review';
const timeoutMs = 95_000;

export function askAssistant(payload, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    let port;
    try {
      port = chrome.runtime.connectNative(host);
    } catch {
      reject(new Error('本机 AI 助手不可用，请检查一次性安装配置。'));
      return;
    }
    const id = crypto.randomUUID();
    const remove = () => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      port.onDisconnect.removeListener(disconnect);
      port.disconnect();
    };
    const fail = message => {
      remove();
      reject(new Error(message));
    };
    const cancel = () => fail('已取消评测。');
    const disconnect = () => {
      void chrome.runtime.lastError;
      fail('本机 AI 助手未连接，请检查一次性安装配置。');
    };
    const timeout = setTimeout(() => fail('AI 审查超时。'), timeoutMs);
    signal.addEventListener('abort', cancel, { once: true });
    port.onDisconnect.addListener(disconnect);
    port.onMessage.addListener(response => {
      if (response?.id !== id) return;
      if (!response.ok) {
        fail(response.message || 'AI 审查未完成。');
        return;
      }
      remove();
      resolve(response.result);
    });
    try {
      port.postMessage({ id, ...payload });
    } catch {
      fail('本机 AI 助手无法接收证据。');
    }
  });
}

export function visualMarks(result, cards, allPicturesLoaded) {
  const positions = new Map(cards.map(card => [card.position, card]));
  if (!['已审查', '证据不足'].includes(result?.status) || !Array.isArray(result.pairs) ||
      !Array.isArray(result.observed) || !result.observed.every(position => positions.has(position)) ||
      !result.pairs.every(pair => {
        const first = positions.get(pair?.first);
        const second = positions.get(pair?.second);
        return first && second && first.position !== second.position && first.request === second.request &&
          result.observed.includes(first.position) && result.observed.includes(second.position) &&
          typeof pair.reason === 'string' && pair.reason.trim().length > 0;
      })) throw new Error('AI 图文审查返回了无法核对的证据。');
  return {
    pairs: result.pairs.map(pair => [pair.first, pair.second]),
    observations: result.pairs,
    reviewed: allPicturesLoaded && result.status === '已审查' && new Set(result.observed).size === cards.length
  };
}

export function verifiedReview(result, checks, evidence) {
  const rules = new Set(checks.map(check => check.rule.id));
  if (!['复审一致', '建议更正', '证据不足'].includes(result?.status) ||
      !Array.isArray(result.issues) || (result.status === '复审一致') !== (result.issues.length === 0) ||
      !result.issues.every(issue => typeof issue?.reason === 'string' && issue.reason.trim().length > 0 &&
        (issue.rule === null || rules.has(issue.rule)) && Array.isArray(issue.evidence) &&
        issue.evidence.every(id => evidence.has(id)) &&
        (result.status === '证据不足' || issue.evidence.length > 0))) {
    throw new Error('AI 复审返回了无法核对的规则或证据。');
  }
  return result;
}
