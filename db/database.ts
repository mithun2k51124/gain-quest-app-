import * as SQLite from 'expo-sqlite';
import { BODYWEIGHT_EXERCISES } from '../constants/theme';
import { isBodyweightExercise } from '../constants/equipment';
import { LEGACY_EXERCISE_NAMES } from '../constants/legacyExerciseNames';
import { computeStepUpdate, StepReading, StepState, StepUpdate } from '../utils/stepMath';

type DbRunResult = {
  changes: number;
  lastInsertRowId: number;
};

type DbLike = {
  execSync: (source: string) => void;
  runSync: (source: string, params?: any[]) => DbRunResult;
  getFirstSync: <T>(source: string, params?: any[]) => T | null;
  getAllSync: <T>(source: string, params?: any[]) => T[];
  withTransactionSync: (task: () => void) => void;
};

let _db: DbLike | null = null;

function getDb(): DbLike {
  if (!_db) {
    const db = SQLite.openDatabaseSync('gainquest_v2.db') as unknown as DbLike;
    // SQLite can't nest transactions: a transaction started inside another one joins it instead,
    // so helpers like addFood() can be atomic and still be called from a bigger transaction.
    const begin = db.withTransactionSync.bind(db);
    let depth = 0;
    db.withTransactionSync = (task: () => void) => {
      if (depth > 0) { task(); return; }
      depth++;
      try { begin(task); } finally { depth--; }
    };
    _db = db;
  }
  return _db;
}

/** Weekday names indexed by Date.getDay(), matching the stored plan keys ('Monday'…). */
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The weekday name for a date, without relying on the JS engine's Intl support. */
export function weekdayName(d: Date = new Date()): string {
  return DAY_NAMES[d.getDay()];
}

/** Weeks start on Monday on every screen. Returns the Monday of the week containing d. */
export function startOfWeek(d: Date = new Date()): Date {
  const s = new Date(d);
  s.setHours(0, 0, 0, 0);
  s.setDate(s.getDate() - ((s.getDay() + 6) % 7));
  return s;
}

export function initializeDatabase(): void {
  const db = getDb();
  db.execSync(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
  `);
  createBaseSchema(db);

  runMigrations(db);
  seedDefaults(db);
}

/** The v1 tables. Every later change is a migration (see MIGRATIONS). */
function createBaseSchema(db: DbLike): void {
  db.execSync(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS goals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      water_goal REAL DEFAULT 3.0,
      protein_goal REAL DEFAULT 120.0,
      calorie_goal INTEGER DEFAULT 2800,
      weight_goal REAL DEFAULT 75.0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS daily_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      log_date TEXT UNIQUE NOT NULL,
      water_intake REAL DEFAULT 0.0,
      protein_intake REAL DEFAULT 0.0,
      calorie_intake INTEGER DEFAULT 0,
      workout_completed INTEGER DEFAULT 0,
      water_goal_reached INTEGER DEFAULT 0,
      protein_goal_reached INTEGER DEFAULT 0,
      slept_well INTEGER DEFAULT 0,
      notes TEXT
    );

    CREATE TABLE IF NOT EXISTS food_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      log_date TEXT NOT NULL,
      food_name TEXT NOT NULL,
      protein REAL DEFAULT 0.0,
      calories INTEGER DEFAULT 0,
      logged_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS water_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      log_date TEXT NOT NULL,
      amount_ml INTEGER NOT NULL,
      logged_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS workout_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day_of_week TEXT NOT NULL UNIQUE,
      plan_name TEXT NOT NULL,
      muscle_groups TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workout_plan_exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day_of_week TEXT NOT NULL,
      exercise_name TEXT NOT NULL,
      muscle_group TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS workout_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_date TEXT NOT NULL,
      muscle_groups TEXT NOT NULL,
      duration_minutes INTEGER DEFAULT 0,
      notes TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS exercise_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      session_date TEXT NOT NULL,
      exercise_name TEXT NOT NULL,
      muscle_group TEXT,
      sets INTEGER DEFAULT 0,
      reps INTEGER DEFAULT 0,
      weight REAL DEFAULT 0.0,
      unit TEXT DEFAULT 'kg',
      notes TEXT
    );

    CREATE TABLE IF NOT EXISTS personal_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      exercise_name TEXT UNIQUE NOT NULL,
      record_date TEXT NOT NULL,
      sets INTEGER,
      reps INTEGER,
      weight REAL NOT NULL,
      unit TEXT DEFAULT 'kg',
      one_rep_max REAL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS pr_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      exercise_name TEXT NOT NULL,
      record_date TEXT NOT NULL,
      sets INTEGER,
      reps INTEGER,
      weight REAL NOT NULL,
      unit TEXT DEFAULT 'kg',
      one_rep_max REAL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS weight_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      record_date TEXT UNIQUE NOT NULL,
      weight REAL NOT NULL,
      unit TEXT DEFAULT 'kg',
      notes TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS muscle_tracker (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      muscle_group TEXT UNIQUE NOT NULL,
      last_trained TEXT,
      total_sessions INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS streaks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      streak_type TEXT NOT NULL,
      current_streak INTEGER DEFAULT 0,
      longest_streak INTEGER DEFAULT 0,
      last_updated TEXT
    );

    CREATE TABLE IF NOT EXISTS progress_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      photo_date TEXT NOT NULL,
      uri TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS starred_pr_exercises (
      exercise_name TEXT PRIMARY KEY
    );
  `);
}

/** Rows every install needs (only added when missing). */
function seedDefaults(db: DbLike): void {
  const goalCount = db.getFirstSync<{ c: number }>('SELECT COUNT(*) as c FROM goals');
  if (!goalCount || goalCount.c === 0) {
    db.execSync(`
      INSERT INTO goals (water_goal, protein_goal, calorie_goal, weight_goal)
      VALUES (0.0, 0.0, 0, 0.0);
    `);
  }

  // No starter plan: the week stays empty until the user builds a split or plans days themselves

  const mgCount = db.getFirstSync<{ c: number }>('SELECT COUNT(*) as c FROM muscle_tracker');
  if (!mgCount || mgCount.c === 0) {
    db.execSync(`
      INSERT INTO muscle_tracker (muscle_group) VALUES
      ('Chest'), ('Back'), ('Legs'), ('Shoulders'), ('Biceps'), ('Triceps'), ('Core'), ('Forearms');
    `);
  }

  const stCount = db.getFirstSync<{ c: number }>('SELECT COUNT(*) as c FROM streaks');
  if (!stCount || stCount.c === 0) {
    db.execSync(`INSERT INTO streaks (streak_type) VALUES ('workout');`);
  }

  db.execSync(`
    INSERT OR IGNORE INTO settings (key, value) VALUES
    ('dark_mode', 'false'),
    ('name', ''),
    ('age', ''),
    ('body_weight', ''),
    ('onboarding_complete', 'false');
  `);
}

// ── Schema migrations ───────────────────────────────────────────────────────
// CREATE TABLE IF NOT EXISTS never changes an existing table, so every schema
// change after v1 must be appended here (never edit or reorder old entries).
// Each entry runs once, in order, and bumps PRAGMA user_version.
// Example: (db) => db.execSync('ALTER TABLE food_log ADD COLUMN carbs REAL DEFAULT 0'),
const MIGRATIONS: ((db: DbLike) => void)[] = [
  // v1: baseline schema created in initializeDatabase()
  () => {},
  // v2: user-created exercises, so custom lifts keep their muscle group
  (db) => db.execSync(`
    CREATE TABLE IF NOT EXISTS custom_exercises (
      name TEXT PRIMARY KEY COLLATE NOCASE,
      muscle_group TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `),
  // v3: every PR attempt is its own editable entry; custom exercises can be reps-only
  (db) => {
    db.execSync(`
      CREATE TABLE IF NOT EXISTS pr_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        exercise_name TEXT NOT NULL,
        entry_date TEXT NOT NULL,
        weight REAL NOT NULL DEFAULT 0,
        reps INTEGER NOT NULL DEFAULT 1,
        unit TEXT DEFAULT 'kg',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_pr_entries_exercise ON pr_entries (exercise_name, entry_date);
      INSERT INTO pr_entries (exercise_name, entry_date, weight, reps, unit)
        SELECT DISTINCT exercise_name, record_date, weight, COALESCE(reps, 1), COALESCE(unit, 'kg') FROM (
          SELECT exercise_name, record_date, weight, reps, unit FROM pr_history
          UNION ALL
          SELECT exercise_name, record_date, weight, reps, unit FROM personal_records
        ) ORDER BY record_date;
      ALTER TABLE custom_exercises ADD COLUMN kind TEXT NOT NULL DEFAULT 'weight';
    `);
    const names = db.getAllSync<{ exercise_name: string }>('SELECT DISTINCT exercise_name FROM pr_entries');
    names.forEach(n => syncPersonalRecord(db, n.exercise_name));
  },
  // v4: reminder schedule (notifications themselves are scheduled by utils/reminders.ts)
  (db) => db.execSync(`
    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      hour INTEGER NOT NULL,
      minute INTEGER NOT NULL,
      days TEXT NOT NULL DEFAULT '0123456',
      enabled INTEGER NOT NULL DEFAULT 1
    );
    INSERT INTO reminders (kind, label, hour, minute) VALUES
      ('creatine', 'Take creatine', 9, 0),
      ('water', 'Drink water', 11, 0),
      ('protein', 'Protein check', 13, 30),
      ('water', 'Drink water', 15, 0),
      ('workout', 'Workout time', 18, 0),
      ('water', 'Drink water', 20, 0);
  `),
  // v5: no suggested reminders — remove v4's starter set unless the user changed it
  (db) => db.execSync(`
    DELETE FROM reminders WHERE days = '0123456' AND enabled = 1 AND (
      (kind = 'creatine' AND label = 'Take creatine' AND hour = 9 AND minute = 0) OR
      (kind = 'water' AND label = 'Drink water' AND hour IN (11, 15, 20) AND minute = 0) OR
      (kind = 'protein' AND label = 'Protein check' AND hour = 13 AND minute = 30) OR
      (kind = 'workout' AND label = 'Workout time' AND hour = 18 AND minute = 0)
    );
  `),
  // v6: exercises now use free-exercise-db names — rename saved data from the old app names
  (db) => {
    for (const [oldName, newName] of Object.entries(LEGACY_EXERCISE_NAMES)) {
      for (const table of ['exercise_logs', 'workout_plan_exercises', 'pr_entries', 'pr_history']) {
        db.runSync(`UPDATE ${table} SET exercise_name=? WHERE exercise_name=?`, [newName, oldName]);
      }
      // Unique-keyed tables: rename unless the new name already exists, then drop leftovers
      db.runSync('UPDATE OR IGNORE starred_pr_exercises SET exercise_name=? WHERE exercise_name=?', [newName, oldName]);
      db.runSync('DELETE FROM starred_pr_exercises WHERE exercise_name=?', [oldName]);
      db.runSync('DELETE FROM personal_records WHERE exercise_name=?', [oldName]);
    }
    // personal_records is rebuilt from the (renamed) entries
    new Set(Object.values(LEGACY_EXERCISE_NAMES)).forEach(n => syncPersonalRecord(db, n));
  },
  // v7: supplements replace creatine — the user's own list, a taken-today log, and supplement
  // reminders (reminders.ref_id = supplement id). Creatine reminders are removed.
  (db) => db.execSync(`
    CREATE TABLE IF NOT EXISTS supplements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      dose TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '',
      sort INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS supplement_logs (
      supplement_id INTEGER NOT NULL,
      log_date TEXT NOT NULL,
      taken_at TEXT NOT NULL,
      PRIMARY KEY (supplement_id, log_date)
    );
    ALTER TABLE reminders ADD COLUMN ref_id INTEGER;
    DELETE FROM reminders WHERE kind = 'creatine';
  `),
  // v8: drop the old made-up starter week (Chest & Triceps, ...) if it was never touched and no
  // exercises were planned, so nothing shows as planned until the user plans it
  (db) => {
    const exercises = db.getFirstSync<{ c: number }>('SELECT COUNT(*) as c FROM workout_plan_exercises')?.c ?? 0;
    const starter = db.getFirstSync<{ c: number }>(`
      SELECT COUNT(*) as c FROM workout_plans WHERE
        (day_of_week='Monday' AND plan_name='Chest & Triceps' AND muscle_groups='Chest,Triceps') OR
        (day_of_week='Tuesday' AND plan_name='Back & Biceps' AND muscle_groups='Back,Biceps') OR
        (day_of_week='Wednesday' AND plan_name='Legs' AND muscle_groups='Legs') OR
        (day_of_week='Thursday' AND plan_name='Shoulders' AND muscle_groups='Shoulders') OR
        (day_of_week='Friday' AND plan_name='Full Pull' AND muscle_groups='Back,Biceps,Shoulders') OR
        (day_of_week='Saturday' AND plan_name='Full Push' AND muscle_groups='Chest,Triceps,Shoulders') OR
        (day_of_week='Sunday' AND plan_name='Rest Day' AND muscle_groups='Rest')`)?.c ?? 0;
    const total = db.getFirstSync<{ c: number }>('SELECT COUNT(*) as c FROM workout_plans')?.c ?? 0;
    if (exercises === 0 && starter === 7 && total === 7) db.execSync('DELETE FROM workout_plans');
  },
  // v9: the same, day by day: any starter day still as it was and with no exercises goes
  (db) => db.execSync(`
    DELETE FROM workout_plans WHERE
      day_of_week NOT IN (SELECT DISTINCT day_of_week FROM workout_plan_exercises) AND (
        (day_of_week='Monday' AND plan_name='Chest & Triceps' AND muscle_groups='Chest,Triceps') OR
        (day_of_week='Tuesday' AND plan_name='Back & Biceps' AND muscle_groups='Back,Biceps') OR
        (day_of_week='Wednesday' AND plan_name='Legs' AND muscle_groups='Legs') OR
        (day_of_week='Thursday' AND plan_name='Shoulders' AND muscle_groups='Shoulders') OR
        (day_of_week='Friday' AND plan_name='Full Pull' AND muscle_groups='Back,Biceps,Shoulders') OR
        (day_of_week='Saturday' AND plan_name='Full Push' AND muscle_groups='Chest,Triceps,Shoulders') OR
        (day_of_week='Sunday' AND plan_name='Rest Day' AND muscle_groups='Rest'));
  `),
  // v10: carbs and fat are saved with each food (older entries stay 0)
  (db) => db.execSync(`
    ALTER TABLE food_log ADD COLUMN carbs REAL NOT NULL DEFAULT 0;
    ALTER TABLE food_log ADD COLUMN fat REAL NOT NULL DEFAULT 0;
  `),
  // v11: daily step count (from the phone's step sensor) and a steps goal (0 = not set yet)
  (db) => db.execSync(`
    ALTER TABLE daily_logs ADD COLUMN steps INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE goals ADD COLUMN steps_goal INTEGER NOT NULL DEFAULT 0;
  `),
  // v12: no default steps goal — test builds of v11 set 8000; clear it so the user picks one
  (db) => db.execSync(`UPDATE goals SET steps_goal = 0 WHERE steps_goal = 8000;`),
  // v13: muscle "sessions" count workouts, not exercises; PRs logged in lbs compare in kg
  (db) => {
    db.execSync(`
      UPDATE muscle_tracker SET
        total_sessions = (SELECT COUNT(DISTINCT e.session_id) FROM exercise_logs e WHERE e.muscle_group = muscle_tracker.muscle_group),
        last_trained = COALESCE((SELECT MAX(e.session_date) FROM exercise_logs e WHERE e.muscle_group = muscle_tracker.muscle_group), last_trained);
    `);
    db.getAllSync<{ exercise_name: string }>("SELECT DISTINCT exercise_name FROM pr_entries WHERE unit='lbs'")
      .forEach(r => syncPersonalRecord(db, r.exercise_name));
  },
];

function runMigrations(db: DbLike, upTo = MIGRATIONS.length, inTransaction = false): void {
  let version = db.getFirstSync<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0;
  while (version < upTo) {
    const migrate = MIGRATIONS[version];
    const next = version + 1;
    const step = () => {
      migrate(db);
      db.execSync(`PRAGMA user_version = ${next}`);
    };
    if (inTransaction) step(); else db.withTransactionSync(step);
    version = next;
  }
}

/** Database version this app expects (the newest migration). */
export const SCHEMA_VERSION = MIGRATIONS.length;

/** Local-time YYYY-MM-DD (never use toISOString for dates — it is UTC). */
export function toDateStr(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function todayStr(): string {
  return toDateStr(new Date());
}

function calculate1RM(weight: number, reps: number): number {
  if (reps === 1) return weight;
  return weight * (1 + reps / 30);
}

export interface Goals {
  id: number;
  water_goal: number;
  protein_goal: number;
  calorie_goal: number;
  weight_goal: number;
  steps_goal: number;
}


export function getGoals(): Goals {
  return getDb().getFirstSync<Goals>('SELECT * FROM goals ORDER BY id DESC LIMIT 1') ||
  {
    id: 1,
    water_goal: 0,
    protein_goal: 0,
    calorie_goal: 0,
    weight_goal: 0,
    steps_goal: 0,
  };
}

export function getOnboardingComplete(): boolean {
  const r = getDb().getFirstSync<{ value: string }>('SELECT value FROM settings WHERE key=?', ['onboarding_complete']);
  return r ? r.value === 'true' : false;
}

export function setOnboardingComplete(): void {
  getDb().runSync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', ['onboarding_complete', 'true']);
}

export function updateGoals(g: Partial<Goals>): void {
  const db = getDb();
  const cur = getGoals();
  const merged = { ...cur, ...g };

  db.runSync(
    `INSERT OR REPLACE INTO goals
     (id, water_goal, protein_goal, calorie_goal, weight_goal, steps_goal, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
    [merged.water_goal, merged.protein_goal, merged.calorie_goal, merged.weight_goal,
     merged.steps_goal ?? 0]
  );
  // A raised (or lowered) goal changes whether today's is met
  refreshGoalFlags(todayStr());
}

/**
 * Whether an intake reaches its goal. Intakes are float sums (thirty 100 ml glasses add up to
 * 2.9999… L), so a hair under still counts; a goal of 0 is never "reached".
 */
export const reachedGoal = (intake: number, goal: number) => goal > 0 && intake >= goal - 1e-6;

/** Re-works out a day's water and protein "goal reached" flags from its intake and today's goals. */
export function refreshGoalFlags(logDate: string): void {
  const goals = getGoals();
  const log = getTodayLog(logDate);
  updateDailyLog(logDate, {
    water_goal_reached: reachedGoal(log.water_intake, goals.water_goal) ? 1 : 0,
    protein_goal_reached: reachedGoal(log.protein_intake, goals.protein_goal) ? 1 : 0,
  });
}

export function getSetting(key: string, def = ''): string {
  const r = getDb().getFirstSync<{ value: string }>('SELECT value FROM settings WHERE key=?', [key]);
  return r ? r.value : def;
}

export function setSetting(key: string, value: string): void {
  getDb().runSync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value]);
}

// ── Skipped exercises ──────────────────────────────────────────────────────
// The trash on a Log card skips that exercise for the day; the plan keeps it.
// Stored as { date: [exercise names] }, trimmed to the last 60 days.
const SKIP_KEY = 'skipped_exercises';

function readSkips(): Record<string, string[]> {
  try {
    const parsed = JSON.parse(getSetting(SKIP_KEY, '{}'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Exercise names skipped on a day (today by default). */
export function getSkippedExercises(logDate?: string): string[] {
  return readSkips()[logDate || todayStr()] ?? [];
}

export function skipExerciseForDay(exerciseName: string, logDate?: string): void {
  const d = logDate || todayStr();
  const skips = readSkips();
  skips[d] = [...new Set([...(skips[d] ?? []), exerciseName])];
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 60);
  const oldest = toDateStr(cutoff);
  for (const k of Object.keys(skips)) if (k < oldest) delete skips[k];
  setSetting(SKIP_KEY, JSON.stringify(skips));
}

export interface DailyLog {
  id: number;
  log_date: string;
  water_intake: number;
  protein_intake: number;
  calorie_intake: number;
  workout_completed: number;
  water_goal_reached: number;
  protein_goal_reached: number;
  slept_well: number;
  notes: string | null;
  steps: number;
}

// ── Steps ───────────────────────────────────────────────────────────────────
// The step chip reports a running total since reboot. We remember the last total
// we read (and when), and add the difference to the day's steps.
export const STEP_LAST_TOTAL_KEY = 'step_last_total';
export const STEP_LAST_READ_AT_KEY = 'step_last_read_at';
export const STEP_LAST_BOOT_COUNT_KEY = 'step_last_boot_count';

function numSetting(db: DbLike, key: string): number | null {
  const v = db.getFirstSync<{ value: string }>('SELECT value FROM settings WHERE key=?', [key])?.value;
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Saves one step-chip reading: compares it with the previous one, adds the new steps to the
 * day(s) they fell in, and remembers this reading. All in one transaction, so the background
 * job and the app reading at the same time can't count the same steps twice.
 * Returns the steps added to today.
 */
export function recordStepReading(r: StepReading): { addedToday: number; reason: StepUpdate['reason'] } {
  const db = getDb();
  let addedToday = 0;
  let reason: StepUpdate['reason'] = 'ok';
  db.withTransactionSync(() => {
    const prev: StepState = {
      lastTotal: numSetting(db, STEP_LAST_TOTAL_KEY),
      lastAt: numSetting(db, STEP_LAST_READ_AT_KEY),
      lastBootCount: numSetting(db, STEP_LAST_BOOT_COUNT_KEY),
    };
    const u = computeStepUpdate(prev, r);
    reason = u.reason;
    const today = toDateStr(new Date(r.now));
    for (const [day, n] of Object.entries(u.perDay)) {
      db.runSync('INSERT OR IGNORE INTO daily_logs (log_date) VALUES (?)', [day]);
      db.runSync('UPDATE daily_logs SET steps=steps+? WHERE log_date=?', [n, day]);
      if (day === today) addedToday += n;
    }
    const save = (k: string, v: number | null) =>
      db.runSync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [k, v == null ? '' : String(v)]);
    save(STEP_LAST_TOTAL_KEY, u.next.lastTotal);
    save(STEP_LAST_READ_AT_KEY, u.next.lastAt);
    save(STEP_LAST_BOOT_COUNT_KEY, u.next.lastBootCount);
  });
  return { addedToday, reason };
}

/** Adds steps to a day's count (today by default). Ignores zero/negative/non-finite deltas. */
export function addSteps(delta: number, logDate?: string): void {
  if (!Number.isFinite(delta) || delta <= 0) return;
  const db = getDb();
  const d = logDate || todayStr();
  db.runSync('INSERT OR IGNORE INTO daily_logs (log_date) VALUES (?)', [d]);
  db.runSync('UPDATE daily_logs SET steps=steps+? WHERE log_date=?', [Math.round(delta), d]);
}

/** A day's step count (today by default), without creating a log row. */
export function getSteps(logDate?: string): number {
  const r = getDb().getFirstSync<{ steps: number }>(
    'SELECT steps FROM daily_logs WHERE log_date=?', [logDate || todayStr()]);
  return r?.steps ?? 0;
}

export function getTodayLog(logDate?: string): DailyLog {
  const db = getDb();
  const d = logDate || todayStr();
  db.runSync('INSERT OR IGNORE INTO daily_logs (log_date) VALUES (?)', [d]);
  return db.getFirstSync<DailyLog>('SELECT * FROM daily_logs WHERE log_date=?', [d])!;
}

export function updateDailyLog(logDate: string, fields: Partial<DailyLog>): void {
  const db = getDb();
  db.runSync('INSERT OR IGNORE INTO daily_logs (log_date) VALUES (?)', [logDate]);

  const keys = Object.keys(fields);
  if (!keys.length) return;
  const sets = keys.map(k => `${k}=?`).join(',');
  db.runSync(`UPDATE daily_logs SET ${sets} WHERE log_date=?`, [...Object.values(fields), logDate]);
}

/** Logs a drink and returns its water_log id (so it can be undone with deleteWaterEntry). */
export function addWater(amountMl: number, logDate?: string): number {
  const db = getDb();
  const d = logDate || todayStr();
  let id = 0;
  db.withTransactionSync(() => {
    id = db.runSync('INSERT INTO water_log (log_date, amount_ml) VALUES (?, ?)', [d, amountMl]).lastInsertRowId;
    db.runSync('INSERT OR IGNORE INTO daily_logs (log_date) VALUES (?)', [d]);
    db.runSync('UPDATE daily_logs SET water_intake=water_intake+? WHERE log_date=?', [amountMl / 1000, d]);
    refreshGoalFlags(d);
  });
  return id;
}

/** Removes one water_log row and takes it back off that day's total (never below zero). */
export function deleteWaterEntry(id: number): void {
  const db = getDb();
  const row = db.getFirstSync<{ log_date: string; amount_ml: number }>('SELECT log_date, amount_ml FROM water_log WHERE id=?', [id]);
  if (!row) return;
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM water_log WHERE id=?', [id]);
    db.runSync('UPDATE daily_logs SET water_intake=MAX(0, water_intake-?) WHERE log_date=?', [row.amount_ml / 1000, row.log_date]);
    refreshGoalFlags(row.log_date);
  });
}

/** Takes back the day's most recent water entry. Returns the ml removed (0 = nothing to undo). */
export function removeLastWater(logDate?: string): number {
  const db = getDb();
  const d = logDate || todayStr();
  const last = db.getFirstSync<{ id: number; amount_ml: number }>(
    'SELECT id, amount_ml FROM water_log WHERE log_date=? ORDER BY id DESC LIMIT 1', [d]);
  if (!last) return 0;
  db.runSync('DELETE FROM water_log WHERE id=?', [last.id]);
  db.runSync('UPDATE daily_logs SET water_intake=MAX(0, water_intake-?) WHERE log_date=?', [last.amount_ml / 1000, d]);
  refreshGoalFlags(d);
  return last.amount_ml;
}

export function resetWater(logDate?: string): void {
  const db = getDb();
  const d = logDate || todayStr();
  db.runSync('DELETE FROM water_log WHERE log_date=?', [d]);
  db.runSync('UPDATE daily_logs SET water_intake=0, water_goal_reached=0 WHERE log_date=?', [d]);
}

export interface FoodEntry {
  id: number;
  log_date: string;
  food_name: string;
  protein: number;
  calories: number;
  carbs: number;
  fat: number;
}

/** Logs a food and returns its id (so it can be taken back out). */
export function addFood(
  foodName: string, protein: number, calories: number, logDate?: string,
  macros: { carbs?: number; fat?: number } = {},
): number {
  const db = getDb();
  const d = logDate || todayStr();

  let id = 0;
  db.withTransactionSync(() => {
    id = db.runSync('INSERT INTO food_log (log_date, food_name, protein, calories, carbs, fat) VALUES (?, ?, ?, ?, ?, ?)', [
      d,
      foodName,
      protein,
      calories,
      macros.carbs ?? 0,
      macros.fat ?? 0,
    ]).lastInsertRowId;
    db.runSync('INSERT OR IGNORE INTO daily_logs (log_date) VALUES (?)', [d]);
    db.runSync(
      'UPDATE daily_logs SET protein_intake=protein_intake+?, calorie_intake=calorie_intake+? WHERE log_date=?',
      [protein, calories, d]
    );
    refreshGoalFlags(d);
  });
  return id;
}

/** Foods logged lately (newest first, each name once), for one-tap logging again. */
export function getRecentFoods(limit = 12): { food_name: string; protein: number; calories: number; carbs: number; fat: number }[] {
  return getDb().getAllSync<{ food_name: string; protein: number; calories: number; carbs: number; fat: number }>(
    `SELECT f.food_name, f.protein, f.calories, f.carbs, f.fat FROM food_log f
     JOIN (SELECT food_name, MAX(id) AS id FROM food_log GROUP BY food_name) last ON last.id = f.id
     ORDER BY f.id DESC LIMIT ?`,
    [limit]
  );
}

export function getFoodLog(logDate?: string): FoodEntry[] {
  const d = logDate || todayStr();
  return getDb().getAllSync<FoodEntry>('SELECT * FROM food_log WHERE log_date=? ORDER BY logged_at ASC', [d]);
}

/** A day's carbs and fat in grams, summed from its food log. */
export function getMacroTotals(logDate?: string): { carbs: number; fat: number } {
  const r = getDb().getFirstSync<{ carbs: number | null; fat: number | null }>(
    'SELECT SUM(carbs) as carbs, SUM(fat) as fat FROM food_log WHERE log_date=?', [logDate || todayStr()]
  );
  return { carbs: r?.carbs ?? 0, fat: r?.fat ?? 0 };
}

export function deleteFoodEntry(id: number): void {
  const db = getDb();
  const row = db.getFirstSync<FoodEntry>('SELECT * FROM food_log WHERE id=?', [id]);

  if (!row) return;

  db.withTransactionSync(() => {
    db.runSync('DELETE FROM food_log WHERE id=?', [id]);
    db.runSync(
      'UPDATE daily_logs SET protein_intake=protein_intake-?, calorie_intake=calorie_intake-? WHERE log_date=?',
      [row.protein, row.calories, row.log_date]
    );
    refreshGoalFlags(row.log_date);
  });
}

export function updateFoodEntry(
  id: number, foodName: string, protein: number, calories: number, macros?: { carbs: number; fat: number },
): void {
  const db = getDb();
  const row = db.getFirstSync<FoodEntry>('SELECT * FROM food_log WHERE id=?', [id]);
  if (!row) return;
  // Without new carbs/fat, scale the old ones with the calories (same food, different amount)
  const ratio = row.calories > 0 ? calories / row.calories : 1;
  const carbs = macros?.carbs ?? Math.round((row.carbs ?? 0) * ratio * 10) / 10;
  const fat = macros?.fat ?? Math.round((row.fat ?? 0) * ratio * 10) / 10;

  db.withTransactionSync(() => {
    db.runSync('UPDATE food_log SET food_name=?, protein=?, calories=?, carbs=?, fat=? WHERE id=?', [
      foodName,
      protein,
      calories,
      carbs,
      fat,
      id,
    ]);
    const diffProt = protein - row.protein;
    const diffCals = calories - row.calories;
    db.runSync(
      'UPDATE daily_logs SET protein_intake=protein_intake+?, calorie_intake=calorie_intake+? WHERE log_date=?',
      [diffProt, diffCals, row.log_date]
    );
    refreshGoalFlags(row.log_date);
  });
}

// ── Supplements ────────────────────────────────────────────────────────────
// The user's own supplements, ticked off once a day. Reminders for one live in the
// reminders table as kind 'supplement' with ref_id = the supplement's id.

export interface Supplement {
  id: number;
  name: string;
  dose: string;     // free text: '1 capsule', '5 g', or ''
  color: string;    // accent colour, '' = theme default
  sort: number;
}

export function getSupplements(): Supplement[] {
  return getDb().getAllSync<Supplement>('SELECT id, name, dose, color, sort FROM supplements ORDER BY sort, id');
}

export function addSupplement(name: string, dose: string, color: string): number {
  const db = getDb();
  const next = (db.getFirstSync<{ s: number | null }>('SELECT MAX(sort) as s FROM supplements')?.s ?? -1) + 1;
  return db.runSync(
    'INSERT INTO supplements (name, dose, color, sort) VALUES (?, ?, ?, ?)', [name, dose, color, next]
  ).lastInsertRowId;
}

export function updateSupplement(id: number, fields: Partial<Omit<Supplement, 'id'>>): void {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  getDb().runSync(
    `UPDATE supplements SET ${keys.map(k => `${k}=?`).join(',')} WHERE id=?`,
    [...Object.values(fields), id]
  );
}

/** Removes a supplement with its history and its reminders. */
export function deleteSupplement(id: number): void {
  const db = getDb();
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM supplement_logs WHERE supplement_id=?', [id]);
    db.runSync("DELETE FROM reminders WHERE kind='supplement' AND ref_id=?", [id]);
    db.runSync('DELETE FROM supplements WHERE id=?', [id]);
  });
}

/** Supplement id → time it was taken (ISO), for one day. */
export function getSupplementsTaken(logDate?: string): Record<number, string> {
  const rows = getDb().getAllSync<{ supplement_id: number; taken_at: string }>(
    'SELECT supplement_id, taken_at FROM supplement_logs WHERE log_date=?', [logDate || todayStr()]
  );
  return Object.fromEntries(rows.map(r => [r.supplement_id, r.taken_at]));
}

export function setSupplementTaken(id: number, taken: boolean, logDate?: string): void {
  const d = logDate || todayStr();
  if (taken) {
    getDb().runSync(
      'INSERT OR REPLACE INTO supplement_logs (supplement_id, log_date, taken_at) VALUES (?, ?, ?)',
      [id, d, new Date().toISOString()]
    );
  } else {
    getDb().runSync('DELETE FROM supplement_logs WHERE supplement_id=? AND log_date=?', [id, d]);
  }
}

/** How many of the current supplements were taken on a day. */
export function getSupplementProgress(logDate?: string): { taken: number; total: number } {
  const total = getDb().getFirstSync<{ c: number }>('SELECT COUNT(*) as c FROM supplements')?.c ?? 0;
  const taken = getDb().getFirstSync<{ c: number }>(
    `SELECT COUNT(*) as c FROM supplement_logs l JOIN supplements s ON s.id = l.supplement_id
     WHERE l.log_date=?`, [logDate || todayStr()]
  )?.c ?? 0;
  return { taken, total };
}

export interface WorkoutPlan {
  id: number;
  day_of_week: string;
  plan_name: string;
  muscle_groups: string;
}

export interface WorkoutPlanExercise {
  id: number;
  day_of_week: string;
  exercise_name: string;
  muscle_group: string;
}

export function getWorkoutPlans(): WorkoutPlan[] {
  return getDb().getAllSync<WorkoutPlan>('SELECT * FROM workout_plans ORDER BY id');
}

export function getTodaysPlan(): WorkoutPlan | null {
  const day = weekdayName();
  return getDb().getFirstSync<WorkoutPlan>('SELECT * FROM workout_plans WHERE day_of_week=?', [day]) || null;
}

export function updateWorkoutPlan(dayOfWeek: string, planName: string, muscleGroups: string): void {
  const db = getDb();
  const existing = db.getFirstSync<{ id: number }>('SELECT id FROM workout_plans WHERE day_of_week=?', [dayOfWeek]);
  if (existing) {
    db.runSync('UPDATE workout_plans SET plan_name=?, muscle_groups=? WHERE day_of_week=?', [
      planName || 'Workout',
      muscleGroups || 'Rest',
      dayOfWeek,
    ]);
  } else {
    db.runSync('INSERT INTO workout_plans (day_of_week, plan_name, muscle_groups) VALUES (?, ?, ?)', [
      dayOfWeek,
      planName || 'Workout',
      muscleGroups || 'Rest',
    ]);
  }
}

export function getWorkoutPlanExercises(dayOfWeek?: string): WorkoutPlanExercise[] {
  if (dayOfWeek) {
    return getDb().getAllSync<WorkoutPlanExercise>(
      'SELECT * FROM workout_plan_exercises WHERE day_of_week=? ORDER BY id',
      [dayOfWeek]
    );
  }

  return getDb().getAllSync<WorkoutPlanExercise>('SELECT * FROM workout_plan_exercises ORDER BY day_of_week, id');
}

export function addWorkoutPlanExercise(dayOfWeek: string, exerciseName: string, muscleGroup: string): void {
  getDb().runSync(
    'INSERT INTO workout_plan_exercises (day_of_week, exercise_name, muscle_group) VALUES (?, ?, ?)',
    [dayOfWeek, exerciseName, muscleGroup]
  );
}

export function deleteWorkoutPlanExercise(id: number): void {
  getDb().runSync('DELETE FROM workout_plan_exercises WHERE id=?', [id]);
}

export interface WeeklyPlanDay {
  dayOfWeek: string;
  planName: string;
  muscleGroups: string;                              // comma-separated, or 'Rest'
  exercises: { name: string; muscle: string }[];
}

/** Replace the whole weekly plan (names, muscle groups and exercises) in one transaction. */
export function replaceWeeklyPlan(days: WeeklyPlanDay[]): void {
  const db = getDb();
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM workout_plan_exercises');
    for (const d of days) {
      updateWorkoutPlan(d.dayOfWeek, d.planName, d.muscleGroups);
      for (const ex of d.exercises) {
        db.runSync(
          'INSERT INTO workout_plan_exercises (day_of_week, exercise_name, muscle_group) VALUES (?, ?, ?)',
          [d.dayOfWeek, ex.name, ex.muscle]
        );
      }
    }
  });
}

export interface WorkoutSession {
  id: number;
  session_date: string;
  muscle_groups: string;
  duration_minutes?: number;
  notes: string | null;
}

export function createWorkoutSession(sessionDate: string, muscleGroups: string, notes = ''): number {
  const r = getDb().runSync('INSERT INTO workout_sessions (session_date, muscle_groups, notes) VALUES (?, ?, ?)', [
    sessionDate,
    muscleGroups,
    notes,
  ]);
  return r.lastInsertRowId;
}

export function getWorkoutSessions(limit = 30): WorkoutSession[] {
  // limit -1 = every session
  return getDb().getAllSync<WorkoutSession>('SELECT * FROM workout_sessions ORDER BY session_date DESC LIMIT ?', [
    limit,
  ]);
}

export interface ExerciseLog {
  id: number;
  session_id: number;
  session_date: string;
  exercise_name: string;
  muscle_group: string;
  sets: number;
  reps: number;
  weight: number;
  unit: string;
}

export function logExercise(
  sessionId: number,
  sessionDate: string,
  exerciseName: string,
  muscleGroup: string,
  sets: number,
  reps: number,
  weight: number,
  unit = 'kg'
): void {
  const db = getDb();
  db.withTransactionSync(() => {
    insertExercise(db, sessionId, sessionDate, exerciseName, muscleGroup, sets, reps, weight, unit);
  });
}

export interface NewExercise {
  exercise: string;
  muscleGroup: string;
  sets: number;
  reps: number;
  weight: number;
  unit?: string;
}

/** Create a session and log all its exercises atomically. Returns the session id. */
export function logWorkoutSession(
  sessionDate: string,
  muscleGroups: string,
  notes: string,
  exercises: NewExercise[]
): number {
  const db = getDb();
  let sessionId = 0;
  db.withTransactionSync(() => {
    sessionId = createWorkoutSession(sessionDate, muscleGroups, notes);
    for (const ex of exercises) {
      insertExercise(db, sessionId, sessionDate, ex.exercise, ex.muscleGroup, ex.sets, ex.reps, ex.weight, ex.unit);
    }
  });
  return sessionId;
}

function insertExercise(
  db: DbLike,
  sessionId: number,
  sessionDate: string,
  exerciseName: string,
  muscleGroup: string,
  sets: number,
  reps: number,
  weight: number,
  unit = 'kg'
): void {
  db.runSync(
    `INSERT INTO exercise_logs
     (session_id, session_date, exercise_name, muscle_group, sets, reps, weight, unit)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [sessionId, sessionDate, exerciseName, muscleGroup, sets, reps, weight, unit]
  );
  refreshMuscle(db, muscleGroup);
  syncSessionMuscles(db, sessionId);
  checkAndUpdatePR(db, exerciseName, sessionDate, sets, reps, weight, unit);
}

/** A session's muscle groups are the ones actually logged in it, not the day's plan. */
function syncSessionMuscles(db: DbLike, sessionId: number): void {
  const rows = db.getAllSync<{ muscle_group: string }>(
    'SELECT muscle_group FROM exercise_logs WHERE session_id=? GROUP BY muscle_group ORDER BY MIN(id)', [sessionId]
  );
  if (rows.length) {
    db.runSync('UPDATE workout_sessions SET muscle_groups=? WHERE id=?', [rows.map(r => r.muscle_group).join(','), sessionId]);
  }
}

/** A muscle's last-trained day and number of workouts, worked out from its logs. */
function refreshMuscle(db: DbLike, muscleGroup: string): void {
  db.runSync('INSERT OR IGNORE INTO muscle_tracker (muscle_group) VALUES (?)', [muscleGroup]);
  db.runSync(
    `UPDATE muscle_tracker SET
       total_sessions = (SELECT COUNT(DISTINCT session_id) FROM exercise_logs WHERE muscle_group=?),
       last_trained = (SELECT MAX(session_date) FROM exercise_logs WHERE muscle_group=?)
     WHERE muscle_group=?`,
    [muscleGroup, muscleGroup, muscleGroup]
  );
}

// ── Fixing a logged set ────────────────────────────────────────────────────
/** After a set was changed or removed: tidy the session, the day, the muscle and the PR. */
function afterLogChange(db: DbLike, log: ExerciseLog): void {
  refreshMuscle(db, log.muscle_group);
  const left = db.getFirstSync<{ c: number }>('SELECT COUNT(*) as c FROM exercise_logs WHERE session_id=?', [log.session_id])?.c ?? 0;
  if (left === 0) db.runSync('DELETE FROM workout_sessions WHERE id=?', [log.session_id]);
  else syncSessionMuscles(db, log.session_id);
  const dayLeft = db.getFirstSync<{ c: number }>('SELECT COUNT(*) as c FROM exercise_logs WHERE session_date=?', [log.session_date])?.c ?? 0;
  if (dayLeft === 0) db.runSync('UPDATE daily_logs SET workout_completed=0 WHERE log_date=?', [log.session_date]);
  // The best remaining set becomes the PR if nothing in the PR list beats it
  const logs = db.getAllSync<ExerciseLog>('SELECT * FROM exercise_logs WHERE exercise_name=? ORDER BY session_date, id', [log.exercise_name]);
  let best: ExerciseLog | null = null, bestScore = -Infinity;
  for (const l of logs) {
    const sc = prScore(log.exercise_name, l.weight, l.reps, l.unit);
    if (sc > bestScore) { best = l; bestScore = sc; }
  }
  syncPersonalRecord(db, log.exercise_name);
  const pr = db.getFirstSync<PR>('SELECT * FROM personal_records WHERE exercise_name=?', [log.exercise_name]);
  if (best && (!pr || bestScore > pr.one_rep_max)) {
    db.runSync('INSERT INTO pr_entries (exercise_name, entry_date, weight, reps, unit) VALUES (?, ?, ?, ?, ?)',
      [log.exercise_name, best.session_date, best.weight, best.reps, best.unit || 'kg']);
  }
  syncPersonalRecord(db, log.exercise_name);
}

/** The PR entry a set created automatically (same day and numbers), if any. */
function dropAutoPREntry(db: DbLike, log: ExerciseLog): void {
  db.runSync(
    `DELETE FROM pr_entries WHERE id = (SELECT id FROM pr_entries
       WHERE exercise_name=? AND entry_date=? AND weight=? AND reps=? ORDER BY id DESC LIMIT 1)`,
    [log.exercise_name, log.session_date, log.weight, log.reps]
  );
}

/** Removes one logged set (a typo or a misheard voice log). */
export function deleteExerciseLog(id: number): void {
  const db = getDb();
  const log = db.getFirstSync<ExerciseLog>('SELECT * FROM exercise_logs WHERE id=?', [id]);
  if (!log) return;
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM exercise_logs WHERE id=?', [id]);
    dropAutoPREntry(db, log);
    afterLogChange(db, log);
  });
}

/** Changes a logged set's sets, reps and weight. */
export function updateExerciseLog(id: number, sets: number, reps: number, weight: number): void {
  const db = getDb();
  const log = db.getFirstSync<ExerciseLog>('SELECT * FROM exercise_logs WHERE id=?', [id]);
  if (!log) return;
  db.withTransactionSync(() => {
    db.runSync('UPDATE exercise_logs SET sets=?, reps=?, weight=? WHERE id=?', [sets, reps, weight, id]);
    dropAutoPREntry(db, log);
    afterLogChange(db, log);
  });
}

export function updateSessionNotes(sessionId: number, notes: string): void {
  getDb().runSync('UPDATE workout_sessions SET notes=? WHERE id=?', [notes, sessionId]);
}

export function getSessionExercises(sessionId: number): ExerciseLog[] {
  return getDb().getAllSync<ExerciseLog>('SELECT * FROM exercise_logs WHERE session_id=? ORDER BY id', [sessionId]);
}

export function getExercisesForDate(date: string): ExerciseLog[] {
  return getDb().getAllSync<ExerciseLog>(
    'SELECT * FROM exercise_logs WHERE session_date=? ORDER BY id',
    [date]
  );
}

/** The latest `limit` logs of an exercise, oldest first. */
export function getExerciseHistory(exerciseName: string, limit = 20): ExerciseLog[] {
  return getDb().getAllSync<ExerciseLog>(
    'SELECT * FROM exercise_logs WHERE exercise_name=? ORDER BY session_date DESC, id DESC LIMIT ?',
    [exerciseName, limit]
  ).reverse();
}

// Unified progression history — merges exercise_logs, pr_history, and the
// current personal_record so manually-logged PRs appear in the chart.
export interface PRProgressionEntry {
  session_date: string;
  exercise_name: string;
  sets: number;
  reps: number;
  weight: number;
  unit: string;
}

export function getPRProgressionHistory(exerciseName: string): PRProgressionEntry[] {
  const db = getDb();

  // 1. Actual workout logs
  const fromLogs = db.getAllSync<PRProgressionEntry>(
    `SELECT session_date, exercise_name, sets, reps, weight, unit
     FROM exercise_logs WHERE exercise_name=? ORDER BY session_date ASC`,
    [exerciseName]
  );

  // 2. Archived PR history (manual + auto)
  const fromHistory = db.getAllSync<PRProgressionEntry>(
    `SELECT record_date AS session_date, exercise_name, sets, reps, weight, unit
     FROM pr_history WHERE exercise_name=? ORDER BY record_date ASC`,
    [exerciseName]
  );

  // 3. Current PR record
  const currentPR = db.getFirstSync<PRProgressionEntry>(
    `SELECT record_date AS session_date, exercise_name, sets, reps, weight, unit
     FROM personal_records WHERE exercise_name=?`,
    [exerciseName]
  );

  // Merge all sources, sort by date, then deduplicate by date+weight+reps
  const all: PRProgressionEntry[] = [...fromLogs, ...fromHistory];
  if (currentPR) all.push(currentPR);

  all.sort((a, b) => a.session_date.localeCompare(b.session_date));

  const seen = new Set<string>();
  return all.filter(e => {
    const key = `${e.session_date}-${e.weight}-${e.reps}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Every exercise logged on or after a date (YYYY-MM-DD), oldest first. */
export function getExerciseLogsSince(date: string): ExerciseLog[] {
  return getDb().getAllSync<ExerciseLog>(
    'SELECT * FROM exercise_logs WHERE session_date>=? ORDER BY session_date ASC, id ASC',
    [date]
  );
}

/** The most recent log of an exercise (sets, reps, weight), if there is one. */
export function getLastExerciseLog(exerciseName: string): ExerciseLog | null {
  return getDb().getFirstSync<ExerciseLog>(
    'SELECT * FROM exercise_logs WHERE exercise_name=? ORDER BY session_date DESC, id DESC LIMIT 1',
    [exerciseName]
  );
}

/** The most recent weight logged for an exercise, if it was ever logged with one. */
export function getLastWeight(exerciseName: string): number | null {
  const r = getDb().getFirstSync<{ weight: number }>(
    'SELECT weight FROM exercise_logs WHERE exercise_name=? AND weight>0 ORDER BY session_date DESC, id DESC LIMIT 1',
    [exerciseName]
  );
  return r ? r.weight : null;
}

export function getAllExerciseNames(): string[] {
  return getDb()
    .getAllSync<{ exercise_name: string }>('SELECT DISTINCT exercise_name FROM exercise_logs ORDER BY exercise_name')
    .map((r: { exercise_name: string }) => r.exercise_name);
}

export interface PR {
  id: number;
  exercise_name: string;
  record_date: string;
  sets: number;
  reps: number;
  weight: number;
  unit: string;
  one_rep_max: number;
}

// ── PR scoring & entries ───────────────────────────────────────────────────
// personal_records holds the current best per exercise (one_rep_max = score);
// pr_entries holds every attempt and is the source of truth for it.

/** Reps-only lifts: built-in bodyweight moves, or custom exercises created as reps-only. */
export function isRepsOnly(exerciseName: string): boolean {
  const custom = getDb().getFirstSync<{ kind: string }>(
    'SELECT kind FROM custom_exercises WHERE name=?', [exerciseName]
  );
  return custom
    ? custom.kind === 'reps'
    : BODYWEIGHT_EXERCISES.includes(exerciseName) || isBodyweightExercise(exerciseName);
}

/** Comparable PR score: max reps for reps-only lifts, Epley e1RM in kg otherwise (lbs converted). */
export function prScore(exerciseName: string, weight: number, reps: number, unit = 'kg'): number {
  const kg = unit === 'lbs' ? weight * 0.45359237 : weight;
  return isRepsOnly(exerciseName) ? reps : calculate1RM(kg, reps);
}

export interface PREntry {
  id: number;
  exercise_name: string;
  entry_date: string;
  weight: number;
  reps: number;
  unit: string;
}

/** Recompute the current best for one exercise from its entries. */
function syncPersonalRecord(db: DbLike, exerciseName: string): void {
  const entries = db.getAllSync<PREntry>(
    'SELECT * FROM pr_entries WHERE exercise_name=? ORDER BY entry_date, id', [exerciseName]
  );
  let best: PREntry | null = null;
  let bestScore = -Infinity;
  for (const e of entries) {
    const score = prScore(exerciseName, e.weight, e.reps, e.unit);
    if (score > bestScore) { best = e; bestScore = score; }
  }
  if (!best) {
    db.runSync('DELETE FROM personal_records WHERE exercise_name=?', [exerciseName]);
    return;
  }
  db.runSync(
    `INSERT OR REPLACE INTO personal_records
     (exercise_name, record_date, sets, reps, weight, unit, one_rep_max)
     VALUES (?, ?, 1, ?, ?, ?, ?)`,
    [exerciseName, best.entry_date, best.reps, best.weight, best.unit, bestScore]
  );
}

export function getPREntries(exerciseName: string): PREntry[] {
  return getDb().getAllSync<PREntry>(
    'SELECT * FROM pr_entries WHERE exercise_name=? ORDER BY entry_date, id', [exerciseName]
  );
}

export function getAllPREntries(): PREntry[] {
  return getDb().getAllSync<PREntry>('SELECT * FROM pr_entries ORDER BY exercise_name, entry_date, id');
}

export function addPREntry(exerciseName: string, entryDate: string, weight: number, reps: number, unit = 'kg'): void {
  const db = getDb();
  db.withTransactionSync(() => {
    db.runSync(
      'INSERT INTO pr_entries (exercise_name, entry_date, weight, reps, unit) VALUES (?, ?, ?, ?, ?)',
      [exerciseName, entryDate, weight, reps, unit]
    );
    syncPersonalRecord(db, exerciseName);
  });
}

export function updatePREntry(id: number, entryDate: string, weight: number, reps: number): void {
  const db = getDb();
  const row = db.getFirstSync<PREntry>('SELECT * FROM pr_entries WHERE id=?', [id]);
  if (!row) return;
  db.withTransactionSync(() => {
    db.runSync('UPDATE pr_entries SET entry_date=?, weight=?, reps=? WHERE id=?', [entryDate, weight, reps, id]);
    syncPersonalRecord(db, row.exercise_name);
  });
}

export function deletePREntry(id: number): void {
  const db = getDb();
  const row = db.getFirstSync<PREntry>('SELECT * FROM pr_entries WHERE id=?', [id]);
  if (!row) return;
  db.withTransactionSync(() => {
    db.runSync('DELETE FROM pr_entries WHERE id=?', [id]);
    syncPersonalRecord(db, row.exercise_name);
  });
}

/** Called for every logged workout set: a set that beats the current best becomes a PR entry. */
function checkAndUpdatePR(
  db: DbLike,
  exerciseName: string,
  recordDate: string,
  sets: number,
  reps: number,
  weight: number,
  unit: string
): void {
  const score = prScore(exerciseName, weight, reps, unit);
  const existing = db.getFirstSync<PR>('SELECT * FROM personal_records WHERE exercise_name=?', [exerciseName]);
  if (!existing || score > existing.one_rep_max) {
    db.runSync(
      'INSERT INTO pr_entries (exercise_name, entry_date, weight, reps, unit) VALUES (?, ?, ?, ?, ?)',
      [exerciseName, recordDate, weight, reps, unit]
    );
    syncPersonalRecord(db, exerciseName);
  }
}

export function checkPRForLog(
  exerciseName: string,
  sets: number,
  reps: number,
  weight: number
): {
  isNewPR: boolean;
  oldPR: PR | null;
  new1RM: number;
} {
  const new1RM = prScore(exerciseName, weight, reps);
  const existing = getDb().getFirstSync<PR>('SELECT * FROM personal_records WHERE exercise_name=?', [exerciseName]);

  return {
    isNewPR: !existing || new1RM > existing.one_rep_max,
    oldPR: existing || null,
    new1RM,
  };
}

export function getAllPRs(): PR[] {
  return getDb().getAllSync<PR>('SELECT * FROM personal_records ORDER BY exercise_name');
}

/** Star / unstar an exercise for the PR pinboard. */
export function starPRExercise(exerciseName: string): void {
  getDb().runSync('INSERT OR IGNORE INTO starred_pr_exercises (exercise_name) VALUES (?)', [exerciseName]);
}

export function unstarPRExercise(exerciseName: string): void {
  getDb().runSync('DELETE FROM starred_pr_exercises WHERE exercise_name=?', [exerciseName]);
}

export function getStarredPRExercises(): string[] {
  return getDb()
    .getAllSync<{ exercise_name: string }>('SELECT exercise_name FROM starred_pr_exercises ORDER BY exercise_name')
    .map(r => r.exercise_name);
}

export function isPRExerciseStarred(exerciseName: string): boolean {
  const r = getDb().getFirstSync<{ exercise_name: string }>(
    'SELECT exercise_name FROM starred_pr_exercises WHERE exercise_name=?',
    [exerciseName]
  );
  return !!r;
}

// ── Reminders ──────────────────────────────────────────────────────────────
export type ReminderKind = 'water' | 'protein' | 'supplement' | 'workout' | 'custom';

export interface Reminder {
  id: number;
  kind: ReminderKind;
  label: string;
  hour: number;
  minute: number;
  days: string;    // weekdays as getDay() digits, e.g. '0123456' = every day
  enabled: number;
  ref_id: number | null;  // the supplement a 'supplement' reminder is for
}

export function getReminders(): Reminder[] {
  return getDb().getAllSync<Reminder>('SELECT * FROM reminders ORDER BY hour, minute, id');
}

export function addReminder(
  kind: ReminderKind, label: string, hour: number, minute: number, days = '0123456', enabled = 1,
  refId: number | null = null
): number {
  return getDb().runSync(
    'INSERT INTO reminders (kind, label, hour, minute, days, enabled, ref_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [kind, label, hour, minute, days, enabled, refId]
  ).lastInsertRowId;
}

export function updateReminder(id: number, fields: Partial<Omit<Reminder, 'id'>>): void {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  getDb().runSync(
    `UPDATE reminders SET ${keys.map(k => `${k}=?`).join(',')} WHERE id=?`,
    [...Object.values(fields), id]
  );
}

export function deleteReminder(id: number): void {
  getDb().runSync('DELETE FROM reminders WHERE id=?', [id]);
}

// ── Custom exercises ───────────────────────────────────────────────────────
export type ExerciseKind = 'weight' | 'reps';

export interface CustomExercise {
  name: string;
  muscle_group: string;
  kind: ExerciseKind;
}

export function getCustomExercises(): CustomExercise[] {
  return getDb().getAllSync<CustomExercise>('SELECT name, muscle_group, kind FROM custom_exercises ORDER BY name');
}

export function addCustomExercise(name: string, muscleGroup: string, kind: ExerciseKind = 'weight'): void {
  getDb().runSync(
    'INSERT OR REPLACE INTO custom_exercises (name, muscle_group, kind) VALUES (?, ?, ?)',
    [name, muscleGroup, kind]
  );
}

export interface WeightEntry {
  id: number;
  record_date: string;
  weight: number;
  unit: string;
}

export function logWeight(weight: number, recordDate?: string): void {
  const d = recordDate || todayStr();
  getDb().runSync('INSERT OR REPLACE INTO weight_history (record_date, weight) VALUES (?, ?)', [d, weight]);
}

export function deleteWeightEntry(recordDate: string): void {
  getDb().runSync('DELETE FROM weight_history WHERE record_date=?', [recordDate]);
}

export function getWeightHistory(days = 90): WeightEntry[] {
  return getDb()
    .getAllSync<WeightEntry>('SELECT * FROM weight_history ORDER BY record_date DESC LIMIT ?', [days])
    .reverse();
}

export function getLatestWeight(): number | null {
  const r = getDb().getFirstSync<{ weight: number }>('SELECT weight FROM weight_history ORDER BY record_date DESC LIMIT 1');
  return r ? r.weight : null;
}

export interface MuscleEntry {
  id: number;
  muscle_group: string;
  last_trained: string | null;
  total_sessions: number;
}

/** Each muscle's last-trained date and how many distinct sessions trained it. */
export function getMuscleTracker(): MuscleEntry[] {
  return getDb().getAllSync<MuscleEntry>(`
    SELECT m.id, m.muscle_group, m.last_trained,
      (SELECT COUNT(DISTINCT e.session_id) FROM exercise_logs e WHERE e.muscle_group = m.muscle_group) AS total_sessions
    FROM muscle_tracker m ORDER BY m.muscle_group`);
}

export interface Streak {
  id: number;
  streak_type: string;
  current_streak: number;
  longest_streak: number;
}

/**
 * Every date a workout was logged, the exercises planned per weekday (not 'Rest' days) and the
 * exercises skipped per date.
 */
function streakInputs(db: DbLike): {
  done: Set<string>; earliest: string | null; planned: Map<string, string[]>; skips: Record<string, string[]>;
} {
  const dates = db.getAllSync<{ d: string }>(`
    SELECT DISTINCT session_date as d FROM workout_sessions
    UNION SELECT DISTINCT session_date as d FROM exercise_logs
    UNION SELECT DISTINCT log_date as d FROM daily_logs WHERE workout_completed = 1
    ORDER BY d ASC
  `).map(r => r.d).filter(Boolean);
  const restDays = new Set(
    db.getAllSync<{ day_of_week: string }>("SELECT day_of_week FROM workout_plans WHERE muscle_groups='Rest'")
      .map(r => r.day_of_week)
  );
  const planned = new Map<string, string[]>();
  for (const r of db.getAllSync<{ day_of_week: string; exercise_name: string }>(
    'SELECT day_of_week, exercise_name FROM workout_plan_exercises'
  )) {
    if (restDays.has(r.day_of_week)) continue;
    planned.set(r.day_of_week, [...(planned.get(r.day_of_week) ?? []), r.exercise_name]);
  }
  return { done: new Set(dates), earliest: dates[0] ?? null, planned, skips: readSkips() };
}

export type StreakDayStatus = 'done' | 'rest' | 'missed' | 'pending' | 'future' | 'none';

/**
 * How a day counts for the streak: trained ('done'), a rest day, a day with nothing planned or
 * one whose every exercise was skipped with the trash ('rest' — keeps the streak), a planned day
 * with nothing logged ('missed' — breaks it), today still to train ('pending').
 * With no weekly plan at all, only the first 2 days after a workout are rest.
 * Days before the first ever workout are 'none'.
 */
function streakDayStatus(d: Date, inputs: ReturnType<typeof streakInputs>): StreakDayStatus {
  const ds = toDateStr(d);
  const today = todayStr();
  if (ds > today) return 'future';
  if (inputs.done.has(ds)) return 'done';
  if (!inputs.earliest || ds < inputs.earliest) return 'none';
  if (inputs.planned.size === 0) {
    // No plan at all: up to 2 rest days in a row keep the streak, a third breaks it
    if (ds === today) return 'pending';
    const back = (n: number) => { const x = new Date(d); x.setDate(x.getDate() - n); return toDateStr(x); };
    return inputs.done.has(back(1)) || inputs.done.has(back(2)) ? 'rest' : 'missed';
  }
  const planned = inputs.planned.get(DAY_NAMES[d.getDay()]) ?? [];
  const skipped = new Set(inputs.skips[ds] ?? []);
  if (planned.every(name => skipped.has(name))) return 'rest';
  return ds === today ? 'pending' : 'missed';
}

/**
 * Consecutive streak days ending today. Trained days and rest/unplanned days both count;
 * only a planned day with nothing logged breaks it. Today never breaks it while in progress.
 */
function computeCurrentStreak(db: DbLike): number {
  const inputs = streakInputs(db);
  if (!inputs.earliest) return 0;
  let current = 0;
  const cursor = new Date();
  for (;;) {
    const status = streakDayStatus(cursor, inputs);
    if (status === 'done' || status === 'rest') current++;
    else if (status !== 'pending') break;
    cursor.setDate(cursor.getDate() - 1);
  }
  return current;
}

/** Monday → Sunday streak status for each day of this week (Home's Overview). */
export function getStreakWeek(): { days: StreakDayStatus[]; todayIndex: number } {
  const inputs = streakInputs(getDb());
  const now = new Date();
  const todayIndex = (now.getDay() + 6) % 7;
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now);
    d.setDate(now.getDate() - todayIndex + i);
    return streakDayStatus(d, inputs);
  });
  return { days, todayIndex };
}

export function getStreak(): Streak {
  const db = getDb();
  const stored = db.getFirstSync<Streak>('SELECT * FROM streaks WHERE streak_type=?', ['workout']) ||
  {
    id: 1,
    streak_type: 'workout',
    current_streak: 0,
    longest_streak: 0,
  };
  // Recompute on read so a missed day shows up without waiting for the next log
  const current = computeCurrentStreak(db);
  return { ...stored, current_streak: current, longest_streak: Math.max(stored.longest_streak, current) };
}

export function updateStreak(): void {
  const db = getDb();
  const { current_streak, longest_streak } = getStreak();

  db.runSync('UPDATE streaks SET current_streak=?, longest_streak=?, last_updated=? WHERE streak_type=?', [
    current_streak,
    longest_streak,
    todayStr(),
    'workout',
  ]);
}

export interface WeeklyStats {
  workouts: number;
  waterSuccess: number;
  proteinSuccess: number;
  supplementDays: number;   // days every supplement was taken
  daysElapsed: number;
}

export function getWeeklyStats(): WeeklyStats {
  const db = getDb();
  const now = new Date();
  const weekStart = startOfWeek(now);
  const daysSinceMonday = Math.round((new Date(toDateStr(now) + 'T00:00:00').getTime() - weekStart.getTime()) / 86400000);

  const ws = toDateStr(weekStart);

  const q = (sql: string) => (db.getFirstSync<{ c: number }>(sql, [ws])?.c) ?? 0;
  const supplements = db.getFirstSync<{ c: number }>('SELECT COUNT(*) as c FROM supplements')?.c ?? 0;

  return {
    workouts: q('SELECT COUNT(*) as c FROM daily_logs WHERE log_date>=? AND workout_completed=1'),
    waterSuccess: q('SELECT COUNT(*) as c FROM daily_logs WHERE log_date>=? AND water_goal_reached=1'),
    proteinSuccess: q('SELECT COUNT(*) as c FROM daily_logs WHERE log_date>=? AND protein_goal_reached=1'),
    supplementDays: supplements === 0 ? 0 : q(`
      SELECT COUNT(*) as c FROM (
        SELECT l.log_date FROM supplement_logs l JOIN supplements s ON s.id = l.supplement_id
        WHERE l.log_date>=? GROUP BY l.log_date HAVING COUNT(*) >= (SELECT COUNT(*) FROM supplements)
      )`),
    daysElapsed: daysSinceMonday + 1,
  };
}

/**
 * Calendar days from the first ever daily log to today (inclusive), capped at n: the fair
 * denominator for "N-day consistency" (a skipped day has no row but still counts).
 */
export function getDaysSinceFirstUse(n = 30): number {
  const first = getDb().getFirstSync<{ d: string | null }>('SELECT MIN(log_date) as d FROM daily_logs')?.d;
  if (!first) return 0;
  const days = Math.round((new Date(todayStr() + 'T00:00:00').getTime() - new Date(first + 'T00:00:00').getTime()) / 86400000) + 1;
  return Math.max(1, Math.min(n, days));
}

/** Daily logs for the last n calendar days, today included (days never opened have no row). */
export function getLastNDaysLogs(n = 30): DailyLog[] {
  const start = new Date();
  start.setDate(start.getDate() - (n - 1));
  const s = toDateStr(start);

  return getDb().getAllSync<DailyLog>('SELECT * FROM daily_logs WHERE log_date>=? ORDER BY log_date ASC', [s]);
}

export function resetDatabase(): void {
  const db = getDb();
  // The theme is a phone preference, not app data: it survives a reset
  const darkMode = getSetting('dark_mode', 'false');
  db.execSync(`
    DROP TABLE IF EXISTS daily_logs;
    DROP TABLE IF EXISTS food_log;
    DROP TABLE IF EXISTS water_log;
    DROP TABLE IF EXISTS workout_sessions;
    DROP TABLE IF EXISTS exercise_logs;
    DROP TABLE IF EXISTS personal_records;
    DROP TABLE IF EXISTS pr_history;
    DROP TABLE IF EXISTS weight_history;
    DROP TABLE IF EXISTS muscle_tracker;
    DROP TABLE IF EXISTS streaks;
    DROP TABLE IF EXISTS goals;
    DROP TABLE IF EXISTS workout_plans;
    DROP TABLE IF EXISTS workout_plan_exercises;
    DROP TABLE IF EXISTS settings;
    DROP TABLE IF EXISTS progress_photos;
    DROP TABLE IF EXISTS starred_pr_exercises;
    DROP TABLE IF EXISTS custom_exercises;
    DROP TABLE IF EXISTS pr_entries;
    DROP TABLE IF EXISTS reminders;
    DROP TABLE IF EXISTS supplements;
    DROP TABLE IF EXISTS supplement_logs;
    PRAGMA user_version = 0;
  `);
  // user_version is reset so migrations re-apply on top of the fresh baseline tables
  initializeDatabase();
  setSetting('dark_mode', darkMode);
}

/** Every stored progress photo file, so callers can delete them alongside a reset. */
export function getAllProgressPhotoUris(): string[] {
  return getDb()
    .getAllSync<{ uri: string }>('SELECT uri FROM progress_photos')
    .map(r => r.uri);
}

// ── Progress Photos ────────────────────────────────────────────────────────
export type ProgressPhoto = {
  id: number;
  photo_date: string;
  uri: string;
  created_at: string;
};

export function addProgressPhoto(photo_date: string, uri: string): number {
  const db = getDb();
  const result = db.runSync(
    'INSERT INTO progress_photos (photo_date, uri) VALUES (?, ?)',
    [photo_date, uri]
  );
  return result.lastInsertRowId;
}

export function getProgressPhotos(photo_date: string): ProgressPhoto[] {
  const db = getDb();
  return db.getAllSync<ProgressPhoto>(
    'SELECT * FROM progress_photos WHERE photo_date = ? ORDER BY created_at ASC',
    [photo_date]
  );
}

export function getProgressPhotoDates(): string[] {
  const db = getDb();
  const rows = db.getAllSync<{ photo_date: string }>(
    'SELECT DISTINCT photo_date FROM progress_photos ORDER BY photo_date ASC'
  );
  return rows.map(r => r.photo_date);
}

// ── Backup export ──────────────────────────────────────────────────────────
/** Settings that only make sense on this phone, so they're left out of a backup file. */
export const DEVICE_ONLY_SETTINGS = [
  'install_time', 'step_last_total', 'step_last_read_at', 'step_last_boot_count',
  'steps_battery_asked', 'steps_autostart_tip', 'profile_pic',
];

/** Every row of every app table, plus the schema version, for a backup file. */
export function exportAllTables(): { schemaVersion: number; tables: Record<string, any[]> } {
  const db = getDb();
  const schemaVersion = db.getFirstSync<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0;
  const names = db.getAllSync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).map(r => r.name);
  const tables: Record<string, any[]> = {};
  for (const name of names) {
    let rows = db.getAllSync<any>(`SELECT * FROM "${name}"`);
    if (name === 'settings') rows = rows.filter(r => !DEVICE_ONLY_SETTINGS.includes(r.key));
    tables[name] = rows;
  }
  return { schemaVersion, tables };
}

/** Settings kept from THIS phone when a backup is imported (phone preferences, not data). */
const KEEP_ON_IMPORT = ['dark_mode', 'profile_pic', 'install_time', 'steps_battery_asked', 'steps_autostart_tip'];

/**
 * Replaces ALL app data with a backup's tables, in one transaction (any error = nothing changes).
 *
 * The backup may come from an older app version. So the database is rebuilt at the backup's
 * version (base tables + migrations up to it), the backup's rows go in, and then the remaining
 * migrations run, exactly like an app update would upgrade that data.
 */
export function importAllTables(schemaVersion: number, tables: Record<string, any[]>): void {
  const db = getDb();
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) throw new Error('bad_schema');
  if (schemaVersion > MIGRATIONS.length) throw new Error('newer_schema');

  const kept = db.getAllSync<{ key: string; value: string }>(
    `SELECT key, value FROM settings WHERE key IN (${KEEP_ON_IMPORT.map(() => '?').join(',')})`, KEEP_ON_IMPORT);

  const appTables = () => db.getAllSync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
  ).map(r => r.name);

  db.withTransactionSync(() => {
    for (const t of appTables()) db.execSync(`DROP TABLE IF EXISTS "${t}"`);
    db.execSync('PRAGMA user_version = 0');
    createBaseSchema(db);
    runMigrations(db, schemaVersion, true);
    // Migrations add starter rows; the backup's rows replace them
    for (const t of appTables()) db.execSync(`DELETE FROM "${t}"`);

    const existing = new Set(appTables());
    for (const [table, rows] of Object.entries(tables)) {
      if (!existing.has(table) || !Array.isArray(rows)) continue;
      const cols = new Set(db.getAllSync<{ name: string }>(`PRAGMA table_info("${table}")`).map(c => c.name));
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const keys = Object.keys(row).filter(k => cols.has(k));
        if (!keys.length) continue;
        db.runSync(
          `INSERT OR REPLACE INTO "${table}" (${keys.map(k => `"${k}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`,
          keys.map(k => row[k])
        );
      }
    }

    runMigrations(db, MIGRATIONS.length, true);
    for (const k of kept) db.runSync('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [k.key, k.value]);
  });
  seedDefaults(db); // anything a backup lacks (e.g. no goals row) gets its default
}

/** Points a progress photo row at a new file. */
export function setProgressPhotoUri(id: number, uri: string): void {
  getDb().runSync('UPDATE progress_photos SET uri=? WHERE id=?', [uri, id]);
}

/** Every progress photo row (id + file), e.g. to drop rows whose file is gone after a restore. */
export function getAllProgressPhotoRows(): { id: number; uri: string }[] {
  return getDb().getAllSync<{ id: number; uri: string }>('SELECT id, uri FROM progress_photos');
}

export function deleteProgressPhoto(id: number, uri: string): void {
  const db = getDb();
  db.runSync('DELETE FROM progress_photos WHERE id = ?', [id]);
}

// ── Daily Date-Specific Queries for Workouts & Nutrition Analytics ────────────

export function getWorkoutSessionsForDate(date: string): WorkoutSession[] {
  return getDb().getAllSync<WorkoutSession>(
    'SELECT * FROM workout_sessions WHERE session_date=? ORDER BY id ASC',
    [date]
  );
}

export function getExerciseLogsForDate(date: string): ExerciseLog[] {
  return getDb().getAllSync<ExerciseLog>(
    'SELECT * FROM exercise_logs WHERE session_date=? ORDER BY id ASC',
    [date]
  );
}

export function getWorkoutDates(): string[] {
  const db = getDb();
  const rows = db.getAllSync<{ d: string }>(`
    SELECT DISTINCT session_date as d FROM workout_sessions
    UNION
    SELECT DISTINCT session_date as d FROM exercise_logs
    UNION
    SELECT DISTINCT log_date as d FROM daily_logs WHERE workout_completed = 1
    ORDER BY d ASC
  `);
  return rows.map(r => r.d).filter(Boolean);
}

export function getDailyLogForDate(date: string): DailyLog | null {
  return getDb().getFirstSync<DailyLog>('SELECT * FROM daily_logs WHERE log_date=?', [date]);
}

export interface WaterEntry {
  id: number;
  log_date: string;
  amount_ml: number;
  logged_at: string;
}

export function getWaterLog(logDate?: string): WaterEntry[] {
  const d = logDate || todayStr();
  return getDb().getAllSync<WaterEntry>(
    'SELECT * FROM water_log WHERE log_date=? ORDER BY logged_at ASC',
    [d]
  );
}

export function getNutritionDates(): string[] {
  const db = getDb();
  const rows = db.getAllSync<{ d: string }>(`
    SELECT DISTINCT log_date as d FROM daily_logs
    WHERE protein_intake > 0 OR calorie_intake > 0 OR water_intake > 0
    UNION
    SELECT DISTINCT log_date as d FROM supplement_logs
    UNION
    SELECT DISTINCT log_date as d FROM food_log
    UNION
    SELECT DISTINCT log_date as d FROM water_log
    ORDER BY d ASC
  `);
  return rows.map(r => r.d).filter(Boolean);
}