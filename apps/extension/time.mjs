export const timeFormats = ['local', 'date', 'datetime-text', 'iso', 'unix-ms', 'unix-s'];

export function nextDate(value) {
  return new Date(Date.parse(value + 'T00:00Z') + 86400000).toISOString().slice(0, 10);
}

export function localMinute(value, offset) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return NaN;
  const calendarTime = Date.parse(value + 'Z');
  if (!Number.isFinite(calendarTime) ||
      new Date(calendarTime).toISOString().slice(0, 16) !== value) return NaN;
  return Date.parse(value + offset);
}

export function formatTime(value, offset, format) {
  const time = localMinute(value, offset);
  if (format === 'iso') return new Date(time).toISOString();
  if (format === 'unix-ms') return String(time);
  if (format === 'unix-s') return String(time / 1000);
  if (format === 'date') return value.slice(0, 10);
  if (format === 'datetime-text') return value.replace('T', ' ') + ':00';
  return value;
}

export function readTime(value, offset, format) {
  if (format === 'local') return localMinute(value, offset);
  if (format === 'date') return localMinute(value + 'T00:00', offset);
  if (format === 'datetime-text') return readTime(value?.replace(' ', 'T') + offset, offset, 'iso');
  if (format === 'iso') {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
        !Number.isFinite(localMinute(value.slice(0, 16), '+00:00'))) return NaN;
    return Date.parse(value);
  }
  if (!/^-?\d+$/.test(value)) return NaN;
  const time = Number(value) * (format === 'unix-s' ? 1000 : 1);
  return Number.isSafeInteger(time) ? time : NaN;
}
