// Pure logic of the app: no DOM, no storage. Used by app.js and by the
// Node tests in ../../tests/. Every function only reads its arguments.
//
// Data model (all stored on the phone, IndexedDB):
//   session  = { id, name, position, exercises: [exercise] }      (the "scheda")
//   exercise = { id, name, sets, reps, rest, weight, picture }
//       sets    integer >= 1
//       reps    free text, e.g. "10", "8-10", "30 s", "15 min, 8%"
//       rest    integer seconds >= 0 (0 = no rest timer)
//       weight  kg as a number, or null when not applicable (e.g. treadmill)
//       picture null | { kind: 'symbol', value: '💪' } | { kind: 'photo', dataUrl: 'data:image/jpeg;...' }
//   workout  = { id, sessionId, sessionName, startedAt, endedAt, status,
//                currentIndex, restEndsAt, restTotal, exercises: [loggedExercise] }
//       status  'in_progress' | 'done'; dates are ISO strings
//   loggedExercise = { exerciseId, name, sets, reps, rest, weight, setsDone, notes }
//       a copy of the sheet values taken when the workout starts (REQ-011):
//       editing the sheet later never changes the history. Photos are not
//       copied, to keep the history small.

export const BACKUP_APP_ID = 'palestra';
export const BACKUP_FORMAT_VERSION = 1;

export function newId() {
  const timePart = Date.now().toString(36);
  const randomPart = Math.random().toString(36).slice(2, 8);
  return timePart + randomPart;
}

export function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// Weight typed by the user. Accepts "22,5" and "22.5". Empty text means
// "no weight" (null). Returns { valid, value }.
export function parseWeight(text) {
  const cleaned = String(text).trim().replace(',', '.');
  if (cleaned === '') {
    return { valid: true, value: null };
  }
  if (!/^\d+(\.\d+)?$/.test(cleaned)) {
    return { valid: false, value: null };
  }
  return { valid: true, value: Number(cleaned) };
}

// Whole number typed by the user (sets, rest seconds). Returns { valid, value }.
export function parseWholeNumber(text, minValue) {
  const cleaned = String(text).trim();
  if (!/^\d+$/.test(cleaned)) {
    return { valid: false, value: null };
  }
  const value = Number(cleaned);
  if (value < minValue) {
    return { valid: false, value: null };
  }
  return { valid: true, value: value };
}

// "22,5" for display (Italian decimal comma), "" when there is no weight.
export function formatWeightNumber(weight) {
  if (weight === null || weight === undefined) {
    return '';
  }
  return String(weight).replace('.', ',');
}

export function formatWeight(weight) {
  if (weight === null || weight === undefined) {
    return '–';
  }
  return formatWeightNumber(weight) + ' kg';
}

// "dd/mm/yyyy" from an ISO date string, in the phone's local time.
export function formatDate(isoText) {
  const date = new Date(isoText);
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return day + '/' + month + '/' + date.getFullYear();
}

// "yyyy-mm-dd" from an ISO date string, in local time (used in file names).
export function formatDateForFile(isoText) {
  const date = new Date(isoText);
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return date.getFullYear() + '-' + month + '-' + day;
}

export function formatTime(isoText) {
  const date = new Date(isoText);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return hours + ':' + minutes;
}

// "m:ss" from a number of seconds (negative values shown as 0:00).
export function formatSeconds(totalSeconds) {
  const safeSeconds = Math.max(0, Math.round(totalSeconds));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return minutes + ':' + String(seconds).padStart(2, '0');
}

// Seconds left of the rest timer; endsAtMs and nowMs are milliseconds.
export function remainingRestSeconds(endsAtMs, nowMs) {
  return Math.max(0, Math.ceil((endsAtMs - nowMs) / 1000));
}

export function createWorkoutFromSession(session, nowIso) {
  const loggedExercises = [];
  for (const exercise of session.exercises) {
    loggedExercises.push({
      exerciseId: exercise.id,
      name: exercise.name,
      sets: exercise.sets,
      reps: exercise.reps,
      rest: exercise.rest,
      weight: exercise.weight,
      setsDone: 0,
      notes: ''
    });
  }
  return {
    id: newId(),
    sessionId: session.id,
    sessionName: session.name,
    startedAt: nowIso,
    endedAt: null,
    status: 'in_progress',
    currentIndex: 0,
    restEndsAt: null,
    restTotal: null,
    exercises: loggedExercises
  };
}

export function isExerciseDone(loggedExercise) {
  return loggedExercise.setsDone >= loggedExercise.sets;
}

export function countDoneExercises(workout) {
  let doneCount = 0;
  for (const loggedExercise of workout.exercises) {
    if (isExerciseDone(loggedExercise)) {
      doneCount = doneCount + 1;
    }
  }
  return doneCount;
}

// Sessions sorted by position, without changing the input array.
export function sortSessions(sessions) {
  return [...sessions].sort((first, second) => first.position - second.position);
}

// Finished workouts, newest first.
export function finishedWorkoutsNewestFirst(workouts) {
  const finished = workouts.filter((workout) => workout.status === 'done');
  return finished.sort((first, second) => second.startedAt.localeCompare(first.startedAt));
}

// Moves item at index by +1/-1 inside a copy of the array.
export function moveItem(items, index, direction) {
  const target = index + direction;
  const copy = [...items];
  if (target < 0 || target >= copy.length) {
    return copy;
  }
  const moved = copy[index];
  copy[index] = copy[target];
  copy[target] = moved;
  return copy;
}

// ---------- Excel export (REQ-008) ----------

export const EXPORT_HEADER = ['Esercizio', 'Serie', 'Ripetizioni', 'Recupero [s]', 'Kg', 'Serie fatte', 'Note'];

// Rows (array of arrays) for one workout sheet, similar to the hand-made logs.
export function workoutSheetRows(workout) {
  const title = 'Log allenamento – ' + formatDate(workout.startedAt) + ' – ' + workout.sessionName;
  const rows = [[title], [], EXPORT_HEADER];
  for (const loggedExercise of workout.exercises) {
    rows.push([
      loggedExercise.name,
      loggedExercise.sets,
      loggedExercise.reps,
      loggedExercise.rest,
      loggedExercise.weight === null ? '' : loggedExercise.weight,
      loggedExercise.setsDone,
      loggedExercise.notes
    ]);
  }
  return rows;
}

// One row per exercise of every workout, for the summary sheet.
export function historySheetRows(workouts) {
  const rows = [['Data', 'Sessione', ...EXPORT_HEADER]];
  for (const workout of workouts) {
    for (const loggedExercise of workout.exercises) {
      rows.push([
        formatDate(workout.startedAt),
        workout.sessionName,
        loggedExercise.name,
        loggedExercise.sets,
        loggedExercise.reps,
        loggedExercise.rest,
        loggedExercise.weight === null ? '' : loggedExercise.weight,
        loggedExercise.setsDone,
        loggedExercise.notes
      ]);
    }
  }
  return rows;
}

// Excel sheet names: max 31 characters, unique, without : \ / ? * [ ]
// (forbidden by Excel). usedNames is a Set, updated here.
export function uniqueSheetName(rawName, usedNames) {
  const baseName = rawName.replace(/[:\\/?*[\]]/g, '-');
  let candidate = baseName.slice(0, 31);
  let counter = 2;
  while (usedNames.has(candidate)) {
    const suffix = ' (' + counter + ')';
    candidate = baseName.slice(0, 31 - suffix.length) + suffix;
    counter = counter + 1;
  }
  usedNames.add(candidate);
  return candidate;
}

// ---------- Full backup / restore (REQ-013) ----------

export function buildBackup(sessions, workouts, nowIso) {
  return {
    app: BACKUP_APP_ID,
    formatVersion: BACKUP_FORMAT_VERSION,
    createdAt: nowIso,
    sessions: sessions,
    workouts: workouts
  };
}

// Throws an Error with an Italian message if the file is not a valid backup.
export function validateBackup(data) {
  if (data === null || typeof data !== 'object') {
    throw new Error('Il file non è un backup di Palestra.');
  }
  if (data.app !== BACKUP_APP_ID) {
    throw new Error('Il file non è un backup di Palestra.');
  }
  if (data.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new Error('Versione del backup non supportata: ' + data.formatVersion + '.');
  }
  if (!Array.isArray(data.sessions) || !Array.isArray(data.workouts)) {
    throw new Error('Backup incompleto: mancano scheda o storico.');
  }
  for (const session of data.sessions) {
    if (typeof session.id !== 'string' || typeof session.name !== 'string' || !Array.isArray(session.exercises)) {
      throw new Error('Backup danneggiato: sessione non valida.');
    }
  }
  for (const workout of data.workouts) {
    if (typeof workout.id !== 'string' || !Array.isArray(workout.exercises)) {
      throw new Error('Backup danneggiato: allenamento non valido.');
    }
  }
}
