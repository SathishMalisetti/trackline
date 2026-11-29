const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable-test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-test';
process.env.OPENAI_API_KEY = 'openai-test';

let calls;
let supabaseReplies;
let openAIReplies;
require.cache[require.resolve('node-fetch')] = {
  exports: async (url, options) => {
    calls.push({ url, options });
    assert.ok(supabaseReplies.length, 'Unexpected Supabase call');
    return Response.json(supabaseReplies.shift());
  },
};
global.fetch = async (url, options) => {
  calls.push({ url, options });
  assert.ok(openAIReplies.length, 'Unexpected OpenAI call');
  const reply = openAIReplies.shift();
  return Response.json(reply.body, { status: reply.status || 200 });
};

const handler = require('../calendar-voice');
const recording = { familyId: 'F1', mimeType: 'audio/mp4', audio: Buffer.from('sample').toString('base64') };
const transcript = { body: { text: 'సోమవారం సాయంత్రం ఐదింటికి Kid basketball calendarలో పెట్టు' } };
const completion = draft => ({
  body: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(draft) }] }] },
});

async function request({ body = recording, role = 'parent', remaining = 19, provider = [], authorized = true } = {}) {
  calls = [];
  supabaseReplies = [
    { id: 'user', email: 'user@example.test' },
    [{ family_id: 'F1', member_id: 'm1', role }],
    remaining,
  ];
  openAIReplies = [...provider];
  const context = {};
  await handler(context, { method: 'POST', headers: authorized ? { authorization: 'Bearer fixture' } : {}, body });
  return { status: context.res.status, body: JSON.parse(context.res.body) };
}

test('a calendar draft requires a parent with access to the chosen family', async () => {
  assert.equal((await request({ authorized: false })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await request({ role: 'kid' })).status, 403);
  assert.equal(calls.length, 2);
  assert.equal((await request({ body: { ...recording, familyId: 'other' } })).status, 403);
  assert.equal(calls.length, 2);
});

test('invalid and oversized recordings stop before reserving a request', async () => {
  assert.equal((await request({ body: { ...recording, audio: 'invalid' } })).status, 400);
  assert.equal(calls.length, 2);
  assert.equal((await request({ body: { ...recording, audio: 'a'.repeat(1_333_340) } })).status, 413);
  assert.equal(calls.length, 2);
});

test('at the family quota the request stops before contacting the transcription provider', async () => {
  const result = await request({ remaining: null });
  assert.equal(result.status, 429);
  assert.equal(result.body.remaining, 0);
  assert.equal(calls.length, 3);
  assert.match(calls[2].url, /\/rpc\/claim_calendar_voice_request$/);
  assert.deepEqual(JSON.parse(calls[2].options.body), { p_family_id: 'F1' });
});

test('one mixed Telugu/English clip returns an editable draft without saving any event', async () => {
  const result = await request({ remaining: 0, provider: [
    transcript,
    completion({ kind: 'activity', title: ' Basketball ', person: 'Kid', date: '2026-11-30', startTime: '17:00', weekdays: [] }),
  ] });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    remaining: 0,
    draft: {
      title: 'Basketball', person: 'Kid', date: '2026-11-30', startTime: '17:00', endTime: null,
      location: null, notes: null, repeatWeekly: false, weekdays: [], repeatUntil: null,
    },
  });
  assert.equal(calls.length, 5);
  assert.match(calls[2].url, /\/rpc\/claim_calendar_voice_request$/);
  assert.equal(calls[3].options.body.get('file').name, 'activity.mp4');
  assert.equal(calls[3].options.body.get('model'), 'gpt-transcribe');
  const extraction = JSON.parse(calls[4].options.body);
  assert.equal(extraction.input, transcript.body.text);
  assert.match(extraction.instructions, /Australia\/Melbourne/);
  assert.equal(extraction.store, false);
  assert.equal(extraction.text.format.strict, true);
});

test('unsupported speech still consumes one request and returns no draft', async () => {
  const result = await request({ provider: [transcript, completion({ kind: 'unsupported' })] });
  assert.equal(result.status, 422);
  assert.equal(result.body.remaining, 19);
  assert.equal(result.body.draft, undefined);
  assert.equal(calls.filter(call => /claim_calendar_voice_request$/.test(call.url)).length, 1);
});

test('invalid date and time fields stay blank for manual completion', async () => {
  const result = await request({ provider: [
    transcript,
    completion({ kind: 'activity', title: 'Basketball', date: '2026-02-30', startTime: '25:00', endTime: '17:60' }),
  ] });
  assert.equal(result.status, 200);
  const { person, date, startTime, endTime } = result.body.draft;
  assert.deepEqual({ person, date, startTime, endTime }, { person: null, date: null, startTime: null, endTime: null });
});

test('an upstream failure returns a retryable error without provider details', async () => {
  const result = await request({ provider: [{ status: 500, body: { error: 'private-provider-message' } }] });
  assert.equal(result.status, 502);
  assert.doesNotMatch(result.body.error, /private-provider-message|openai-test/);
  assert.equal(calls.length, 4);
});
