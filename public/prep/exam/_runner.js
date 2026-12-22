/* ============================================================
   PrepRunner - the sitting screen.

   The rule: this screen holds NO rules of its own. The clock, the replay count
   and whether a write is still accepted are all decided by the server
   (server/exam-api.js); here we only draw what the server said and tell the
   candidate what is happening. So every save pulls fresh state back, and the
   local countdown is resynced from `secondsLeft` after each API call - drift on
   the candidate's machine cannot move the real deadline.
   ============================================================ */

/* Loudest sample, 0 to 1, below which a recording holds no speech. */
const QUIET = 0.01;

const PrepRunner = {
  attempt: null,
  activeSection: null,
  _tick: null,
  _saveTimer: null,
  _dirty: new Map(),          // questionId -> answer not yet sent
  _rec: null,                 // the MediaRecorder currently running
  _unsent: null,              // a finished take the server does not have yet

  /* ---------- Lifecycle ---------- */

  async mount() {
    const params = new URLSearchParams(location.search);
    const wantTest = params.get('test');

    let res = await PrepApi.get('/api/attempts/current');
    let att = res.ok ? res.data.attempt : null;

    /* Arriving to sit test B while test A is unfinished: the server allows one
       open attempt, so silently attaching to A means they press "start" on B
       and get A with no idea why. Say so, and let them choose. */
    if (att && wantTest && att.testId !== wantTest) {
      return this.showBusy(att);
    }

    /* Arrived from a specific test's "Start the test" button: open a new attempt. */
    if (!att && wantTest) {
      const started = await PrepApi.post('/api/attempts', { testId: wantTest });
      if (!started.ok) return this.showNone(started.data || {});
      att = started.data.attempt;
    }
    if (!att) return this.showNone({});

    this.setAttempt(att);
    PREP.qs('#loading').setAttribute('hidden', '');
    if (att.status === 'submitted') return this.showDone(null);

    PREP.qs('#runner').removeAttribute('hidden');
    PREP.qs('#ex-title').textContent = att.testTitle;
    this.renderParts();

    /* Open whichever part is already running, else the first part not yet finished. */
    const open = att.parts.find(p => p.open) ||
                 att.parts.find(p => !p.closedAt) || att.parts[0];
    if (open) this.showPart(open.sectionId, false);

    PREP.qs('#ex-submit').addEventListener('click', () => this.askSubmit());
    this.wireSubmitModal();
    /* Back after the last clock ran out with the tab closed: hand it in now. */
    if (this.allClosed()) return this.submit();

    /* Flush on leaving: closing the tab mid-answer must not lose what was just typed. */
    addEventListener('visibilitychange', () => { if (document.hidden) this.flush(); });
    addEventListener('pagehide', () => this.flush());
  },

  showNone(err) {
    PREP.qs('#loading').setAttribute('hidden', '');
    PREP.qs('#none').removeAttribute('hidden');
    /* When the server says why it refused, show exactly that reason. */
    if (err.error) PREP.qs('#none-why').textContent = err.error;
  },

  /** The printable report for a sitting opened by code (see /prep/ket-qua/). */
  reportUrl(tin) { return '/prep/ket-qua/?tin=' + encodeURIComponent(tin); },

  /** Another test is unfinished: say so, and offer both ways out. */
  showBusy(att) {
    this.attempt = att;
    PREP.qs('#loading').setAttribute('hidden', '');
    PREP.qs('#none').removeAttribute('hidden');
    PREP.qs('#none').querySelector('h2').textContent = 'You have another test unfinished';
    PREP.qs('#none-why').textContent =
      '"' + att.testTitle + '" has not been handed in. Only one test can be open at a time, so carry on with it or hand it in first.';
    const alt = PREP.qs('#none-alt');
    alt.removeAttribute('hidden');
    alt.href = '/prep/lam-bai/';
    alt.textContent = 'Carry on with it';
    /* The primary button becomes "hand in the unfinished one" - that is the
    action that clears the way to the new test, and without it they are
    stuck with nothing to press. */
    const main = PREP.qs('#none a.btn-primary');
    if (main) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary btn-md w-full';
      btn.textContent = 'Hand in the unfinished test';
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        await PrepApi.post('/api/attempts/' + att.id + '/submit');
        location.href = '/prep/lam-bai/' + location.search;
      });
      main.replaceWith(btn);
    }
  },

  showDone(summary) {
    PREP.qs('#runner').setAttribute('hidden', '');
    PREP.qs('#loading').setAttribute('hidden', '');
    PREP.qs('#done').removeAttribute('hidden');
    PREP.qs('#done-count').textContent = summary
      ? 'You answered ' + summary.answered + '/' + summary.total + ' items.'
      : 'This test was handed in earlier.';
    /* Once it is handed in the next thing wanted is the result, so the primary
       button goes straight there instead of dumping them in the library. */
    const link = PREP.qs('#done-result');
    if (link && this.attempt) link.href = this.attempt.tin ? this.reportUrl(this.attempt.tin) : '/prep/ket-qua/' + this.attempt.id + '/';
    this.stopClock();
  },

  /** Take the server's state, and pin each part's deadline to this machine's clock. */
  setAttempt(att) {
    for (const p of att.parts) if (p.secondsLeft != null) p.clockEnds = Date.now() + p.secondsLeft * 1000;
    this.attempt = att;
  },

  /* ---------- The list of parts ---------- */

  renderParts() {
    PREP.qs('#ex-parts').innerHTML = this.attempt.parts.map(p => {
      const done = !!p.closedAt;
      const label = (p.part ? 'Part ' + p.part : p.name);
      return '<button type="button" class="chip shrink-0" data-sec="' + p.sectionId + '"' +
        (p.sectionId === this.activeSection ? ' aria-pressed="true"' : ' aria-pressed="false"') +
        (done ? ' data-done="1"' : '') + '>' +
        PREP.esc(label) +
        (done ? ' ✓' : '') +
      '</button>';
    }).join('');
    PREP.qsa('[data-sec]').forEach(b => b.addEventListener('click', () =>
      this.showPart(+b.getAttribute('data-sec'), false)));
  },

  part(sectionId) {
    return this.attempt.parts.find(p => p.sectionId === sectionId);
  },

  /* ---------- A single part ---------- */

  async showPart(sectionId, skipFlush) {
    if (!skipFlush) await this.flush();
    /* Leaving a paced part abandons its per-item clocks. Coming back starts the
       part again at the first unanswered item, which is the same thing a reload
       does and for the same reason: those clocks only ever lived in this tab. */
    if (this.pace && this.pace.sectionId !== sectionId) {
      await this.stopRecording();
      this.stopPace();
    }
    this.activeSection = sectionId;
    const p = this.part(sectionId);
    if (!p) return;
    this.renderParts();

    const box = PREP.qs('#ex-part');
    const started = !!p.startedAt;
    const closed = !!p.closedAt || (p.secondsLeft === 0 && p.endsAt);

    /* A part with nothing in it. The blueprint keeps all ten parts on the paper
       even when the bank cannot fill one yet, because a paper missing Part E is
       a different exam from one whose Part E is still being written — and the
       honest version of the second is to say so here. Offering "Start this
       part" would start an unpausable clock over an empty screen. */
    if (!p.items.length) {
      box.innerHTML =
        '<div class="card p-8 text-center">' +
          '<h3 class="font-extrabold text-xl tracking-tight">' + PREP.esc(p.name) + '</h3>' +
          '<p class="text-muted text-[15px] mt-2 max-w-[46ch] mx-auto">' +
            'This part has no questions yet, so there is nothing to sit. It is on the paper ' +
            'because the exam has it - your result will not count it.' +
          '</p>' +
        '</div>';
      this.stopClock();
      PREP.qs('#ex-clock').setAttribute('hidden', '');
      return;
    }

    /* Not in the part yet: show a waiting screen with a start button. Pressing it
    starts a clock that cannot be paused, so say so first rather than
    letting someone trip into it. */
    if (!started) {
      box.innerHTML =
        '<div class="card p-8 text-center">' +
          '<h3 class="font-extrabold text-xl tracking-tight">' + PREP.esc(p.name) + '</h3>' +
          '<p class="text-muted text-[15px] mt-2">' + PREP.esc(p.type) + ' · ' + p.items.length + ' items' +
            (p.minutes ? ' · ' + p.minutes + ' min' : ' · no time limit') + '</p>' +
          /* The rules the exam states for this part, said before the clock starts
             rather than discovered inside it. */
          (p.minWords
            ? '<p class="text-[14px] font-semibold mt-3">Write at least <b>' + p.minWords + '</b> '
              + '<span>words.</span></p>' : '') +
          (p.plays === 1 && p.items.some(x => x.hasAudio)
            ? '<p class="text-[14px] font-semibold mt-1">Each recording plays once.</p>' : '') +
          /* Said here because it cannot be discovered later: by the time a
             candidate learns the passage goes away, it has gone away. */
          (p.pacing && p.pacing.read
            ? '<p class="text-[14px] font-semibold mt-1">One passage at a time. You get <b>' +
              p.pacing.read + '</b> <span>seconds to read it, then it disappears and you have</span> <b>' +
              p.pacing.answer + '</b> <span>seconds to rewrite it.</span></p>' : '') +
          (p.pacing && p.pacing.spoken
            ? '<p class="text-[14px] font-semibold mt-1"><b>' + p.items.length + '</b> ' +
                '<span>items, one after another. Each has its own recording.</span></p>' +
              '<ol class="text-[14px] text-start list-decimal ps-5 mt-3 grid gap-1 max-w-[44ch] mx-auto">' +
                (p.items.some(x => x.hasAudio || x.hasQuestionAudio)
                  ? '<li>Press Play to listen.</li>' : '') +
                (p.pacing.think
                  ? '<li><span>Read the situation. You have</span> <b>' + p.pacing.think + '</b> <span>seconds to think.</span></li>' : '') +
                '<li><span>Press Record and speak, up to</span> <b>' + p.pacing.answer + '</b> <span>seconds.</span></li>' +
                '<li>Press Stop when you finish, then go to the next item.</li>' +
              '</ol>'
            : '') +
          (p.minutes
            ? '<p class="text-[14px] font-semibold text-muted mt-4 max-w-[44ch] mx-auto">Pressing start begins the clock. When it runs out this part closes, and it cannot be reopened.</p>'
            : '') +
          '<button type="button" id="ex-enter" class="btn btn-primary btn-lg mt-6">Start this part</button>' +
        '</div>';
      PREP.qs('#ex-enter').addEventListener('click', () => this.enter(sectionId));
      this.stopClock();
      PREP.qs('#ex-clock').setAttribute('hidden', '');
      return;
    }

    /* A part the exam paces item by item is a different screen: one item, one
       phase, and no way to look ahead. Only while the part is OPEN - once it is
       finished the whole thing is shown at once, because then it is a record of
       what happened rather than an exam. */
    if (p.pacing && !closed) return this.showPaced(p);
    this.stopPace();

    box.innerHTML =
      '<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-4">' +
        '<h3 class="font-extrabold text-xl tracking-tight">' + PREP.esc(p.name) + '</h3>' +
        '<span class="text-[13px] font-semibold text-muted">' + p.items.length + ' items</span>' +
        (closed ? '<span class="badge badge-muted">Finished</span>' : '') +
      '</div>' +
      '<div class="grid gap-4">' + p.items.map((it, i) => this.itemHTML(p, it, i)).join('') + '</div>' +
      (closed ? '' :
        '<button type="button" id="ex-close" class="btn btn-ghost btn-md mt-6">Finish this part</button>');

    this.wireItems(p, closed);
    if (!closed) {
      const btn = PREP.qs('#ex-close');
      if (btn) btn.addEventListener('click', () => this.closePart(sectionId));
    }
    this.startClock(p);
  },

  /* ---------- Parts the exam paces item by item ---------- */

  /**
   * The parts the exam runs one item at a time.
   *
   * Two shapes, for two reasons.
   *
   * Part B takes its stimulus away:
   *
   *   "You will read a passage on the screen. The passage will disappear after
   *    30 seconds. After the passage disappears, you need to rewrite the meaning
   *    of it in your own words. You have 90 seconds to rewrite the passage."
   *
   * Before this, all three passages were rendered at once and stayed on screen
   * for the whole six minutes. Everything about that was defensible except the
   * one thing the part measures: nobody had to remember anything. Somebody
   * practising on it would have practised copying, and found that out on the day.
   *
   * Parts G, H, I and J are spoken. One item at a time, and the candidate runs
   * it: Play, Record, Stop, Next. Playing and recording used to start by
   * themselves, and when a sound failed to play the screen moved on to a live
   * microphone in silence - in a real sitting that cost most of three parts.
   *
   * ## What this does and does not guarantee
   *
   * The Part B passage is REMOVED from the page, not hidden with a class - a
   * hidden element is still there to be read. What it is not is tamper-proof:
   * the text arrived in the sitting payload, and somebody determined enough to
   * open the network tab can still read it. The real test runs in a locked-down
   * browser and this one runs in yours. The honest description is that this
   * makes the practice faithful, not that it makes cheating impossible - and a
   * candidate cheating themselves in practice has only bought a worse result
   * later.
   *
   * The part's own clock, on the server, still decides when the part ends. This
   * paces what happens inside that window.
   */
  pace: null,

  stopPace() {
    if (this.pace && this.pace.timer) clearInterval(this.pace.timer);
    /* And silence whatever is sounding. Leaving it playing means a question
       still being asked while the next item's microphone is open, which puts
       the question inside the candidate's own answer. */
    if (this.pace && this.pace.playing) {
      try { this.pace.playing.pause(); } catch (e) { /* already gone */ }
    }
    this.pace = null;
  },

  /**
   * Which item to start on after a reload.
   *
   * The phase timers live in this tab and nowhere else, so a refresh cannot be
   * made to resume mid-passage. Starting at the first item with nothing written
   * is the reading that costs a candidate least: it never re-shows a passage
   * somebody has already answered from, and it never skips one they have not.
   * A spoken part counts a saved recording as an answer, for the same reason.
   */
  firstUnanswered(p) {
    const done = it => String(it.answer || '').trim() || it.hasRecording;
    const i = p.items.findIndex(it => !done(it));
    return i < 0 ? p.items.length - 1 : i;
  },

  /** The phase an item opens in: read it, hear it, think about it, or answer. */
  firstPhase(p, it) {
    if (p.pacing.read) return 'read';
    /* Either recording puts the item in the listen phase. Part G's second and
       third items carry no passage — the group's first one has it — but they do
       carry their own spoken question, and without this they skipped straight
       to the answer window with nothing asked. */
    if (it && (it.hasAudio || it.hasQuestionAudio)) return 'listen';
    if (p.pacing.think) return 'think';
    return 'answer';
  },

  /** What comes after `phase`, or null when the item is over. */
  nextPhase(p, it, phase) {
    if (phase === 'read') return 'answer';
    if (phase === 'listen') return p.pacing.think ? 'think' : 'answer';
    if (phase === 'think') return 'answer';
    return null;
  },

  /** How many seconds this phase gets. */
  phaseSeconds(p, phase) {
    if (phase === 'read') return p.pacing.read;
    if (phase === 'think') return p.pacing.think;
    if (phase === 'listen') return 0;      /* as long as the recording lasts */
    return p.pacing.answer;
  },

  /**
   * The beep.
   *
   *   Part I  "After the beep you have 60 seconds to respond."
   *   Part J  "After 30 seconds you will hear another beep and your answer will
   *            be saved."
   *
   * Made rather than fetched: an oscillator is four lines, and an audio file
   * would be one more asset to ship, cache and get wrong on a slow connection at
   * the exact moment it is needed. Wrapped because a browser that refuses to
   * make sound before the page is interacted with must not take the exam down
   * with it - a missing beep is a smaller failure than a missing part.
   */
  beep(hz) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      this._audio = this._audio || new Ctx();
      const o = this._audio.createOscillator();
      const g = this._audio.createGain();
      o.frequency.value = hz || 880;
      g.gain.value = 0.08;
      o.connect(g); g.connect(this._audio.destination);
      o.start();
      o.stop(this._audio.currentTime + 0.18);
    } catch (e) { /* no sound is not a reason to stop the exam */ }
  },

  showPaced(p) {
    if (!this.pace || this.pace.sectionId !== p.sectionId) {
      this.stopPace();
      const index = this.firstUnanswered(p);
      this.pace = {
        sectionId: p.sectionId, index,
        phase: this.firstPhase(p, p.items[index]),
        endsAt: 0, timer: null
      };
    }
    this.renderPaced(p);
  },

  renderPaced(p) {
    const st = this.pace;
    const it = p.items[st.index];
    if (!it) { this.stopPace(); this.closePart(p.sectionId); return; }

    const spoken = p.pacing.spoken;
    const last = st.index === p.items.length - 1;
    /* Listening lasts as long as the recording and speaking starts on a button,
       so only reading, thinking and Part B's writing run on a clock from here. */
    const seconds = this.phaseSeconds(p, st.phase);
    const timed = seconds && !(spoken && st.phase === 'answer');
    if (st.timer) { clearInterval(st.timer); st.timer = null; }
    if (timed && !st.endsAt) st.endsAt = Date.now() + seconds * 1000;

    const noun = p.pacing.read ? 'Passage' : 'Item';
    PREP.qs('#ex-part').innerHTML =
      '<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-4">' +
        '<h3 class="font-extrabold text-xl tracking-tight">' + PREP.esc(p.name) + '</h3>' +
        '<span class="badge badge-muted"><span>' + noun + '</span>&nbsp;' + (st.index + 1) + '/' + p.items.length + '</span>' +
      '</div>' +
      '<article class="card p-5">' +
        '<p class="flex flex-wrap items-center gap-2.5 text-[13px] font-semibold">' +
          '<span class="badge ' + (st.phase === 'answer' ? 'badge-muted' : 'badge-ok') + '">' +
            this.phaseLabel(p, st.phase) + '</span>' +
          (seconds ? '<span class="ms-auto tabular-nums" data-pace-left>' + seconds + 's</span>' : '') +
        '</p>' +
        this.phaseBody(p, it, st.phase) +
      '</article>' +
      (spoken
        ? '<button type="button" id="ex-next" class="btn btn-ghost btn-md mt-6">' +
            (last ? 'Finish this part' : 'Next item') + '</button>'
        : '<button type="button" id="ex-close" class="btn btn-ghost btn-md mt-6">Finish this part</button>');

    const close = PREP.qs('#ex-close');
    if (close) close.addEventListener('click', () => {
      if (!last && !confirm(PREP.t('There are more items in this part. Finish it anyway?',
        'Phần này vẫn còn câu chưa làm. Bạn vẫn muốn kết thúc?'))) return;
      this.stopPace(); this.closePart(p.sectionId);
    });
    const next = PREP.qs('#ex-next');
    if (next) next.addEventListener('click', () => this.nextItem(p));
    this.startClock(p);

    if (st.phase === 'answer' && !spoken) {
      this.wireItems(p, false);
      const ta = PREP.qs('[data-answer="' + it.questionId + '"]');
      if (ta) ta.focus();
    }
    const play = PREP.qs('[data-pace-play]');
    if (play) play.addEventListener('click', () => this.playPaced(p, it, play));
    const skip = PREP.qs('[data-pace-ready]');
    if (skip) skip.addEventListener('click', () => { st.endsAt = Date.now(); this.paceTick(p); });
    const rec = PREP.qs('[data-rec]');
    if (rec) rec.addEventListener('click', () => this.toggleRecord(it.questionId, rec, p.pacing.answer));

    if (timed) {
      st.timer = setInterval(() => this.paceTick(p), 250);
      this.paceTick(p);
    }
  },

  /** On to the next spoken item, or out of the part after the last one. */
  async nextItem(p) {
    const st = this.pace;
    if (!st || st.leaving) return;
    st.leaving = true;
    await this.stopRecording();
    st.leaving = false;
    if (this.pace !== st) return;                    // the part ended meanwhile
    if (!p.items[st.index].hasRecording && !confirm(PREP.t(
      'You have not recorded this item, and you cannot come back to it. Continue?',
      'Bạn chưa ghi âm câu này và không thể quay lại. Vẫn tiếp tục?'))) return;
    if (st.index === p.items.length - 1) { this.stopPace(); return this.closePart(p.sectionId); }
    this.goToItem(p, st.index + 1);
  },

  goToItem(p, index) {
    this.stopPace();
    this.pace = { sectionId: p.sectionId, index, phase: this.firstPhase(p, p.items[index]), endsAt: 0, timer: null };
    this.renderPaced(p);
  },

  phaseLabel(p, phase) {
    if (phase === 'read') return 'Read and remember';
    if (phase === 'listen') return 'Listen';
    if (phase === 'think') return 'Think about your answer';
    if (p.pacing.spoken) return 'Speak now';
    return 'Write it in your own words';
  },

  phaseBody(p, it, phase) {
    if (phase === 'read') {
      return '<p class="text-[15px] leading-relaxed whitespace-pre-wrap mt-4">' + PREP.esc(it.prompt) + '</p>' +
        '<p class="text-[13px] text-muted font-semibold mt-4">' +
          'The passage disappears when the time runs out. You cannot get it back.</p>';
    }
    if (phase === 'listen') {
      return this.promptHTML(p, it) +
        '<div class="flex flex-wrap items-center gap-2.5 mt-4">' +
          '<button type="button" class="btn btn-primary btn-md" data-pace-play>' +
            PREP.icon('play', 'w-4 h-4') + '<span>Play</span></button>' +
          '<span class="text-[13px] font-semibold text-muted" role="status" data-play-state>Plays once - no replay</span>' +
        '</div>';
    }
    if (phase === 'think') {
      return this.promptHTML(p, it) +
        '<div class="flex flex-wrap items-center gap-2.5 mt-4">' +
          '<button type="button" class="btn btn-soft btn-md" data-pace-ready>I am ready to speak</button>' +
        '</div>';
    }
    if (p.pacing.spoken) {
      return this.promptHTML(p, it) +
        (this.pace.note ? '<p class="text-[13px] font-semibold text-danger mt-3">' + this.pace.note + '</p>' : '') +
        '<div class="flex flex-wrap items-center gap-2.5 mt-4">' +
          '<button type="button" class="btn btn-primary btn-md" data-rec="' + it.questionId + '"' +
            (it.hasRecording ? ' disabled' : '') + '>' +
            PREP.icon('mic', 'w-4 h-4') + '<span>Record</span></button>' +
          '<span class="text-[13px] font-semibold text-muted" role="status" data-rec-state="' + it.questionId + '">' +
            (it.hasRecording ? 'Recording saved' : 'Press Record, then speak') + '</span>' +
        '</div>';
    }
    /* The prompt is deliberately absent here: this is Part B's writing phase. */
    return '<p class="text-[13px] text-muted font-semibold mt-1">' +
        'Include all the details you can - this is not a summary.</p>' +
      '<textarea class="input mt-3" rows="10" data-answer="' + it.questionId + '" ' +
        'aria-label="Rewrite the passage"></textarea>';
  },

  /**
   * The prompt of a spoken item.
   *
   * Part G shows every question of the passage from the start, current one in
   * bold: a passage this long cannot be held in memory for questions nobody has
   * seen yet.
   */
  promptHTML(p, it) {
    const size = p.pacing.group || 1;
    const from = Math.floor(p.items.indexOf(it) / size) * size;
    const group = p.items.slice(from, from + size);
    if (group.length < 2) {
      return '<p class="text-[15px] leading-relaxed whitespace-pre-wrap mt-4">' + PREP.esc(it.prompt) + '</p>';
    }
    return '<p class="text-[13px] font-semibold text-muted mt-4">Questions about this passage</p>' +
      '<ol class="text-[15px] leading-relaxed list-decimal ps-5 mt-1 grid gap-1">' +
        group.map(q => '<li class="' + (q === it ? 'font-bold' : 'text-muted') + '">' + PREP.esc(q.prompt) + '</li>').join('') +
      '</ol>';
  },

  /**
   * Play what this item has, then open the next phase.
   *
   * Part G's first item has two recordings, the passage and its own question;
   * everything else has one. Each file is fetched whole before it sounds: the
   * server counts a play when it sends the bytes, so holding them lets a play
   * the browser refused be tried again without costing the one play allowed.
   */
  async playPaced(p, it, btn) {
    const st = this.pace;
    const state = PREP.qs('[data-play-state]');
    const base = '/api/attempts/' + this.attempt.id + '/items/' + it.questionId + '/';
    st.queue = st.queue || [it.hasAudio && 'audio', it.hasQuestionAudio && 'question-audio'].filter(Boolean);
    const failed = why => { state.textContent = why; btn.disabled = false; };

    btn.disabled = true;
    while (st.queue.length) {
      if (!st.clip) {
        state.textContent = 'Loading…';
        const res = await fetch(base + st.queue[0], { credentials: 'same-origin' }).catch(() => null);
        const blob = res && res.ok ? await res.blob().catch(() => null) : null;
        if (this.pace !== st) return;
        /* Played before a reload, or never recorded: say so on the next screen
           rather than leave somebody waiting for a sound. */
        if (res && (res.status === 429 || res.status === 404)) {
          st.note = 'This recording has already been played.';
          st.queue.shift();
          continue;
        }
        if (!blob) return failed('The recording did not load. Press Play again.');
        st.clip = URL.createObjectURL(blob);
      }
      state.textContent = 'Playing…';
      const heard = await new Promise(resolve => {
        const audio = new Audio(st.clip);
        st.playing = audio;
        audio.addEventListener('ended', () => resolve(true));
        audio.addEventListener('error', () => resolve(false));
        audio.play().catch(() => resolve(false));
      });
      if (this.pace !== st) return;
      st.playing = null;
      if (!heard) return failed('No sound came out. Check your speakers, then press Play again.');
      URL.revokeObjectURL(st.clip);
      st.clip = null;
      st.queue.shift();
    }
    st.phase = this.nextPhase(p, it, 'listen');
    st.endsAt = 0;
    this.renderPaced(p);
  },

  /**
   * One tick of a timed phase: reading into writing, thinking into speaking.
   *
   * The written answer is flushed BEFORE the screen changes. What somebody typed
   * in the last second of a 90-second window is the part they were most rushed
   * over, and losing it to a re-render would be the platform's fault rather than
   * theirs.
   */
  paceTick(p) {
    const st = this.pace;
    if (!st) return;
    const left = Math.max(0, Math.ceil((st.endsAt - Date.now()) / 1000));
    const el = PREP.qs('[data-pace-left]');
    if (el) el.textContent = left + 's';
    if (left > 0) return;

    clearInterval(st.timer);
    st.timer = null;

    const next = this.nextPhase(p, p.items[st.index], st.phase);
    if (next) {
      if (p.pacing.spoken) this.beep(880);
      st.phase = next;
      st.endsAt = 0;
      this.renderPaced(p);
      return;
    }
    this.flush().then(() => {
      if (this.pace !== st) return;
      if (st.index === p.items.length - 1) { this.stopPace(); this.closePart(p.sectionId); return; }
      this.goToItem(p, st.index + 1);
    });
  },

  /**
   * What the play button's caption should say.
   *
   * "1 replays left" was both ungrammatical and wrong. On a part that plays once
   * - which on VPET is every audio part - the single play remaining is the FIRST
   * one, and calling it a replay tells the candidate they have already had their
   * turn. What they need to know before clicking is that there is no second
   * chance.
   */
  playLabel(p, left) {
    if (left <= 0) return 'Already played';
    if (p && p.plays === 1) return 'Plays once - no replay';
    return left === 1 ? '1 replay left' : left + ' replays left';
  },

  /** Words written, against the floor the exam sets. */
  countWords(text) {
    const t = String(text || '').trim();
    return t ? t.split(/\s+/).length : 0;
  },

  /* The number and the words around it are separate nodes on purpose. i18n.js
     translates whole text nodes against a dictionary, so "12 of 100 words" can
     never match a key while "of 100 words" can. */
  wordCountSuffix(text, min) {
    return this.countWords(text) >= min ? 'words - the minimum is met' : 'of ' + min + ' words';
  },

  wordCountHTML(qid, text, min) {
    return '<p class="text-[13px] font-semibold mt-2" role="status">' +
      '<b data-wc="' + qid + '">' + this.countWords(text) + '</b> ' +
      '<span data-wc-note="' + qid + '">' + PREP.esc(this.wordCountSuffix(text, min)) + '</span>' +
    '</p>';
  },

  /** One item: the prompt, somewhere to answer, and a play / record button if needed */
  itemHTML(p, it, i) {
    const id = 'q' + it.questionId;
    let body;
    if (it.type === 'mcq') {
      body = '<div class="grid gap-2 mt-3">' + it.options.map((o, k) =>
        '<label class="flex items-start gap-2.5 rounded-xl border border-line px-3.5 py-2.5 cursor-pointer">' +
          '<input type="radio" name="' + id + '" value="' + PREP.esc(o) + '" ' +
            (o === it.answer ? 'checked ' : '') +
            'class="w-4 h-4 mt-0.5 accent-[color:var(--color-accent)] shrink-0" ' +
            'data-answer="' + it.questionId + '" aria-label="Option ' + (k + 1) + '">' +
          '<span class="text-[14px]">' + PREP.esc(o) + '</span>' +
        '</label>').join('') + '</div>';
    } else if (it.type === 'speaking') {
      body =
        '<div class="flex flex-wrap items-center gap-2.5 mt-3">' +
          '<button type="button" class="btn btn-soft btn-md" data-rec="' + it.questionId + '">' +
            PREP.icon('mic', 'w-4 h-4') + '<span>Record</span></button>' +
          '<span class="text-[13px] font-semibold text-muted" data-rec-state="' + it.questionId + '">' +
            (it.hasRecording ? 'Recording saved' : 'Not recorded') + '</span>' +
        '</div>';
    } else if (it.type === 'essay') {
      /* Part D is nine minutes and at least a hundred words; six rows made that
         look like a comment box. The floor comes from the blueprint, so a part
         without one simply gets no counter rather than an invented target. */
      const min = p.minWords || 0;
      body = '<textarea class="input mt-3" rows="' + (min ? 14 : 8) + '" data-answer="' + it.questionId + '" ' +
        (min ? 'data-min-words="' + min + '" ' : '') +
        'aria-label="Your writing">' + PREP.esc(it.answer) + '</textarea>' +
        (min ? this.wordCountHTML(it.questionId, it.answer, min) : '');
    } else {
      body = '<input class="input mt-3" data-answer="' + it.questionId + '" ' +
        'value="' + PREP.esc(it.answer) + '" aria-label="Your answer">';
    }

    const audio = it.hasAudio
      ? '<div class="flex flex-wrap items-center gap-2.5 mt-3">' +
          '<button type="button" class="btn btn-soft btn-sm" data-play="' + it.questionId + '"' +
            (it.replaysLeft <= 0 ? ' disabled' : '') + '>' +
            PREP.icon('play', 'w-4 h-4') + '<span>Listen</span></button>' +
          '<span class="text-[13px] font-semibold text-muted" data-plays="' + it.questionId + '">' +
            PREP.esc(this.playLabel(p, it.replaysLeft)) + '</span>' +
        '</div>'
      : '';

    return '<article class="card p-5" data-item="' + it.questionId + '">' +
      '<p class="flex gap-2.5">' +
        '<span class="w-6 shrink-0 text-[13px] font-bold text-muted">' + (i + 1) + '</span>' +
        '<span class="text-[15px] leading-relaxed whitespace-pre-wrap">' + PREP.esc(it.prompt) + '</span>' +
      '</p>' + audio + body +
    '</article>';
  },

  wireItems(p, closed) {
    PREP.qsa('[data-answer]').forEach(el => {
      if (closed) { el.disabled = true; return; }
      const qid = +el.getAttribute('data-answer');
      const ev = el.type === 'radio' ? 'change' : 'input';
      el.addEventListener(ev, () => {
        this._dirty.set(qid, el.type === 'radio' ? el.value : el.value);
        const min = +(el.getAttribute('data-min-words') || 0);
        if (min) {
          const n = PREP.qs('[data-wc="' + qid + '"]');
          const note = PREP.qs('[data-wc-note="' + qid + '"]');
          const met = this.countWords(el.value) >= min;
          if (n) n.textContent = this.countWords(el.value);
          if (note) note.textContent = this.wordCountSuffix(el.value, min);
          if (n && n.parentElement) {
            n.parentElement.classList.toggle('text-muted', !met);
            n.parentElement.classList.toggle('text-accent-strong', met);
          }
        }
        this.saveSoon();
      });
      el.addEventListener('blur', () => this.flush());
    });
    PREP.qsa('[data-play]').forEach(b => b.addEventListener('click', () => this.play(+b.getAttribute('data-play'))));
    PREP.qsa('[data-rec]').forEach(b => {
      if (closed) { b.disabled = true; return; }
      b.addEventListener('click', () => this.toggleRecord(+b.getAttribute('data-rec'), b));
    });
  },

  async enter(sectionId) {
    const r = await PrepApi.post('/api/attempts/' + this.attempt.id + '/parts/' + sectionId + '/start');
    if (!r.ok) { PrepChrome.toast(PrepApi.err(r), 'error'); return; }
    await this.refresh();
    this.showPart(sectionId, true);
  },

  async closePart(sectionId) {
    await this.stopRecording();
    await this.flush();
    const r = await PrepApi.post('/api/attempts/' + this.attempt.id + '/parts/' + sectionId + '/close');
    if (!r.ok) { PrepChrome.toast(PrepApi.err(r), 'error'); return; }
    await this.refresh();
    if (this.allClosed()) return this.submit();
    this.showPart(sectionId, true);
  },

  /* ---------- The clock ---------- */

  startClock(p) {
    this.stopClock();
    const box = PREP.qs('#ex-clock');
    if (!p.endsAt) { box.setAttribute('hidden', ''); return; }
    box.removeAttribute('hidden');
    let left = 0;
    const paint = () => {
      left = Math.max(0, Math.ceil((p.clockEnds - Date.now()) / 1000));
      const m = Math.floor(left / 60), s = left % 60;
      PREP.qs('#ex-clock-text').textContent = m + ':' + String(s).padStart(2, '0');
      /* Change colour under a minute - the one moment the clock should draw the eye. */
      box.classList.toggle('clock-low', left <= 60);
    };
    paint();
    this._tick = setInterval(async () => {
      paint();
      if (left === 0) {
        this.stopClock();
        /* Whatever is being said right now is still an answer. */
        await this.stopRecording();
        await this.flush();
        await this.refresh();
        PrepChrome.toast('Time is up for this part', 'error');
        /* The last clock on the paper ran out: nothing can change any more, so
           hand it in rather than leave a sitting nobody may ever submit. */
        if (this.allClosed()) return this.submit();
        this.showPart(p.sectionId, true);
      }
    }, 1000);
  },

  allClosed() {
    return this.attempt.parts.every(p => !p.items.length || p.closedAt || (p.endsAt && p.secondsLeft === 0));
  },

  stopClock() { if (this._tick) { clearInterval(this._tick); this._tick = null; } },

  /* ---------- Saving ---------- */

  saveSoon() {
    PREP.qs('#ex-saved').textContent = 'Saving…';
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.flush(), 1200);
  },

  /** Send every pending answer. The server reports which it kept and which it did not. */
  async flush() {
    clearTimeout(this._saveTimer);
    if (!this._dirty.size || !this.attempt) return;
    const answers = [...this._dirty].map(([questionId, answer]) => ({ questionId, answer }));
    this._dirty.clear();
    const r = await PrepApi.patch('/api/attempts/' + this.attempt.id + '/answers', { answers });
    const el = PREP.qs('#ex-saved');
    if (!r.ok) {
      /* Back in the queue, unless typed over since: a dropped connection must not
         turn into an answer that is never sent again. */
      for (const a of answers) if (!this._dirty.has(a.questionId)) this._dirty.set(a.questionId, a.answer);
      el.textContent = 'Not saved';
      return;
    }
    const rejected = (r.data.rejected || []).length;
    /* Say so when an answer was refused: silence here means someone believes they
    answered while the server kept nothing at all. */
    el.textContent = rejected
      ? rejected + ' answers were too late to save (the part had closed)'
      : 'Saved';
    if (rejected) await this.refresh();
  },

  /** Pull the real state back from the server (clock, replays, stored answers) */
  async refresh() {
    const r = await PrepApi.get('/api/attempts/' + this.attempt.id);
    if (r.ok && r.data.attempt) this.setAttempt(r.data.attempt);
    this.renderParts();
  },

  /* ---------- Listening ---------- */

  async play(questionId) {
    const btn = PREP.qs('[data-play="' + questionId + '"]');
    const label = PREP.qs('[data-plays="' + questionId + '"]');
    /* Which part this item belongs to, so the caption can say "plays once"
       rather than counting replays that do not exist. */
    const p = this.part(this.activeSection);
    if (!btn || btn.disabled) return;
    btn.disabled = true;

    /* Fetch first to learn whether the server will allow the replay: assigning
       straight to <audio src> turns a 429 into a bare "cannot play". */
    const url = '/api/attempts/' + this.attempt.id + '/items/' + questionId + '/audio';
    let blob;
    /* Read off the server's header, not off the caption. It used to be recovered
       with label.textContent.match(/\d+/) — so a caption without a digit in it,
       which is every caption on a part that plays once, silently became zero. */
    let left = 0;
    try {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) {
        const msg = await res.json().catch(() => ({}));
        label.textContent = msg.error || 'Cannot play this';
        if (res.status === 429) label.textContent = 'Already played';
        return;
      }
      left = +(res.headers.get('X-Replays-Left') || 0);
      label.textContent = this.playLabel(p, left);
      blob = await res.blob();
    } catch (e) {
      label.textContent = 'Connection lost';
      btn.disabled = false;
      return;
    }

    /* Played through a blob URL, which the document's CSP has to allow
       (media-src blob: in server.js). It did not, once: every one of these
       plays was refused after the replay had been spent, and the screen — no
       error handler, a caption still reading "plays once" — said nothing. */
    const src = URL.createObjectURL(blob);
    const audio = new Audio(src);
    audio.addEventListener('ended', () => {
      URL.revokeObjectURL(src);
      btn.disabled = left <= 0;
    });
    /* Whichever way it fails, say so and give the button back: the server has
       counted the play, but a locked button under a silent screen is the one
       state that tells the candidate nothing at all. */
    const failed = why => {
      URL.revokeObjectURL(src);
      label.textContent = why;
      btn.disabled = false;
    };
    audio.addEventListener('error', () => failed('Cannot play this'));
    audio.play().catch(e => failed(e && e.name === 'NotAllowedError'
      ? 'The browser blocked autoplay' : 'Cannot play this'));
  },

  /* ---------- Recording ---------- */

  /**
   * Record / Stop / Upload again: one button.
   *
   * `limit` is the seconds a paced item allows. With it there is one take, and
   * the recording stops by itself when they run out.
   */
  async toggleRecord(questionId, btn, limit) {
    const state = PREP.qs('[data-rec-state="' + questionId + '"]');

    if (this._rec && this._rec.questionId === questionId) return this.stopRecording();
    if (this._rec) { PrepChrome.toast('Already recording another item', 'error'); return; }
    if (this._unsent && this._unsent.questionId === questionId) return this.uploadRecording(btn, state, limit);
    if (!navigator.mediaDevices || !window.MediaRecorder) {
      state.textContent = 'This browser cannot record';
      return;
    }

    let stream;
    btn.disabled = true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      /* Refusing microphone access is the candidate's choice, not a system fault
         - say what is needed instead of reporting a breakage. */
      btn.disabled = false;
      state.textContent = 'This page has not been given microphone access';
      return;
    }
    btn.disabled = false;
    /* They moved on while the browser was still asking for permission. */
    if (!btn.isConnected) { stream.getTracks().forEach(t => t.stop()); return; }

    const chunks = [];
    const recorder = new MediaRecorder(stream);
    const rec = this._rec = { questionId, recorder };
    recorder.addEventListener('dataavailable', e => { if (e.data.size) chunks.push(e.data); });
    rec.done = new Promise(resolve => recorder.addEventListener('stop', async () => {
      clearInterval(rec.timer);
      stream.getTracks().forEach(t => t.stop());
      this._rec = null;
      btn.classList.remove('btn-danger');
      clearInterval(rec.meter);
      this._unsent = { questionId, silent: rec.samples > 10 && rec.peak < QUIET,
        blob: new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }) };
      await this.uploadRecording(btn, state, limit);
      resolve();
    }));
    if (limit) {
      this.beep(880);
      const endsAt = Date.now() + limit * 1000;
      const clock = PREP.qs('[data-pace-left]');
      rec.timer = setInterval(() => {
        const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
        if (clock) clock.textContent = left + 's';
        if (!left) { this.beep(660); this.stopRecording(); }
      }, 250);
    }
    recorder.start();
    btn.querySelector('span').textContent = 'Stop';
    btn.classList.add('btn-danger');
    state.textContent = 'Recording…';
    this.meter(rec, stream, state);
  },

  /**
   * Watch whether the microphone hears anything at all.
   *
   * A muted headset records silence without an error: a real sitting came back
   * as seven empty recordings that the screen had called saved.
   */
  meter(rec, stream, state) {
    rec.peak = rec.samples = 0;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = this._audio = this._audio || new Ctx();
      ctx.resume();
      const analyser = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(analyser);
      const wave = new Float32Array(analyser.fftSize);
      rec.meter = setInterval(() => {
        if (ctx.state !== 'running') return;        // a sleeping context reads as silence
        analyser.getFloatTimeDomainData(wave);
        for (const v of wave) rec.peak = Math.max(rec.peak, Math.abs(v));
        rec.samples++;
        const text = rec.samples > 30 && rec.peak < QUIET ? 'We cannot hear you. Check your microphone.' : 'Recording…';
        if (state.textContent !== text) state.textContent = text;
      }, 100);
    } catch (e) { /* no meter is not a reason to stop the exam */ }
  },

  /** Stop whatever is being recorded; resolves once it is saved or has failed. */
  async stopRecording() {
    const rec = this._rec;
    if (!rec) return;
    if (rec.recorder.state !== 'inactive') rec.recorder.stop();
    await rec.done;
  },

  /** Send the take in hand. Kept until the server has it, so a dropped
      connection costs a second press and not the answer. */
  async uploadRecording(btn, state, limit) {
    const { questionId, blob, silent } = this._unsent;
    const label = btn.querySelector('span');
    btn.disabled = true;
    state.textContent = 'Uploading…';
    const res = await fetch('/api/attempts/' + this.attempt.id + '/items/' + questionId + '/recording', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': blob.type || 'audio/webm', 'X-CSRF-Token': PrepApi.csrf() },
      body: blob
    }).catch(() => null);
    if (!res || !res.ok) {
      const msg = res ? await res.json().catch(() => ({})) : {};
      state.textContent = msg.error || 'Could not upload the recording';
      label.textContent = 'Upload again';
      btn.disabled = false;
      return;
    }
    this._unsent = null;
    for (const p of this.attempt.parts) for (const it of p.items) if (it.questionId === questionId) it.hasRecording = true;
    label.textContent = 'Record';
    if (silent) {
      state.textContent = 'We heard nothing in that recording. Check your microphone, then record again.';
      btn.disabled = false;
      return;
    }
    state.textContent = 'Recording saved';
    btn.disabled = !!limit;
    const next = PREP.qs('#ex-next');
    if (limit && next) { next.classList.replace('btn-ghost', 'btn-primary'); next.focus(); }
  },

  /* ---------- Handing in ---------- */

  wireSubmitModal() {
    const modal = PREP.qs('#submit-modal');
    PREP.qsa('[data-close]', modal).forEach(b => b.addEventListener('click', () => modal.classList.remove('show')));
    modal.addEventListener('click', e => { if (e.target === modal) modal.classList.remove('show'); });
    PREP.qs('#sm-go').addEventListener('click', () => this.submit());
  },

  askSubmit() {
    const total = this.attempt.parts.reduce((a, p) => a + p.items.length, 0);
    const answered = this.attempt.parts.reduce((a, p) =>
      a + p.items.filter(i => (i.answer && i.answer.trim()) || i.hasRecording).length, 0);
    PREP.qs('#sm-body').textContent = answered < total
      ? 'You answered ' + answered + '/' + total + ' items. Once handed in, nothing can be changed.'
      : 'You answered all ' + total + ' items. Once handed in, nothing can be changed.';
    PREP.qs('#submit-modal').classList.add('show');
  },

  async submit() {
    await this.stopRecording();
    await this.flush();
    if (this._dirty.size) {
      PREP.qs('#submit-modal').classList.remove('show');
      PrepChrome.toast('Some answers are not saved yet. Check your connection, then hand in again.', 'error');
      return;
    }
    const r = await PrepApi.post('/api/attempts/' + this.attempt.id + '/submit');
    PREP.qs('#submit-modal').classList.remove('show');
    if (!r.ok) { PrepChrome.toast(PrepApi.err(r), 'error'); return; }
    /* Code sittings go straight to their report; without a TIN keep the old screen */
    const tin = r.data.tin || this.attempt.tin;
    if (tin) { location.href = this.reportUrl(tin); return; }
    this.showDone(r.data);
  }
};
