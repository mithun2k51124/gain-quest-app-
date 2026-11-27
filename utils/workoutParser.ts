// utils/workoutParser.ts
// Natural language → structured workout log parser
import { EXERCISE_LIBRARY } from '../constants/theme';
import { catalogName, EXERCISE_CATALOG } from '../constants/exerciseCatalog';
import { LEGACY_EXERCISE_NAMES } from '../constants/legacyExerciseNames';
import { EXERCISE_ALIASES, normalizeExerciseName } from './exerciseNames';
import { createSpokenParser } from './spokenWorkout';

export interface ParsedExercise {
  exercise: string;
  muscleGroup: string;
  sets: number;
  reps: number;
  weight: number;
  unit: 'kg' | 'lbs';
}

export interface ParseResult {
  exercises: ParsedExercise[];
  raw: string;
  confidence: 'high' | 'medium' | 'low';
  error?: string;
}

// Flat map: exercise name (lowercase) → muscle group
const EXERCISE_MAP: Record<string, string> = {};
for (const [muscle, exercises] of Object.entries(EXERCISE_LIBRARY)) {
  for (const ex of exercises) {
    EXERCISE_MAP[ex.toLowerCase()] = muscle;
  }
}

// Aliases for common spoken variations
const ALIASES: Record<string, string> = {
  'bench':            'Bench Press',
  'bp':               'Bench Press',
  'incline bench':    'Incline Bench Press',
  'decline bench':    'Decline Bench Press',
  'squat':            'Squat',
  'squats':           'Squat',
  'deadlift':         'Deadlift',
  'deadlifts':        'Deadlift',
  'dl':               'Deadlift',
  'ohp':              'Overhead Press',
  'overhead press':   'Overhead Press',
  'shoulder press':   'Overhead Press',
  'pullup':           'Pull Up',
  'pull up':          'Pull Up',
  'pull-up':          'Pull Up',
  'pullups':          'Pull Up',
  'chinup':           'Chin Up',
  'chin up':          'Chin Up',
  'row':              'Bent Over Row',
  'barbell row':      'Bent Over Row',
  'bent over row':    'Bent Over Row',
  'lat pulldown':     'Lat Pulldown',
  'cable row':        'Seated Cable Row',
  'curl':             'Barbell Curl',
  'curls':            'Barbell Curl',
  'barbell curl':     'Barbell Curl',
  'dumbbell curl':    'Dumbbell Curl',
  'hammer curl':      'Hammer Curl',
  'hammer curls':     'Hammer Curl',
  'tricep pushdown':  'Tricep Pushdown',
  'pushdown':         'Tricep Pushdown',
  'skull crusher':    'Skull Crusher',
  'skull crushers':   'Skull Crusher',
  'dip':              'Tricep Dip',
  'dips':             'Tricep Dip',
  'chest dip':        'Chest Dip',
  'leg press':        'Leg Press',
  'rdl':              'Romanian Deadlift',
  'romanian deadlift':'Romanian Deadlift',
  'lunges':           'Lunges',
  'lunge':            'Lunges',
  'leg curl':         'Leg Curl',
  'leg extension':    'Leg Extension',
  'calf raise':       'Calf Raise',
  'calf raises':      'Calf Raise',
  'plank':            'Plank',
  'crunch':           'Crunch',
  'crunches':         'Crunch',
  'lateral raise':    'Lateral Raise',
  'lateral raises':   'Lateral Raise',
  'lat raise':        'Lateral Raise',
  'shrug':            'Shrugs',
  'shrugs':           'Shrugs',
  'muscle up':        'Muscle Up',
  'muscle ups':       'Muscle Up',
  'face pull':        'Face Pull',
  'face pulls':       'Face Pull',
  'fly':              'Dumbbell Fly',
  'flies':            'Dumbbell Fly',
  'flyes':            'Dumbbell Fly',
  'chest fly':        'Dumbbell Fly',
  'push up':          'Push Up',
  'push ups':         'Push Up',
  'pushup':           'Push Up',
  'pushups':          'Push Up',
  'ab wheel':         'Ab Wheel Rollout',
  'leg raise':        'Leg Raise',
  'leg raises':       'Leg Raise',
  'russian twist':    'Russian Twist',
  'russian twists':   'Russian Twist',
  'farmers walk':     "Farmer's Walk",
  "farmer's walk":    "Farmer's Walk",
  'arnold press':     'Arnold Press',
  'front squat':      'Front Squat',
  'bulgarian':        'Bulgarian Split Squat',
  'bulgarian split squat': 'Bulgarian Split Squat',
  'hack squat':       'Hack Squat',
  'close grip':       'Close Grip Bench Press',
  'close grip bench': 'Close Grip Bench Press',
  'cable crossover':  'Cable Crossover',
  'pec deck':         'Pec Deck',
  'preacher curl':    'Preacher Curl',
  'spider curl':      'Spider Curl',
  'incline curl':     'Incline Dumbbell Curl',
  'concentration curl':'Concentration Curl',
  'upright row':      'Upright Row',
  'rear delt fly':    'Rear Delt Fly',
  'overhead extension':'Overhead Tricep Extension',
};

function resolveExercise(raw: string): { name: string; muscle: string } | null {
  const lower = raw.trim().toLowerCase();

  const resolved = (name: string) => {
    const n = catalogName(name) ?? name;
    return { name: n, muscle: EXERCISE_MAP[n.toLowerCase()] || 'Other' };
  };

  // Any spelling of a catalog exercise ("Lateral Raises", "triceps push-down", "Bench Press") → its catalog name
  if (catalogName(raw)) return resolved(raw);

  // Spoken shortcuts ("bench", "rdl", "ohp")
  if (ALIASES[lower]) return resolved(ALIASES[lower]);
  for (const [alias, name] of Object.entries(ALIASES)) {
    if (lower.includes(alias)) return resolved(name);
  }

  // The longest catalog name contained in the text ("did barbell hip thrust 100kg")
  let best = '';
  for (const ex of Object.keys(EXERCISE_MAP)) {
    if (ex.length > best.length && ex.includes(' ') && lower.includes(ex)) best = ex;
  }
  if (best) {
    const name = Object.values(EXERCISE_LIBRARY).flat().find(e => e.toLowerCase() === best) ?? raw;
    return { name, muscle: EXERCISE_MAP[best] };
  }

  // Fall back to the raw text, capitalized, muscle = Other
  return {
    name: raw.trim().replace(/\b\w/g, c => c.toUpperCase()),
    muscle: 'Other',
  };
}

// ── Speech-friendly parsing (utils/spokenWorkout.ts) with the app's exercise library ──
const SHORTCUTS: Record<string, string> = {};
for (const [k, v] of Object.entries(ALIASES)) SHORTCUTS[normalizeExerciseName(k)] = v;

const spoken = createSpokenParser({
  canonical: (n: string) => {
    const direct = catalogName(n);
    if (direct) return direct;
    const viaShortcut = SHORTCUTS[normalizeExerciseName(n)];
    return viaShortcut ? catalogName(viaShortcut) ?? null : null;
  },
  common: [...Object.keys(LEGACY_EXERCISE_NAMES), ...Object.keys(EXERCISE_ALIASES), ...Object.keys(ALIASES)],
  all: EXERCISE_CATALOG.map(e => e.name),
});

/** How much a text looks like a workout log (used to pick the best of what speech heard). */
export const workoutScore = (text: string) => spoken.score(text);

export function parseWorkoutText(input: string): ParseResult {
  const raw = input.trim();
  if (!raw) return { exercises: [], raw, confidence: 'low', error: 'No input provided' };

  const found = spoken.parse(raw);
  const exercises: ParsedExercise[] = found.map(e => ({
    exercise: e.known ? e.exercise : resolveExercise(e.exercise)?.name ?? e.exercise,
    muscleGroup: e.known ? (EXERCISE_MAP[e.exercise.toLowerCase()] || 'Other') : (resolveExercise(e.exercise)?.muscle ?? 'Other'),
    sets: e.sets,
    reps: e.reps,
    weight: e.weight,
    unit: e.unit,
  }));

  if (exercises.length === 0) {
    return { exercises: [], raw, confidence: 'low', error: 'Could not parse any exercises. Try: "bench press 60 kg 3 by 8"' };
  }
  const allKnown = found.every(e => e.known);
  const confidence = allKnown && exercises.every(e => e.reps > 0) ? 'high' : found.some(e => e.known) ? 'medium' : 'low';
  return { exercises, raw, confidence };
}
