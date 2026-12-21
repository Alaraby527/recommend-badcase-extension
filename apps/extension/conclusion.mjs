const hitStatus = '命中 Badcase';
const uncertainStatus = '存疑';
const transientStatuses = new Set(['评测中', '待评测', '评测失败', '已取消']);

const isHit = check => check?.status === hitStatus;

export function hasBadcase(findings) {
  return findings?.status === hitStatus ||
    Boolean(findings?.checks?.some(isHit)) ||
    Boolean(findings?.problems?.some(problem => problem?.hits?.some(isHit)));
}

export function hasUncertainty(findings) {
  return findings?.status === uncertainStatus ||
    findings?.status === '未定位商品' ||
    Boolean(findings?.checks?.some(check => check?.status === uncertainStatus));
}

export function conclusionStatus(findings, { modelPending = false } = {}) {
  if (hasBadcase(findings)) return '不通过';
  if (modelPending) return '评测中';
  if (hasUncertainty(findings)) return '存疑';
  if (findings?.status === '未命中') return '通过';
  if (findings?.status === '未执行') return '未执行';
  if (findings?.status === '无适用检查项') return '范围外';
  return '未判定';
}

// Device badges are the final display boundary. Derive completed conclusions
// from the findings again so a confirmed hit can never be downgraded to
// uncertain, and uncertainty can never be hidden behind a stale pass status.
export function deviceDisplayStatus(status, findings) {
  if (status === '不通过' || status === hitStatus || hasBadcase(findings)) return '不通过';
  if (!findings || transientStatuses.has(status)) return status;
  const conclusion = conclusionStatus(findings);
  return conclusion === '未判定' ? '存疑' : conclusion;
}

export function reportStatusLabel(status, findings) {
  return status === hitStatus || hasBadcase(findings) ? '不通过' : status;
}
