/* Voice fills the existing activity form. Only its normal Save action writes an event. */
(() => {
  const recordingFormats = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'];
  const maxRecordingMs = 20_000;
  const maxAudioBytes = 1_000_000;
  const melbourneDay = new Intl.DateTimeFormat('en-AU', { dateStyle: 'short', timeZone: 'Australia/Melbourne' });
  const dailyLimit = new Map();
  const limitMessage = 'Daily voice limit reached. You can still enter activities manually.';
  const field = id => document.getElementById(id);
  const panel = () => field('calendar-voice');
  let active = null;

  function owner() {
    const membership = tracklineAuth.membership;
    if (!ui.modalOpen || ui.editingId || tracklineAuth.demo || !isParentLoggedIn()) return null;
    return JSON.stringify([membership.family_id, membership.member_id, tracklineAuth.revision || 0]);
  }

  function isCurrent(capture) {
    return active === capture && capture.owner === owner() && !!panel();
  }

  function limitReached() {
    return dailyLimit.get(tracklineAuth.membership?.family_id) === melbourneDay.format();
  }

  function controls() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return '';
    const limited = limitReached();
    return '<div class="field" id="calendar-voice">' +
      '<button type="button" class="btn ghost" id="calendar-voice-button" ' + (limited ? 'disabled' : '') + '>Use voice</button>' +
      '<small style="display:block;margin-top:6px">Speak one activity in English or Telugu. The recording is sent to OpenAI to create a draft.</small>' +
      '<small id="calendar-voice-status" style="display:block" role="status" aria-live="polite">' + (limited ? limitMessage : '') + '</small></div>';
  }

  function paint() {
    if (!active || !isCurrent(active)) return;
    const button = field('calendar-voice-button');
    const save = field('activity-save');
    const phase = active.phase;
    button.textContent = {
      idle: 'Use voice', starting: 'Waiting for microphone…', recording: 'Stop recording', processing: 'Creating draft…',
    }[phase];
    button.disabled = phase === 'starting' || phase === 'processing' || (phase === 'idle' && limitReached());
    save.disabled = phase !== 'idle';
    save.textContent = active.hasDraft ? 'Confirm & save' : 'Save';
    field('calendar-voice-status').textContent = active.message || (limitReached() ? limitMessage : '');
  }

  function releaseMic(capture) {
    clearTimeout(capture.timer);
    capture.stream?.getTracks().forEach(track => track.stop());
    capture.stream = null;
  }

  function reset() {
    if (!active) return;
    const capture = active;
    active = null;
    capture.controller?.abort();
    if (capture.recorder && capture.recorder.state !== 'inactive') capture.recorder.stop();
    releaseMic(capture);
  }

  function activityFields() {
    return [...panel().closest('.modal').querySelectorAll('input, select, textarea')];
  }

  function beforeRender() {
    if (!active) return;
    if (!isCurrent(active)) { reset(); return; }
    active.values = activityFields().map(control => control.type === 'checkbox' ? control.checked : control.value);
  }

  function afterRender() {
    if (!active) return;
    if (!isCurrent(active)) { reset(); return; }
    if (active.values) {
      activityFields().forEach((control, index) => {
        if (control.type === 'checkbox') control.checked = active.values[index];
        else control.value = active.values[index];
      });
      toggleRecurFields(field('f_recurWeekly').checked);
      toggleDriveFields(field('f_needsDrive').checked);
      active.values = null;
    }
    paint();
  }

  function applyDraft(draft) {
    const normalizedName = value => value.normalize('NFKC').trim().toLocaleLowerCase('en-AU');
    const person = normalizedName(draft.person || '');
    const member = field('f_member');
    const options = [...member.options];
    const matches = options.filter(option => normalizedName(option.textContent) === person);
    const firstNameMatches = options.filter(option => normalizedName(option.textContent).split(/\s+/)[0] === person);
    const candidates = matches.length ? matches : firstNameMatches;
    member.value = candidates.length === 1 ? candidates[0].value : '';
    if (member.value) resetColorToMember();

    field('f_title').value = draft.title || '';
    field('f_date').value = draft.date || '';
    field('f_start').value = draft.startTime || '';
    field('f_end').value = '';
    if (draft.startTime) onStartChange();
    if (draft.endTime) field('f_end').value = draft.endTime;
    field('f_location').value = draft.location || '';
    field('f_notes').value = draft.notes || '';
    field('f_recurWeekly').checked = draft.repeatWeekly;
    field('f_recurrenceEndDate').value = draft.repeatWeekly ? (draft.repeatUntil || '') : '';
    setActivityDayPreset(draft.repeatWeekly ? draft.weekdays : []);
    toggleRecurFields(draft.repeatWeekly);
  }

  function canSave() {
    if (!active || !isCurrent(active)) return true;
    if (active.phase !== 'idle') return false;
    if (!active.hasDraft) return true;

    const start = field('f_start');
    const end = field('f_end');
    if (start.value && !end.value) onStartChange();
    const date = field('f_date');
    const weekly = field('f_recurWeekly').checked;
    const day = panel().closest('.modal').querySelector('.f_activity_day:checked');
    const missing = [
      [!field('f_title').value.trim(), 'an activity title', field('f_title')],
      [!field('f_member').value, 'a family member', field('f_member')],
      [weekly ? !day : !date.value, weekly ? 'a weekday' : 'a date', weekly ? document.querySelector('.f_activity_day') : date],
      [!start.value, 'a start time', start],
      [!!start.value && !!end.value && end.value <= start.value, 'an end time after the start', end],
    ].filter(([needed]) => needed);
    if (!missing.length) return true;
    const details = new Intl.ListFormat('en', { type: 'conjunction' }).format(missing.map(([, label]) => label));
    active.message = 'Enter ' + details + ' before saving.';
    paint();
    missing[0][2]?.focus();
    return false;
  }

  function toBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('The recording could not be read. Please try again.'));
      reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
      reader.readAsDataURL(blob);
    });
  }

  async function processRecording(capture, chunks, mimeType) {
    releaseMic(capture);
    if (!isCurrent(capture)) return;
    capture.phase = 'processing';
    capture.message = 'Creating your activity draft…';
    paint();
    try {
      const blob = new Blob(chunks, { type: mimeType });
      if (!blob.size || blob.size > maxAudioBytes) {
        throw new Error('The recording was empty or too large. Please try a short recording.');
      }
      const audio = await toBase64(blob);
      if (!isCurrent(capture)) return;
      capture.controller = new AbortController();
      const response = await tracklineAuth.fetch('/api/calendar-voice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ familyId: capture.familyId, audio, mimeType }),
        signal: capture.controller.signal,
      });
      const result = await response.json().catch(() => ({}));
      if (!isCurrent(capture)) return;
      if (result.remaining === 0) dailyLimit.set(capture.familyId, melbourneDay.format());
      if (!response.ok || !result.draft) throw new Error(result.error || 'Could not create an activity draft. Try again or enter it manually.');
      applyDraft(result.draft);
      capture.hasDraft = true;
      capture.message = 'Review or edit the draft, then choose Confirm & save.';
    } catch (error) {
      if (isCurrent(capture)) capture.message = error.message;
    } finally {
      capture.controller = null;
      capture.phase = 'idle';
      paint();
    }
  }

  function stopRecording(capture) {
    if (!isCurrent(capture)) return;
    if (capture.recorder?.state !== 'recording') return;
    capture.phase = 'processing';
    paint();
    capture.recorder.stop();
  }

  async function startRecording() {
    const profile = owner();
    if (!profile || limitReached()) return;
    const capture = active ||= { owner: profile, familyId: tracklineAuth.membership.family_id, hasDraft: false };
    if (!isCurrent(capture)) return;
    capture.phase = 'starting';
    capture.message = '';
    paint();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!isCurrent(capture)) { stream.getTracks().forEach(track => track.stop()); return; }
      capture.stream = stream;
      const format = recordingFormats.find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, format ? { mimeType: format } : undefined);
      const chunks = [];
      capture.recorder = recorder;
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => {
        capture.recorder = null;
        releaseMic(capture);
        capture.phase = 'idle';
        capture.message = 'The microphone recording failed. Try again or enter the activity manually.';
        paint();
      };
      recorder.onstop = () => {
        if (capture.recorder !== recorder) return;
        capture.recorder = null;
        const mimeType = (recorder.mimeType || chunks[0]?.type || format || '').split(';')[0].toLowerCase();
        processRecording(capture, chunks, mimeType);
      };
      recorder.start();
      capture.phase = 'recording';
      capture.message = 'Recording…';
      capture.timer = setTimeout(() => stopRecording(capture), maxRecordingMs);
      paint();
    } catch {
      releaseMic(capture);
      if (!isCurrent(capture)) return;
      capture.phase = 'idle';
      capture.message = 'Could not access the microphone. Check browser permissions or enter the activity manually.';
      paint();
    }
  }

  document.addEventListener('click', event => {
    if (!event.target.closest('#calendar-voice-button')) return;
    if (active?.phase === 'recording') stopRecording(active);
    else if (!active || active.phase === 'idle') startRecording();
  });
  new MutationObserver(() => {
    if (active && !isCurrent(active)) reset();
  }).observe(field('root'), { childList: true });
  window.addEventListener('pagehide', reset);

  window.tracklineCalendarVoice = { controls, beforeRender, afterRender, canSave, reset };
})();
