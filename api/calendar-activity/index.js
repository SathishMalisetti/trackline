const { protect } = require('../shared/auth');
const { assertOrigin, service } = require('../shared/family-session');
const { validateRenderData } = require('../shared/render-data');
const { cleanDraft } = require('../shared/voice-draft');

const error = (status, message) => Object.assign(new Error(message), { status });
const toMinutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

module.exports = protect(async (context, req) => {
  assertOrigin(req);
  const { requestId, memberId, color, activity } = req.body || {};
  const draft = cleanDraft(activity);
  if (typeof requestId !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(requestId)) {
    throw error(400, 'The calendar request is missing its identifier.');
  }
  if (typeof memberId !== 'string' || !memberId || !draft.title || !draft.startTime
      || (draft.repeatWeekly ? !draft.weekdays.length : !draft.date)) {
    throw error(400, 'An activity needs a title, family member, day and start time.');
  }
  validateRenderData({ memberId, color });
  const start = toMinutes(draft.startTime);
  const end = draft.endTime ? toMinutes(draft.endTime) : Math.min(start + 30, 1440);
  if (end <= start) throw error(400, 'The end time needs to be after the start time.');

  const days = draft.repeatWeekly
    ? draft.weekdays.sort((a, b) => a - b)
    : [(new Date(draft.date + 'T00:00:00Z').getUTCDay() + 6) % 7];
  const event = {
    id: requestId, title: draft.title, memberId,
    recurrence: draft.repeatWeekly ? 'weekly' : 'once', days,
    date: draft.repeatWeekly ? null : draft.date,
    recurrenceEndDate: draft.repeatWeekly ? draft.repeatUntil : null,
    start, end, location: draft.location, notes: draft.notes, color: color || null,
    skipDates: [], occurrenceOverrides: [], needsDrive: false, driverId: null, travelMin: 0,
  };
  const row = {
    id: event.id, family_id: req.membership.family_id, member_id: event.memberId, title: event.title,
    recurrence: event.recurrence, days: event.days, day: event.days[0], date: event.date,
    recurrence_end_date: event.recurrenceEndDate, start_min: event.start, end_min: event.end,
    location: event.location, notes: event.notes, color: event.color,
  };
  try {
    // Insert the single event so a voice request never replaces a family snapshot.
    const [inserted] = await service('events?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
      body: JSON.stringify(row),
    });
    if (!inserted) {
      const [existing] = await service('events?id=eq.' + requestId + '&family_id=eq.' + encodeURIComponent(row.family_id));
      const matches = existing && Object.keys(row).every(key => JSON.stringify(existing[key]) === JSON.stringify(row[key]));
      if (!matches) throw error(409, 'This calendar request could not be saved. Ask again for a new activity.');
    }
  } catch (cause) {
    if (cause.status === 409) throw error(409, 'This calendar request could not be saved. Ask again for a new activity.');
    throw error(503, 'Trackline could not verify that the activity was saved. Check your calendar.');
  }
  context.res = { status: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event }) };
}, { parent: true });
