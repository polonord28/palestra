// User interface of the app. One page; each "view" is rebuilt from `state`
// by render(). Buttons carry data-action="..." and are handled in onClick().
// The pure logic lives in logic.js, storage in db.js.

import * as logic from './logic.js';
import * as db from './db.js';

const APP_VERSION = '0.1.0';
const PHOTO_MAX_SIDE_PX = 480;     // photos are shrunk to this size before saving
const PHOTO_JPEG_QUALITY = 0.8;
const REST_STEP_SECONDS = 15;      // +/- buttons of the rest timer
const TIMER_TICK_MS = 250;
const VIBRATION_PATTERN_MS = [400, 200, 400, 200, 400];
const SYMBOLS = ['🏋️', '💪', '🦵', '🏃', '🚴', '🚣', '🧘', '🤸', '⏱️', '🔥', '🎯', '⭐'];

const appElement = document.getElementById('app');

const state = {
  view: 'home',                // home | workout | exercise | sheet | session | exerciseForm | history | historyDetail | more
  sessions: [],
  workouts: [],
  editingSessionId: null,
  editingExerciseId: null,     // null while creating a new exercise
  draftPicture: null,          // picture chosen in the exercise form, not saved yet
  historyWorkoutId: null,
  notifiedRestEndsAt: null     // rest timer end already signalled with vibration
};

let wakeLock = null;

// ---------- Small helpers ----------

function getActiveWorkout() {
  return state.workouts.find((workout) => workout.status === 'in_progress') || null;
}

function getSession(sessionId) {
  return state.sessions.find((session) => session.id === sessionId) || null;
}

// The session of the sheet that contains the exercise, or null if deleted.
function findSessionOfExercise(exerciseId) {
  for (const session of state.sessions) {
    if (session.exercises.some((exercise) => exercise.id === exerciseId)) {
      return session;
    }
  }
  return null;
}

function findSheetExercise(exerciseId) {
  const session = findSessionOfExercise(exerciseId);
  if (session === null) {
    return null;
  }
  return session.exercises.find((exercise) => exercise.id === exerciseId);
}

function pictureHtml(picture, cssClass) {
  if (picture && picture.kind === 'photo') {
    return '<img class="' + cssClass + '" src="' + picture.dataUrl + '" alt="">';
  }
  if (picture && picture.kind === 'symbol') {
    return '<span class="' + cssClass + ' symbol">' + logic.escapeHtml(picture.value) + '</span>';
  }
  return '<span class="' + cssClass + ' symbol empty">·</span>';
}

function exerciseSummaryText(item) {
  const parts = [item.sets + ' × ' + (item.reps === '' ? '–' : item.reps)];
  if (item.rest > 0) {
    parts.push(item.rest + ' s');
  }
  if (item.weight !== null) {
    parts.push(logic.formatWeight(item.weight));
  }
  return parts.join(' · ');
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------- Navigation (also handles the phone's Back button) ----------

function navigationSnapshot() {
  return {
    view: state.view,
    editingSessionId: state.editingSessionId,
    editingExerciseId: state.editingExerciseId,
    historyWorkoutId: state.historyWorkoutId
  };
}

function navigate(view, params) {
  Object.assign(state, params || {});
  state.view = view;
  history.pushState(navigationSnapshot(), '');
  render();
  window.scrollTo(0, 0);
}

window.addEventListener('popstate', (event) => {
  if (event.state && event.state.view) {
    Object.assign(state, event.state);
  } else {
    state.view = 'home';
  }
  render();
});

// ---------- Screen wake lock (REQ-004: timer used with the screen on) ----------

async function requestWakeLock() {
  if (!('wakeLock' in navigator) || wakeLock !== null) {
    return;
  }
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch (error) {
    console.warn('Wake lock non disponibile:', error);
  }
}

function releaseWakeLock() {
  if (wakeLock !== null) {
    wakeLock.release();
    wakeLock = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && getActiveWorkout() !== null) {
    requestWakeLock();
  }
});

// ---------- Rendering ----------

function render() {
  let mainHtml = '';
  if (state.view === 'workout') {
    mainHtml = renderWorkout();
  } else if (state.view === 'exercise') {
    mainHtml = renderExercise();
  } else if (state.view === 'sheet') {
    mainHtml = renderSheet();
  } else if (state.view === 'session') {
    mainHtml = renderSessionEditor();
  } else if (state.view === 'exerciseForm') {
    mainHtml = renderExerciseForm();
  } else if (state.view === 'history') {
    mainHtml = renderHistory();
  } else if (state.view === 'historyDetail') {
    mainHtml = renderHistoryDetail();
  } else if (state.view === 'more') {
    mainHtml = renderMore();
  } else {
    mainHtml = renderHome();
  }
  appElement.innerHTML =
    '<header class="topbar"><h1>Palestra</h1><button class="mini-timer hidden" id="mini-timer" data-action="openCurrentExercise"></button></header>' +
    '<main>' + mainHtml + '</main>' +
    renderNavigationBar();
  updateTimerDisplay();
  if (state.view === 'more') {
    showStorageInfo();
  }
}

function renderNavigationBar() {
  const tabs = [
    { view: 'home', label: 'Allenamento', icon: '🏋️' },
    { view: 'sheet', label: 'Scheda', icon: '📝' },
    { view: 'history', label: 'Storico', icon: '📅' },
    { view: 'more', label: 'Altro', icon: '⚙️' }
  ];
  const tabOfView = {
    home: 'home', workout: 'home', exercise: 'home',
    sheet: 'sheet', session: 'sheet', exerciseForm: 'sheet',
    history: 'history', historyDetail: 'history', more: 'more'
  };
  const activeTab = tabOfView[state.view];
  let html = '<nav class="tabbar">';
  for (const tab of tabs) {
    const activeClass = tab.view === activeTab ? ' active' : '';
    html += '<button class="tab' + activeClass + '" data-action="goTab" data-view="' + tab.view + '">' +
      '<span class="tab-icon">' + tab.icon + '</span>' + tab.label + '</button>';
  }
  return html + '</nav>';
}

function renderHome() {
  const activeWorkout = getActiveWorkout();
  let html = '';
  if (activeWorkout !== null) {
    html += '<section class="card highlight">' +
      '<p class="label">Allenamento in corso</p>' +
      '<h2>' + logic.escapeHtml(activeWorkout.sessionName) + '</h2>' +
      '<p class="meta">Iniziato alle ' + logic.formatTime(activeWorkout.startedAt) + ' · ' +
      logic.countDoneExercises(activeWorkout) + ' di ' + activeWorkout.exercises.length + ' esercizi fatti</p>' +
      '<button class="button primary big" data-action="resumeWorkout">Riprendi</button>' +
      '</section>';
  }
  const sessions = logic.sortSessions(state.sessions);
  if (sessions.length === 0) {
    html += '<section class="card empty-state">' +
      '<h2>La scheda è vuota</h2>' +
      '<p>Crea le sessioni (per esempio "Giorno 1") e i loro esercizi, con serie, ripetizioni, recupero e peso.</p>' +
      '<button class="button primary big" data-action="goTab" data-view="sheet">Crea la scheda</button>' +
      '</section>';
    return html;
  }
  html += '<h2 class="section-title">Scegli la sessione</h2>';
  for (const session of sessions) {
    html += '<button class="list-button" data-action="startWorkout" data-id="' + session.id + '">' +
      '<span class="list-title">' + logic.escapeHtml(session.name) + '</span>' +
      '<span class="meta">' + session.exercises.length + ' esercizi</span></button>';
  }
  return html;
}

function renderWorkout() {
  const workout = getActiveWorkout();
  if (workout === null) {
    return renderHome();
  }
  let html = '<h2 class="section-title">' + logic.escapeHtml(workout.sessionName) + '</h2>' +
    '<p class="meta">' + logic.countDoneExercises(workout) + ' di ' + workout.exercises.length + ' esercizi fatti</p>';
  workout.exercises.forEach((item, index) => {
    const sheetExercise = findSheetExercise(item.exerciseId);
    const picture = sheetExercise ? sheetExercise.picture : null;
    const done = logic.isExerciseDone(item);
    const status = done ? '✓' : item.setsDone + '/' + item.sets;
    html += '<button class="exercise-row' + (done ? ' done' : '') + '" data-action="openExercise" data-index="' + index + '">' +
      pictureHtml(picture, 'thumb') +
      '<span class="exercise-row-text"><span class="list-title">' + logic.escapeHtml(item.name) + '</span>' +
      '<span class="meta">' + logic.escapeHtml(exerciseSummaryText(item)) + '</span></span>' +
      '<span class="status">' + status + '</span></button>';
  });
  html += '<div class="button-column">' +
    '<button class="button primary big" data-action="finishWorkout">Termina e salva</button>' +
    '<button class="button danger" data-action="discardWorkout">Annulla allenamento</button></div>';
  return html;
}

function renderExercise() {
  const workout = getActiveWorkout();
  if (workout === null) {
    return renderHome();
  }
  const index = workout.currentIndex;
  const item = workout.exercises[index];
  const sheetExercise = findSheetExercise(item.exerciseId);
  const picture = sheetExercise ? sheetExercise.picture : null;
  const done = logic.isExerciseDone(item);
  const lastIndex = workout.exercises.length - 1;

  let html = '<div class="row-between">' +
    '<button class="button small" data-action="backToWorkout">‹ Lista</button>' +
    '<span class="meta">Esercizio ' + (index + 1) + ' di ' + workout.exercises.length + '</span></div>';
  html += '<div class="exercise-head">' + pictureHtml(picture, 'picture-medium') +
    '<h2>' + logic.escapeHtml(item.name) + '</h2></div>';

  html += '<label class="weight-box">Peso (kg)' +
    '<input id="weight-input" class="weight-input" type="text" inputmode="decimal" autocomplete="off" placeholder="–" value="' +
    logic.formatWeightNumber(item.weight) + '"></label>' +
    '<p class="hint">Il nuovo peso resta salvato anche nella scheda.</p>';

  html += '<p class="reps-line">Ripetizioni: <strong>' + logic.escapeHtml(item.reps === '' ? '–' : item.reps) + '</strong>' +
    (item.rest > 0 ? ' · Recupero: <strong>' + item.rest + ' s</strong>' : '') + '</p>';

  html += '<div class="set-counter">Serie <strong>' + item.setsDone + '</strong> di ' + item.sets + '</div>';
  if (done) {
    html += '<button class="button done-button huge" disabled>Completato ✓</button>';
  } else {
    html += '<button class="button primary huge" data-action="setDone">Serie fatta</button>';
  }
  html += '<button class="button small" data-action="undoSet"' + (item.setsDone === 0 ? ' disabled' : '') + '>Annulla ultima serie</button>';

  html += '<section class="rest-box" id="rest-box">' +
    '<p class="label">Recupero</p>' +
    '<div class="rest-time" id="rest-time">' + logic.formatSeconds(item.rest) + '</div>' +
    '<div class="button-row">' +
    '<button class="button" data-action="restAdjust" data-seconds="-' + REST_STEP_SECONDS + '">−' + REST_STEP_SECONDS + ' s</button>' +
    '<button class="button" id="rest-start-stop" data-action="restStartStop">Avvia</button>' +
    '<button class="button" data-action="restAdjust" data-seconds="' + REST_STEP_SECONDS + '">+' + REST_STEP_SECONDS + ' s</button>' +
    '</div></section>';

  html += '<label class="notes-box">Note' +
    '<textarea id="notes-input" rows="3" placeholder="Come è andata, regolazioni della macchina…">' +
    logic.escapeHtml(item.notes) + '</textarea></label>';

  html += '<div class="button-row">' +
    '<button class="button" data-action="moveExercise" data-step="-1"' + (index === 0 ? ' disabled' : '') + '>‹ Precedente</button>' +
    '<button class="button" data-action="moveExercise" data-step="1"' + (index === lastIndex ? ' disabled' : '') + '>Successivo ›</button>' +
    '</div>';
  return html;
}

function renderSheet() {
  const sessions = logic.sortSessions(state.sessions);
  let html = '<h2 class="section-title">La tua scheda</h2>';
  if (sessions.length === 0) {
    html += '<p class="meta">Nessuna sessione. Aggiungi la prima, per esempio "Giorno 1".</p>';
  }
  sessions.forEach((session, index) => {
    html += '<div class="edit-row">' +
      '<button class="edit-row-main" data-action="openSession" data-id="' + session.id + '">' +
      '<span class="list-title">' + logic.escapeHtml(session.name) + '</span>' +
      '<span class="meta">' + session.exercises.length + ' esercizi · tocca per modificare</span></button>' +
      '<div class="edit-row-tools">' +
      '<button class="icon-button" data-action="moveSession" data-index="' + index + '" data-step="-1"' + (index === 0 ? ' disabled' : '') + ' aria-label="Su">▲</button>' +
      '<button class="icon-button" data-action="moveSession" data-index="' + index + '" data-step="1"' + (index === sessions.length - 1 ? ' disabled' : '') + ' aria-label="Giù">▼</button>' +
      '<button class="icon-button" data-action="deleteSession" data-id="' + session.id + '" aria-label="Elimina">🗑</button>' +
      '</div></div>';
  });
  html += '<button class="button primary big" data-action="addSession">+ Nuova sessione</button>';
  return html;
}

function renderSessionEditor() {
  const session = getSession(state.editingSessionId);
  if (session === null) {
    return renderSheet();
  }
  let html = '<div class="row-between">' +
    '<button class="button small" data-action="goTab" data-view="sheet">‹ Scheda</button>' +
    '<button class="button small" data-action="renameSession">Rinomina</button></div>' +
    '<h2 class="section-title">' + logic.escapeHtml(session.name) + '</h2>';
  if (session.exercises.length === 0) {
    html += '<p class="meta">Nessun esercizio. Aggiungi il primo.</p>';
  }
  session.exercises.forEach((exercise, index) => {
    html += '<div class="edit-row">' +
      '<button class="edit-row-main with-thumb" data-action="editExercise" data-id="' + exercise.id + '">' +
      pictureHtml(exercise.picture, 'thumb') +
      '<span class="exercise-row-text"><span class="list-title">' + logic.escapeHtml(exercise.name) + '</span>' +
      '<span class="meta">' + logic.escapeHtml(exerciseSummaryText(exercise)) + '</span></span></button>' +
      '<div class="edit-row-tools">' +
      '<button class="icon-button" data-action="moveExerciseInSheet" data-index="' + index + '" data-step="-1"' + (index === 0 ? ' disabled' : '') + ' aria-label="Su">▲</button>' +
      '<button class="icon-button" data-action="moveExerciseInSheet" data-index="' + index + '" data-step="1"' + (index === session.exercises.length - 1 ? ' disabled' : '') + ' aria-label="Giù">▼</button>' +
      '<button class="icon-button" data-action="deleteExercise" data-id="' + exercise.id + '" aria-label="Elimina">🗑</button>' +
      '</div></div>';
  });
  html += '<button class="button primary big" data-action="addExercise">+ Nuovo esercizio</button>';
  return html;
}

function renderExerciseForm() {
  const session = getSession(state.editingSessionId);
  if (session === null) {
    return renderSheet();
  }
  let exercise = null;
  if (state.editingExerciseId !== null) {
    exercise = session.exercises.find((item) => item.id === state.editingExerciseId) || null;
  }
  const values = exercise || { name: '', sets: 3, reps: '', rest: 60, weight: null };
  const title = exercise ? 'Modifica esercizio' : 'Nuovo esercizio';

  let symbolButtons = '';
  for (const symbol of SYMBOLS) {
    symbolButtons += '<button class="symbol-button" data-action="pickSymbol" data-symbol="' + symbol + '">' + symbol + '</button>';
  }

  return '<h2 class="section-title">' + title + '</h2>' +
    '<p class="meta">Sessione: ' + logic.escapeHtml(session.name) + '</p>' +
    '<label class="field">Nome<input id="field-name" type="text" autocomplete="off" value="' + logic.escapeHtml(values.name) + '" placeholder="es. Chest press"></label>' +
    '<div class="field">Immagine (facoltativa)' +
    '<div class="picture-editor"><div id="picture-preview">' + pictureHtml(state.draftPicture, 'picture-large') + '</div>' +
    '<div class="button-column">' +
    '<label class="button">📷 Foto<input id="photo-input" type="file" accept="image/*" hidden></label>' +
    '<button class="button small" data-action="clearPicture">Nessuna immagine</button></div></div>' +
    '<div class="symbol-grid">' + symbolButtons + '</div></div>' +
    '<div class="field-row">' +
    '<label class="field">Serie<input id="field-sets" type="text" inputmode="numeric" value="' + values.sets + '"></label>' +
    '<label class="field">Recupero (s)<input id="field-rest" type="text" inputmode="numeric" value="' + values.rest + '"></label></div>' +
    '<label class="field">Ripetizioni<input id="field-reps" type="text" autocomplete="off" value="' + logic.escapeHtml(values.reps) + '" placeholder="es. 10 · 8-10 · 30 s · 15 min 8%"></label>' +
    '<label class="field">Peso (kg, facoltativo)<input id="field-weight" type="text" inputmode="decimal" value="' + logic.formatWeightNumber(values.weight) + '" placeholder="vuoto se non serve"></label>' +
    '<div class="button-row">' +
    '<button class="button" data-action="cancelExerciseForm">Annulla</button>' +
    '<button class="button primary" data-action="saveExercise">Salva</button></div>';
}

function renderHistory() {
  const workouts = logic.finishedWorkoutsNewestFirst(state.workouts);
  let html = '<h2 class="section-title">Storico</h2>';
  if (workouts.length === 0) {
    return html + '<p class="meta">Nessun allenamento salvato. Quando premi "Termina e salva" lo trovi qui.</p>';
  }
  html += '<button class="button primary big" data-action="exportAll">Esporta tutto in Excel</button>';
  for (const workout of workouts) {
    html += '<button class="list-button" data-action="openHistory" data-id="' + workout.id + '">' +
      '<span class="list-title">' + logic.formatDate(workout.startedAt) + ' · ' + logic.escapeHtml(workout.sessionName) + '</span>' +
      '<span class="meta">' + logic.countDoneExercises(workout) + ' di ' + workout.exercises.length + ' esercizi completati</span></button>';
  }
  return html;
}

function renderHistoryDetail() {
  const workout = state.workouts.find((item) => item.id === state.historyWorkoutId);
  if (!workout) {
    return renderHistory();
  }
  let html = '<button class="button small" data-action="goTab" data-view="history">‹ Storico</button>' +
    '<h2 class="section-title">' + logic.escapeHtml(workout.sessionName) + '</h2>' +
    '<p class="meta">' + logic.formatDate(workout.startedAt) + ', ' + logic.formatTime(workout.startedAt) +
    (workout.endedAt ? '–' + logic.formatTime(workout.endedAt) : '') + '</p>';
  for (const item of workout.exercises) {
    html += '<div class="card compact"><div class="row-between"><span class="list-title">' + logic.escapeHtml(item.name) + '</span>' +
      '<span class="status">' + item.setsDone + '/' + item.sets + '</span></div>' +
      '<p class="meta">' + logic.escapeHtml(exerciseSummaryText(item)) + '</p>' +
      (item.notes ? '<p class="notes">' + logic.escapeHtml(item.notes) + '</p>' : '') + '</div>';
  }
  html += '<div class="button-column">' +
    '<button class="button primary" data-action="exportOne">Esporta in Excel</button>' +
    '<button class="button danger" data-action="deleteWorkout">Elimina dallo storico</button></div>';
  return html;
}

function renderMore() {
  return '<h2 class="section-title">Backup</h2>' +
    '<p>Il backup completo salva in un file scheda, foto e storico. Tienilo su Drive o sul PC: serve se cambi telefono o se i dati del browser vengono cancellati.</p>' +
    '<div class="button-column">' +
    '<button class="button primary big" data-action="backupDownload">Salva backup completo</button>' +
    '<label class="button">Ripristina da backup<input id="restore-input" type="file" accept=".json,application/json" hidden></label></div>' +
    '<h2 class="section-title">Spazio sul telefono</h2><p class="meta" id="storage-info">…</p>' +
    '<h2 class="section-title">Informazioni</h2>' +
    '<p class="meta">Palestra versione ' + APP_VERSION + '. I dati restano solo su questo telefono.<br>' +
    'Export Excel con SheetJS Community Edition (<a href="vendor/SHEETJS_LICENSE.txt">licenza Apache-2.0</a>).</p>';
}

async function showStorageInfo() {
  const infoElement = document.getElementById('storage-info');
  if (!infoElement || !navigator.storage || !navigator.storage.estimate) {
    return;
  }
  const estimate = await navigator.storage.estimate();
  const usedMb = (estimate.usage / (1024 * 1024)).toFixed(1);
  let text = 'Dati usati: circa ' + usedMb.replace('.', ',') + ' MB.';
  if (navigator.storage.persisted) {
    const persisted = await navigator.storage.persisted();
    text += persisted ? ' Archivio protetto dalla pulizia automatica.' : ' Archivio non protetto: fai backup regolari.';
  }
  infoElement.textContent = text;
}

// ---------- Rest timer (REQ-004) ----------

// Updates only the timer elements, so typing in the fields is not interrupted.
function updateTimerDisplay() {
  const workout = getActiveWorkout();
  const miniTimer = document.getElementById('mini-timer');
  const restBox = document.getElementById('rest-box');
  const restTime = document.getElementById('rest-time');
  const startStop = document.getElementById('rest-start-stop');
  const running = workout !== null && workout.restEndsAt !== null;

  if (!running) {
    if (miniTimer) {
      miniTimer.classList.add('hidden');
    }
    if (restBox && workout) {
      restBox.classList.remove('running', 'finished');
      restTime.textContent = logic.formatSeconds(workout.exercises[workout.currentIndex].rest);
      startStop.textContent = 'Avvia';
    }
    return;
  }

  const remaining = logic.remainingRestSeconds(workout.restEndsAt, Date.now());
  const finished = remaining === 0;
  if (finished && state.notifiedRestEndsAt !== workout.restEndsAt) {
    state.notifiedRestEndsAt = workout.restEndsAt;
    // Vibrate only if the end was just reached, not when reopening the app later.
    if (Date.now() - workout.restEndsAt < 5000 && navigator.vibrate) {
      navigator.vibrate(VIBRATION_PATTERN_MS);
    }
  }
  const text = finished ? 'Via!' : logic.formatSeconds(remaining);
  if (miniTimer) {
    miniTimer.classList.toggle('hidden', state.view === 'exercise');
    miniTimer.classList.toggle('finished', finished);
    miniTimer.textContent = '⏱ ' + text;
  }
  if (restBox) {
    restBox.classList.toggle('running', !finished);
    restBox.classList.toggle('finished', finished);
    restTime.textContent = finished ? 'Recupero finito' : text;
    startStop.textContent = finished ? 'Chiudi' : 'Stop';
  }
}

setInterval(updateTimerDisplay, TIMER_TICK_MS);

async function startRest(workout, seconds) {
  workout.restEndsAt = Date.now() + seconds * 1000;
  workout.restTotal = seconds;
  await db.putRecord(db.STORE_WORKOUTS, workout);
}

async function stopRest(workout) {
  workout.restEndsAt = null;
  workout.restTotal = null;
  await db.putRecord(db.STORE_WORKOUTS, workout);
}

// ---------- Actions (button handlers) ----------

const actions = {
  goTab(data) {
    navigate(data.view);
  },

  // ----- Workout -----
  async startWorkout(data) {
    const activeWorkout = getActiveWorkout();
    if (activeWorkout !== null) {
      if (confirm('C\'è già un allenamento in corso (' + activeWorkout.sessionName + '). Vuoi riprenderlo?')) {
        actions.resumeWorkout();
      }
      return;
    }
    const session = getSession(data.id);
    if (session.exercises.length === 0) {
      alert('Questa sessione non ha esercizi. Aggiungili nella scheda.');
      return;
    }
    const workout = logic.createWorkoutFromSession(session, new Date().toISOString());
    await db.putRecord(db.STORE_WORKOUTS, workout);
    state.workouts.push(workout);
    requestWakeLock();
    navigate('workout');
  },

  resumeWorkout() {
    requestWakeLock();
    navigate('workout');
  },

  async openExercise(data) {
    const workout = getActiveWorkout();
    workout.currentIndex = Number(data.index);
    await db.putRecord(db.STORE_WORKOUTS, workout);
    navigate('exercise');
  },

  openCurrentExercise() {
    if (getActiveWorkout() !== null) {
      navigate('exercise');
    }
  },

  backToWorkout() {
    navigate('workout');
  },

  async moveExercise(data) {
    const workout = getActiveWorkout();
    const newIndex = workout.currentIndex + Number(data.step);
    if (newIndex < 0 || newIndex >= workout.exercises.length) {
      return;
    }
    workout.currentIndex = newIndex;
    await db.putRecord(db.STORE_WORKOUTS, workout);
    render();
    window.scrollTo(0, 0);
  },

  async setDone() {
    const workout = getActiveWorkout();
    const item = workout.exercises[workout.currentIndex];
    if (logic.isExerciseDone(item)) {
      return;
    }
    item.setsDone = item.setsDone + 1;
    if (item.rest > 0) {
      await startRest(workout, item.rest);
    } else {
      await db.putRecord(db.STORE_WORKOUTS, workout);
    }
    render();
  },

  async undoSet() {
    const workout = getActiveWorkout();
    const item = workout.exercises[workout.currentIndex];
    if (item.setsDone === 0) {
      return;
    }
    item.setsDone = item.setsDone - 1;
    await stopRest(workout);
    render();
  },

  async restStartStop() {
    const workout = getActiveWorkout();
    if (workout.restEndsAt !== null) {
      await stopRest(workout);
    } else {
      const item = workout.exercises[workout.currentIndex];
      await startRest(workout, item.rest > 0 ? item.rest : 60);
    }
    updateTimerDisplay();
  },

  async restAdjust(data) {
    const workout = getActiveWorkout();
    if (workout.restEndsAt === null) {
      return;
    }
    const base = Math.max(workout.restEndsAt, Date.now());
    workout.restEndsAt = Math.max(Date.now(), base + Number(data.seconds) * 1000);
    await db.putRecord(db.STORE_WORKOUTS, workout);
    updateTimerDisplay();
  },

  async finishWorkout() {
    const workout = getActiveWorkout();
    if (!confirm('Terminare l\'allenamento e salvarlo nello storico?')) {
      return;
    }
    workout.status = 'done';
    workout.endedAt = new Date().toISOString();
    workout.restEndsAt = null;
    workout.restTotal = null;
    await db.putRecord(db.STORE_WORKOUTS, workout);
    releaseWakeLock();
    navigate('historyDetail', { historyWorkoutId: workout.id });
  },

  async discardWorkout() {
    const workout = getActiveWorkout();
    if (!confirm('Annullare l\'allenamento? Quello che hai segnato oggi verrà perso.')) {
      return;
    }
    await db.deleteRecord(db.STORE_WORKOUTS, workout.id);
    state.workouts = state.workouts.filter((item) => item.id !== workout.id);
    releaseWakeLock();
    navigate('home');
  },

  // ----- Sheet editor (REQ-010) -----
  async addSession() {
    const name = prompt('Nome della nuova sessione (es. Giorno 1):');
    if (name === null || name.trim() === '') {
      return;
    }
    let maxPosition = -1;
    for (const session of state.sessions) {
      maxPosition = Math.max(maxPosition, session.position);
    }
    const session = { id: logic.newId(), name: name.trim(), position: maxPosition + 1, exercises: [] };
    await db.putRecord(db.STORE_SESSIONS, session);
    state.sessions.push(session);
    navigate('session', { editingSessionId: session.id });
  },

  openSession(data) {
    navigate('session', { editingSessionId: data.id });
  },

  async renameSession() {
    const session = getSession(state.editingSessionId);
    const name = prompt('Nuovo nome della sessione:', session.name);
    if (name === null || name.trim() === '') {
      return;
    }
    session.name = name.trim();
    await db.putRecord(db.STORE_SESSIONS, session);
    render();
  },

  async moveSession(data) {
    const reordered = logic.moveItem(logic.sortSessions(state.sessions), Number(data.index), Number(data.step));
    reordered.forEach((session, index) => {
      session.position = index;
    });
    await db.putRecords(db.STORE_SESSIONS, reordered);
    render();
  },

  async deleteSession(data) {
    const session = getSession(data.id);
    if (!confirm('Eliminare la sessione "' + session.name + '" e i suoi ' + session.exercises.length + ' esercizi?\nLo storico non viene toccato.')) {
      return;
    }
    await db.deleteRecord(db.STORE_SESSIONS, session.id);
    state.sessions = state.sessions.filter((item) => item.id !== session.id);
    render();
  },

  addExercise() {
    state.draftPicture = null;
    navigate('exerciseForm', { editingExerciseId: null });
  },

  editExercise(data) {
    const exercise = getSession(state.editingSessionId).exercises.find((item) => item.id === data.id);
    state.draftPicture = exercise.picture;
    navigate('exerciseForm', { editingExerciseId: data.id });
  },

  async moveExerciseInSheet(data) {
    const session = getSession(state.editingSessionId);
    session.exercises = logic.moveItem(session.exercises, Number(data.index), Number(data.step));
    await db.putRecord(db.STORE_SESSIONS, session);
    render();
  },

  async deleteExercise(data) {
    const session = getSession(state.editingSessionId);
    const exercise = session.exercises.find((item) => item.id === data.id);
    if (!confirm('Eliminare l\'esercizio "' + exercise.name + '"?\nLo storico non viene toccato.')) {
      return;
    }
    session.exercises = session.exercises.filter((item) => item.id !== data.id);
    await db.putRecord(db.STORE_SESSIONS, session);
    render();
  },

  pickSymbol(data) {
    state.draftPicture = { kind: 'symbol', value: data.symbol };
    updatePicturePreview();
  },

  clearPicture() {
    state.draftPicture = null;
    updatePicturePreview();
  },

  cancelExerciseForm() {
    history.back();
  },

  async saveExercise() {
    const name = document.getElementById('field-name').value.trim();
    const sets = logic.parseWholeNumber(document.getElementById('field-sets').value, 1);
    const restText = document.getElementById('field-rest').value.trim();
    const rest = logic.parseWholeNumber(restText === '' ? '0' : restText, 0);
    const reps = document.getElementById('field-reps').value.trim();
    const weight = logic.parseWeight(document.getElementById('field-weight').value);
    if (name === '') {
      alert('Scrivi il nome dell\'esercizio.');
      return;
    }
    if (!sets.valid) {
      alert('Serie: scrivi un numero intero, almeno 1.');
      return;
    }
    if (!rest.valid) {
      alert('Recupero: scrivi i secondi come numero intero (0 = nessun recupero).');
      return;
    }
    if (!weight.valid) {
      alert('Peso: scrivi un numero, per esempio 22,5, oppure lascia vuoto.');
      return;
    }
    const session = getSession(state.editingSessionId);
    const values = {
      name: name,
      sets: sets.value,
      reps: reps,
      rest: rest.value,
      weight: weight.value,
      picture: state.draftPicture
    };
    if (state.editingExerciseId === null) {
      session.exercises.push({ id: logic.newId(), ...values });
    } else {
      const exercise = session.exercises.find((item) => item.id === state.editingExerciseId);
      Object.assign(exercise, values);
    }
    await db.putRecord(db.STORE_SESSIONS, session);
    // Back to the session screen the form was opened from.
    history.back();
  },

  // ----- History and Excel export (REQ-008) -----
  openHistory(data) {
    navigate('historyDetail', { historyWorkoutId: data.id });
  },

  exportAll() {
    const oldestFirst = logic.finishedWorkoutsNewestFirst(state.workouts).reverse();
    const fileName = 'palestra_storico_' + logic.formatDateForFile(new Date().toISOString()) + '.xlsx';
    exportWorkbook(oldestFirst, fileName, true);
  },

  exportOne() {
    const workout = state.workouts.find((item) => item.id === state.historyWorkoutId);
    const fileName = 'log_palestra_' + logic.formatDateForFile(workout.startedAt) + '.xlsx';
    exportWorkbook([workout], fileName, false);
  },

  async deleteWorkout() {
    const workout = state.workouts.find((item) => item.id === state.historyWorkoutId);
    if (!confirm('Eliminare dallo storico l\'allenamento del ' + logic.formatDate(workout.startedAt) + '?')) {
      return;
    }
    await db.deleteRecord(db.STORE_WORKOUTS, workout.id);
    state.workouts = state.workouts.filter((item) => item.id !== workout.id);
    navigate('history');
  },

  // ----- Backup (REQ-013) -----
  backupDownload() {
    const nowIso = new Date().toISOString();
    const backup = logic.buildBackup(state.sessions, state.workouts, nowIso);
    const blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
    downloadBlob(blob, 'palestra_backup_' + logic.formatDateForFile(nowIso) + '.json');
  }
};

function updatePicturePreview() {
  const preview = document.getElementById('picture-preview');
  if (preview) {
    preview.innerHTML = pictureHtml(state.draftPicture, 'picture-large');
  }
}

function setColumnWidths(sheet, widths) {
  sheet['!cols'] = widths.map((width) => ({ wch: width }));
}

// Uses the SheetJS global XLSX loaded by index.html (vendor/xlsx.full.min.js).
function exportWorkbook(workouts, fileName, includeHistorySheet) {
  const workbook = XLSX.utils.book_new();
  const usedNames = new Set();
  if (includeHistorySheet) {
    const historySheet = XLSX.utils.aoa_to_sheet(logic.historySheetRows(workouts));
    setColumnWidths(historySheet, [11, 16, 28, 7, 14, 12, 7, 11, 40]);
    XLSX.utils.book_append_sheet(workbook, historySheet, logic.uniqueSheetName('Storico', usedNames));
  }
  for (const workout of workouts) {
    const sheet = XLSX.utils.aoa_to_sheet(logic.workoutSheetRows(workout));
    setColumnWidths(sheet, [28, 7, 14, 12, 7, 11, 40]);
    const sheetName = logic.uniqueSheetName(logic.formatDateForFile(workout.startedAt) + ' ' + workout.sessionName, usedNames);
    XLSX.utils.book_append_sheet(workbook, sheet, sheetName);
  }
  XLSX.writeFile(workbook, fileName);
}

// ---------- Inputs that are not buttons ----------

// Photo from camera or gallery, shrunk before saving (REQ-012).
async function readPhoto(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, PHOTO_MAX_SIDE_PX / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', PHOTO_JPEG_QUALITY);
}

async function restoreFromFile(file) {
  let data = null;
  try {
    data = JSON.parse(await file.text());
  } catch (error) {
    alert('Il file non è un backup di Palestra.');
    return;
  }
  logic.validateBackup(data);
  const message = 'Ripristinare il backup del ' + logic.formatDate(data.createdAt) + '?\n' +
    data.sessions.length + ' sessioni, ' + data.workouts.length + ' allenamenti.\n' +
    'La scheda e lo storico attuali verranno sostituiti.';
  if (!confirm(message)) {
    return;
  }
  await db.replaceAllData(data.sessions, data.workouts);
  await loadData();
  alert('Backup ripristinato.');
  navigate('home');
}

async function onChange(event) {
  const target = event.target;
  if (target.id === 'photo-input' && target.files.length > 0) {
    state.draftPicture = { kind: 'photo', dataUrl: await readPhoto(target.files[0]) };
    updatePicturePreview();
  } else if (target.id === 'restore-input' && target.files.length > 0) {
    await restoreFromFile(target.files[0]);
    target.value = '';
  } else if (target.id === 'weight-input') {
    await saveWorkoutWeight(target);
  }
}

// Weight typed during the workout (REQ-005): saved in the log and in the sheet.
async function saveWorkoutWeight(inputElement) {
  const workout = getActiveWorkout();
  const item = workout.exercises[workout.currentIndex];
  const weight = logic.parseWeight(inputElement.value);
  if (!weight.valid) {
    alert('Peso: scrivi un numero, per esempio 22,5, oppure lascia vuoto.');
    inputElement.value = logic.formatWeightNumber(item.weight);
    return;
  }
  item.weight = weight.value;
  inputElement.value = logic.formatWeightNumber(item.weight);
  await db.putRecord(db.STORE_WORKOUTS, workout);
  const session = findSessionOfExercise(item.exerciseId);
  if (session !== null) {
    findSheetExercise(item.exerciseId).weight = weight.value;
    await db.putRecord(db.STORE_SESSIONS, session);
  }
}

function onInput(event) {
  if (event.target.id === 'notes-input') {
    const workout = getActiveWorkout();
    workout.exercises[workout.currentIndex].notes = event.target.value;
    db.putRecord(db.STORE_WORKOUTS, workout).catch(reportError);
  }
}

async function onClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) {
    return;
  }
  const handler = actions[button.dataset.action];
  if (handler) {
    await handler(button.dataset);
  }
}

function reportError(error) {
  console.error(error);
  alert('Errore: ' + (error && error.message ? error.message : error));
}

appElement.addEventListener('click', (event) => onClick(event).catch(reportError));
appElement.addEventListener('change', (event) => onChange(event).catch(reportError));
appElement.addEventListener('input', onInput);

// ---------- Start ----------

async function loadData() {
  state.sessions = await db.getAllRecords(db.STORE_SESSIONS);
  state.workouts = await db.getAllRecords(db.STORE_WORKOUTS);
}

async function start() {
  await loadData();
  history.replaceState(navigationSnapshot(), '');
  render();
  if (getActiveWorkout() !== null) {
    requestWakeLock();
  }
  // Ask Chrome not to clear the data automatically when space is low.
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist();
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js');
  }
}

start().catch((error) => {
  console.error(error);
  appElement.innerHTML = '<p class="card">Impossibile avviare l\'app: ' + logic.escapeHtml(String(error)) + '</p>';
});
