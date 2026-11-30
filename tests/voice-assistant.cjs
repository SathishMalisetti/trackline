const { chromium, devices } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const app = path.join(__dirname, '..', 'app');
const family = { id: 'VOICE-QA', name: 'QA Family' };
const members = [
  { id: 'parent', name: 'QA Parent', role: 'parent', color: '#4C8577', hasPin: true },
  { id: 'child', name: 'QA Child', role: 'kid', color: '#CE8A2E', hasPin: true },
];
const parts = Object.fromEntries(new Intl.DateTimeFormat('en-AU', {
  timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit',
}).formatToParts().map(part => [part.type, part.value]));
const today = [parts.year, parts.month, parts.day].join('-');
const chores = [
  { id: 'swim', title: 'Pack swim bag', memberId: 'child', frequency: 'daily', active: true, dueTime: '17:00' },
  { id: 'study', title: 'Finish reading', memberId: 'parent', frequency: 'daily', active: true },
  { id: 'waiting', title: 'Awaiting approval', memberId: 'child', frequency: 'daily', active: true, pendingApproval: true },
];
const draft = {
  title: 'Basketball', person: 'QA Child', date: '2026-12-03', startTime: null,
  repeatWeekly: false, weekdays: [],
};

(async () => {
  const browser = await chromium.launch({
    headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  });
  try {
    const context = await browser.newContext(devices['iPhone 13']);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    const requests = [];
    const writes = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const test = { spoken: [], clips: ['tasks', 'draft', 'details', 'stop'], stops: 0 };
      window.voiceTest = test;
      window.webkit = { messageHandlers: { tracklineVoice: { async postMessage(message) {
        if (message.action === 'speak') test.spoken.push(message.text);
        if (message.action === 'stop') { test.stops++; test.finishListening?.(null); }
        if (message.action === 'listen') {
          if (test.hold) return new Promise(resolve => { test.finishListening = resolve; });
          return test.clips.shift() || null;
        }
        return null;
      } } } };
    });
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.hostname !== 'trackline-voice.test') return route.abort();
      if (!url.pathname.startsWith('/api/')) {
        const file = path.join(app, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
        const body = await fs.readFile(file).catch(() => null);
        if (!body) return route.fulfill({ status: 404 });
        return route.fulfill({ body, contentType: file.endsWith('.js') ? 'application/javascript' : 'text/html' });
      }
      if (url.pathname === '/api/family-session') {
        return route.fulfill({ json: { signedIn: true, familyId: family.id, familyName: family.name, members } });
      }
      if (url.pathname === '/api/profile-pin') return route.fulfill({ json: { ok: true } });
      if (url.pathname === '/api/auth-me') {
        return route.fulfill({ json: { memberships: [{ family_id: family.id, member_id: 'parent', role: 'parent' }] } });
      }
      if (url.pathname === '/api/family-data') {
        assert.equal(request.method(), 'GET', 'Assistant should not replace family snapshots');
        return route.fulfill({ json: {
          family, members, events: [], chores, choreLogs: [{ choreId: 'study', date: today }],
        } });
      }
      if (url.pathname === '/api/calendar-voice') {
        const body = request.postDataJSON();
        requests.push(body);
        assert.equal(body.mode, 'assistant');
        assert.equal(body.familyId, family.id);
        const replies = {
          tasks: { command: 'tasks_today', person: 'QA Child' },
          draft: { command: 'activity', draft },
          details: { command: 'activity', draft: { ...draft, startTime: '17:00' } },
          stop: { command: 'stop' },
        };
        return route.fulfill({ json: { ...replies[body.audio], remaining: 15 } });
      }
      if (url.pathname === '/api/calendar-activity') {
        const body = request.postDataJSON();
        writes.push(body);
        return route.fulfill({ json: { event: {
          id: body.requestId, memberId: body.memberId, title: body.activity.title, date: body.activity.date,
          recurrence: 'once', days: [3], start: 1020, end: 1050, skipDates: [],
        } } });
      }
      return route.fulfill({ json: { days: [], overdue: [], mutes: [], subscription: null } });
    });

    await page.goto('https://trackline-voice.test/');
    await page.locator('#profile-pin').waitFor();
    await page.evaluate(() => tracklineVoiceAssistant.activate());
    assert.deepEqual(await page.evaluate(() => voiceTest.spoken), []);
    await page.locator('#profile-pin').fill('1234');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    await page.waitForFunction(() => voiceTest.stops === 1);
    assert.deepEqual(await page.evaluate(() => voiceTest.spoken), [
      'What do you want to do?',
      'One unfinished task today.',
      'QA Child has Pack swim bag at 5:00 PM.',
      'What else can I do?',
      'What time does it start? Please include morning or afternoon.',
      'Added Basketball for QA Child on Thursday 3 December at 5:00 PM.',
      'What else can I do?',
      'Okay. I’ve stopped listening.',
    ]);
    assert.equal(requests.length, 4);
    assert.equal(requests[1].pending, null);
    assert.equal(requests[2].pending.title, 'Basketball');
    assert.equal(requests[2].pending.startTime, null);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].memberId, 'child');
    assert.equal(writes[0].activity.startTime, '17:00');
    assert.equal(await page.evaluate(() => state.events.length), 1);
    assert.deepEqual(errors, []);

    await page.evaluate(() => { voiceTest.hold = true; tracklineVoiceAssistant.activate(); });
    await page.waitForFunction(() => typeof voiceTest.finishListening === 'function');
    await page.evaluate(() => tracklineAuth.lock());
    await page.waitForFunction(() => voiceTest.stops === 2);
    assert.equal(requests.length, 4);
    console.log('Voice conversation passed with mock iPhone audio, profile lock, task readout, follow-up, one save and stop.');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
