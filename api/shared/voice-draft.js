function dateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

function timeValue(value) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : null;
}

function textValue(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) || null : null;
}

function cleanDraft(value) {
  const draft = value || {};
  return {
    title: textValue(draft.title, 120),
    person: textValue(draft.person, 120),
    date: dateValue(draft.date),
    startTime: timeValue(draft.startTime),
    endTime: timeValue(draft.endTime),
    location: textValue(draft.location, 160),
    notes: textValue(draft.notes, 500),
    repeatWeekly: draft.repeatWeekly === true,
    weekdays: Array.isArray(draft.weekdays) ? [...new Set(draft.weekdays.slice(0, 7).filter(day => Number.isInteger(day) && day >= 0 && day <= 6))] : [],
    repeatUntil: dateValue(draft.repeatUntil),
  };
}

module.exports = { cleanDraft, textValue };
