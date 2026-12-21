import { localMinute, nextDate } from './time.mjs';

export function pageKey(value) {
  if (!value) return null;
  const url = new URL(value);
  return url.protocol + '//' + url.host + url.pathname;
}

export function sitePattern(value) {
  const { protocol, hostname } = new URL(value);
  return protocol + '//' + hostname + '/*';
}

export function validateInput(values, offset, dayRange = false) {
  const id = values.id.trim();
  const startValue = dayRange ? values.start + 'T00:00' : values.start;
  const endValue = dayRange ? values.end + 'T00:00' : values.end;
  const start = localMinute(startValue, offset);
  const end = localMinute(endValue, offset);
  const errors = {};
  if (!id) errors.id = dayRange ? '请输入用户或设备 ID。' : '请输入商品 ID。';
  if (!Number.isFinite(start)) errors.start = '请输入有效的开始时间。';
  if (!Number.isFinite(end)) errors.end = '请输入有效的结束时间。';
  else if (Number.isFinite(start) && (dayRange ? end < start : end <= start)) errors.end = '请核对日期先后。';
  const exclusiveEnd = dayRange && !errors.end ? nextDate(values.end) + 'T00:00' : undefined;
  return { errors, filters: { id, start: startValue, end: endValue, exclusiveEnd } };
}
