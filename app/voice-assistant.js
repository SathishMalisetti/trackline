/* The iPhone app supplies the microphone and spoken playback. */
(() => {
  const bridge = window.webkit?.messageHandlers?.tracklineVoice;
  if (!bridge) return;

  const help = 'Ask me to add a calendar activity or tell you today’s tasks. Say stop to finish.';
  const melbourneDate = new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const spokenDate = new Intl.DateTimeFormat('en-AU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const weekdayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const panel = document.createElement('section');
  panel.setAttribute('aria-label', 'Trackline voice');
  panel.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:min(92%,520px);z-index:1500;padding:10px 12px;gap:12px;align-items:center;justify-content:space-between;background:#1C2A38;color:white;border-radius:12px;box-shadow:0 3px 10px #0005';
  panel.innerHTML = '<span role="status" aria-live="polite"></span><button type="button" class="btn primary">Stop voice</button>';
  const status = panel.firstElementChild;
  const stopButton = panel.lastElementChild;
  panel.style.display = 'none';
  document.body.append(panel);
  let requested = false;
  let session = null;

  function profile() {
    const membership = tracklineAuth.membership;
    if (document.hidden || !ui.loaded || !isParentLoggedIn() || tracklineAuth.demo || tracklineAuth.homeVisible
        || membership.family_id !== state.family?.id) return null;
    return [membership.family_id, membership.member_id, tracklineAuth.revision || 0].join('/');
  }

  const isCurrent = voice => session === voice && profile() === voice.profile;

  function show(message) {
    status.textContent = message;
    panel.style.display = 'flex';
  }

  function stop() {
    requested = false;
    const previous = session;
    session = null;
    previous?.controller.abort();
    if (previous) bridge.postMessage({ action: 'stop' }).catch(() => {});
    panel.style.display = 'none';
  }

  function memberFor(person, members, memberId) {
    if (!person) return null;
    if (person === '@me') return members.find(member => member.id === memberId) || null;
    const normalized = value => String(value || '').normalize('NFKC').trim().toLocaleLowerCase('en-AU');
    const name = normalized(person);
    const exact = members.filter(member => normalized(member.name) === name);
    const first = members.filter(member => normalized(member.name).split(/\s+/)[0] === name);
    const matches = exact.length ? exact : first;
    return matches.length === 1 ? matches[0] : null;
  }

  async function speak(voice, text) {
    if (!isCurrent(voice)) return;
    show(text);
    await bridge.postMessage({ action: 'speak', text });
  }

  function melbourneToday() {
    const date = Object.fromEntries(melbourneDate.formatToParts().map(part => [part.type, part.value]));
    return [date.year, date.month, date.day].join('-');
  }

  async function readTasks(voice, person) {
    const data = await fetchFamilyById(voice.familyId);
    if (!isCurrent(voice)) return;
    if (!data?.chores) throw new Error('I couldn’t load today’s tasks. Try again from Trackline.');
    const members = data.members || [];
    const member = memberFor(person, members, voice.memberId);
    if (person && !member) {
      await speak(voice, 'I couldn’t match that family member. Try again using their name in Trackline.');
      return;
    }
    const names = new Map(members.map(value => [value.id, value.name]));
    const today = melbourneToday();
    const completed = new Set((data.choreLogs || []).filter(log => log.date === today).map(log => log.choreId));
    const tasks = data.chores.filter(chore => choreDue(chore, today) && !completed.has(chore.id)
      && (!member || chore.memberId === member.id));
    tasks.sort((a, b) => (a.dueTime || '99:99').localeCompare(b.dueTime || '99:99'));
    if (!tasks.length) {
      await speak(voice, member ? member.name + ' has no unfinished tasks today.' : 'There are no unfinished family tasks today.');
      return;
    }
    const count = tasks.length === 1 ? 'One unfinished task today.' : tasks.length + ' unfinished tasks today.';
    await speak(voice, count);
    for (const task of tasks) {
      if (!isCurrent(voice)) return;
      const assignee = String(names.get(task.memberId) || '').slice(0, 100);
      const time = task.dueTime ? ' at ' + minToLabel(timeInputToMin(task.dueTime)) : '';
      const title = String(task.title || 'Task').slice(0, 160);
      await speak(voice, (assignee ? assignee + ' has ' : '') + title + time + '.');
    }
  }

  function questionFor(draft, member) {
    if (!draft.title && !member && !draft.date && !draft.startTime) {
      return 'Tell me the activity, who it is for, and the day and time it starts.';
    }
    if (!draft.title) return 'What is the activity?';
    if (!member) return 'Who is the activity for?';
    if (draft.repeatWeekly ? !draft.weekdays.length : !draft.date) return 'What day should I put it on?';
    if (!draft.startTime) return 'What time does it start? Please include morning or afternoon.';
    if (draft.endTime && draft.endTime <= draft.startTime) return 'What time does it end? It needs to be after the start.';
    return null;
  }

  function post(voice, path, body) {
    return tracklineAuth.fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, familyId: voice.familyId }), signal: voice.controller.signal,
    });
  }

  async function addActivity(voice, draft) {
    const member = memberFor(draft.person, state.members, voice.memberId);
    const question = questionFor(draft, member);
    if (question) {
      voice.pending = draft;
      await speak(voice, question);
      return true;
    }
    const request = { requestId: crypto.randomUUID(), memberId: member.id, color: member.color, activity: draft };
    show('Saving the calendar activity…');
    const response = await post(voice, '/api/calendar-activity', request);
    const saved = await response.json().catch(() => ({}));
    if (!isCurrent(voice)) return false;
    if (!response.ok || !saved.event) throw new Error(saved.error || 'I couldn’t verify the save. Check your calendar.');
    if (!state.events.some(event => event.id === saved.event.id)) state.events.push(saved.event);
    addToActivityLibrary(saved.event.title);
    if (!ui.modalOpen && !ui.choreModalOpen) render();
    voice.pending = null;
    const date = saved.event.recurrence === 'weekly'
      ? 'every ' + new Intl.ListFormat('en-AU').format(saved.event.days.map(day => weekdayNames[day]))
      : 'on ' + spokenDate.format(new Date(saved.event.date + 'T00:00:00Z'));
    await speak(voice, 'Added ' + saved.event.title + ' for ' + member.name + ' ' + date + ' at ' + minToLabel(saved.event.start) + '.');
    return false;
  }

  async function run(voice) {
    let failure;
    try {
      await speak(voice, 'What do you want to do?');
      while (isCurrent(voice)) {
        show('Listening…');
        const audio = await bridge.postMessage({ action: 'listen' });
        if (!audio || !isCurrent(voice)) break;
        show('Checking your request…');
        const response = await post(voice, '/api/calendar-voice', {
          mode: 'assistant', audio, mimeType: 'audio/mp4', pending: voice.pending,
        });
        const result = await response.json().catch(() => ({}));
        if (!isCurrent(voice)) break;
        if (response.status === 429) {
          await speak(voice, 'The family’s daily voice limit has been reached.');
          break;
        }
        if (response.status === 422) {
          await speak(voice, result.error || help);
          if (result.remaining === 0) break;
          continue;
        }
        if (!response.ok) throw new Error(result.error || 'Trackline voice is temporarily unavailable.');
        if (result.command === 'stop') {
          await speak(voice, 'Okay. I’ve stopped listening.');
          break;
        }
        let waitingForDetails = false;
        if (result.command === 'activity' && result.draft) waitingForDetails = await addActivity(voice, result.draft);
        else if (result.command === 'tasks_today') {
          voice.pending = null;
          await readTasks(voice, result.person);
        }
        else await speak(voice, help);
        if (result.remaining === 0) {
          await speak(voice, 'You’ve reached the family’s daily voice limit.');
          break;
        }
        if (!waitingForDetails) await speak(voice, 'What else can I do?');
      }
    } catch (error) {
      if (isCurrent(voice)) {
        failure = error.message || 'Trackline voice is temporarily unavailable.';
        await speak(voice, failure).catch(() => {});
      }
    } finally {
      if (session === voice) {
        stop();
        if (failure) show(failure);
      }
    }
  }

  function checkProfile() {
    const current = profile();
    if (session && current !== session.profile) stop();
    if (!requested || !current || session) return;
    requested = false;
    const member = tracklineAuth.membership;
    session = { profile: current, familyId: member.family_id, memberId: member.member_id, pending: null, controller: new AbortController() };
    run(session);
  }

  window.tracklineVoiceAssistant = {
    activate() { requested = true; checkProfile(); },
    deactivate: stop,
  };
  stopButton.addEventListener('click', stop);
  window.addEventListener('pagehide', stop);
  document.addEventListener('visibilitychange', checkProfile);
  new MutationObserver(checkProfile).observe(document.getElementById('root'), { childList: true });
})();
