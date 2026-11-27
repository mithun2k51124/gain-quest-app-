// utils/spokenWorkout.ts — turns what was said or typed into exercises with sets, reps and weight.
// Built for speech: spoken numbers ("twenty five", "two and a half"), Indian English ("3 into 8",
// "3 cross 8"), common mishearings ("bench breast", "dead left", "squad"), several exercises in
// one go ("bench 60 kg 3 by 8 and squats 100 kilo 5 by 5"), and names that are close but not exact.
// Pure (no React / DB), so it can be tested on its own. utils/workoutParser.ts plugs in the catalog.

export interface SpokenExercise {
  exercise: string;      // canonical name when recognised, else the words as said
  known: boolean;        // matched an exercise in the library
  sets: number;
  reps: number;
  weight: number;
  unit: 'kg' | 'lbs';
}

export interface ExerciseIndex {
  /** Exact lookup for any spelling (null if not an exercise). */
  canonical: (name: string) => string | null;
  /** Everyday names worth matching first, e.g. "bench press", "lat pulldown" (any spelling). */
  common: string[];
  /** Every exercise name in the library. */
  all: string[];
}

// ── Numbers ──────────────────────────────────────────────────────────────────
const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

/** "one hundred and twenty five" → "125", "a hundred" → "100". */
function wordsToDigits(s: string): string {
  const words = s.replace(/an? hundred/g, 'one hundred').split(' ');
  const out: string[] = [];
  let i = 0;
  const isNumWord = (w: string) => w in UNITS || w in TENS || w === 'hundred';
  while (i < words.length) {
    const w = words[i];
    if (!isNumWord(w)) { out.push(w); i++; continue; }
    let total = 0, cur = 0;
    while (i < words.length) {
      const x = words[i];
      if (x in UNITS) cur += UNITS[x];
      else if (x in TENS) cur += TENS[x];
      else if (x === 'hundred') cur = (cur || 1) * 100;
      else if (x === 'thousand') { total += (cur || 1) * 1000; cur = 0; }
      else if (x === 'and' && (words[i + 1] in UNITS || words[i + 1] in TENS) && cur >= 100) { /* "hundred and five" */ }
      else break;
      i++;
    }
    out.push(String(total + cur));
  }
  return out.join(' ');
}

// ── Speech clean-up ──────────────────────────────────────────────────────────
// Things speech recognition commonly gets wrong for gym words → what was meant
const MISHEARD: [RegExp, string | ((m: string) => string)][] = [
  [/\bbench (?:breast|pressed|presses|prez|pres)\b/g, 'bench press'],
  [/\bbenchpress\b/g, 'bench press'],
  [/\b(?:dead|dad|bed) (?:left|lift|lifts|lifted)\b/g, 'deadlift'],
  [/\bdeadlifts\b/g, 'deadlift'],
  [/\bsquads?\b|\bsquash\b|\bsquats\b/g, 'squat'],
  [/\b(?:lap|lat|let|lad|lats|latte) ?pull ?downs?\b/g, 'lat pulldown'],
  [/\bpull ?downs?\b/g, 'pulldown'],
  [/\bpush ?downs?\b/g, 'pushdown'],
  [/\b(shoulder|leg|chest|overhead|military|bench) (?:pass|breast|prez|pres|presses)\b/g, '$1 press'],
  [/\b(hammer|bicep|biceps|barbell|dumbbell|preacher|concentration|leg|cable|spider|incline) (?:girls?|curl's|coils?|curve|curves|cool)\b/g, '$1 curl'],
  [/\b(?:try|tri) ?(?:sep|ceps?|seps)\b/g, 'tricep'],
  [/\bbye? ?(?:sep|ceps?|seps)\b/g, 'bicep'],
  [/\bdumb ?bells?\b|\bdumbells?\b/g, 'dumbbell'],
  [/\bbar ?bells?\b/g, 'barbell'],
  [/\b(?:peck|pack|pec) ?(?:deck|deg|dec)\b/g, 'pec deck'],
  [/\bskull ?crushers?\b/g, 'skull crusher'],
  [/\b(?:r ?d ?ls?|rdls)\b/g, 'rdl'],
  [/\bo ?h ?p\b/g, 'ohp'],
  [/\b(?:pull|chin|push|sit|muscle) ?ups?\b/g, m => m.replace(/\s*ups?$/, ' up').replace(/\s+/, ' ')],
  [/\blateral (?:raise|raises|race|races|rays|raised)\b/g, 'lateral raise'],
  [/\bcalf (?:raise|raises|race|races|rays)\b|\bcalves raises?\b/g, 'calf raise'],
  [/\bflys\b|\bflies\b|\bfries\b/g, 'fly'],
  [/\blunges?\b|\blunch(?:es)? (?=\d|with|for|of)/g, 'lunge '],
  [/\bhip thrusts?\b/g, 'hip thrust'],
  [/\bface poles?\b|\bface pulls?\b/g, 'face pull'],
  [/\bplanks?\b/g, 'plank'],
  [/\bcrunch(?:es)?\b/g, 'crunch'],
  [/\bshrugs?\b/g, 'shrug'],
];

const FILLER = new Set([
  'i', 'did', 'done', 'do', 'doing', 'my', 'some', 'the', 'a', 'an', 'of', 'with', 'at', 'for', 'on', 'in',
  'today', 'just', 'then', 'and', 'workout', 'exercise', 'exercises', 'completed', 'finished', 'logged', 'log',
  'please', 'also', 'had', 'got', 'went', 'add', 'record', 'performed', 'set', 'sets', 'rep', 'reps', 'kg', 'lbs',
  'x', 'each', 'per', 'total', 'about', 'around', 'like', 'um', 'uh', 'okay', 'ok', 'so',
  'after', 'that', 'next', 'plus', 'followed', 'by', 'weight', 'weights', 'heavy', 'light', 'times', 'time',
  'it', 'was', 'were', 'is', 'to', 'up', 'till', 'until', 'kilo', 'kilos', 'hey', 'gainquest', 'bodyweight',
]);
// Words that are part of exercise names even though they look like filler ("up" in "pull up")
const NAME_PAIRS = /\b(pull|chin|push|sit|muscle|step|get|wake) up\b/g;

/** Lowercase, spoken numbers → digits, units and "3 by 8" → one form, common mishearings fixed. */
export function normalizeSpeech(text: string): string {
  let s = ` ${text.toLowerCase()} `
    .replace(/[’']/g, '')
    .replace(/(\d),(\d{3})\b/g, '$1$2')             // 1,000
    .replace(/(\d)\.(\d)/g, '$1§$2')               // keep decimals
    .replace(/[^a-z0-9§×*+ ]+/g, ' ')
    .replace(/§/g, '.')
    .replace(/\s+/g, ' ');
  s = wordsToDigits(s.trim());
  s = ` ${s} `
    .replace(/(\d+(?:\.\d+)?) point (\d+)/g, '$1.$2')
    .replace(/(\d+) and a half\b/g, (_m, n) => `${n}.5`)
    .replace(/\b(\d+) (?:half)\b/g, '$1.5')
    // units
    .replace(/(\d)\s*(?:kgs?|kilograms?|kilo ?grams?|kilos?|kegs?|k ?g|kay ?gee)\b/g, '$1 kg')
    .replace(/(\d)\s*(?:lbs?|pounds?|pound)\b/g, '$1 lbs')
    .replace(/\b(?:repetitions?|reps?|raps?|rips?|wraps?|reb|rebs)\b/g, 'reps')
    .replace(/\b(?:sets?|sats?|sex)\b(?=\s*(?:of|\d|and|x|$))/g, 'sets')
    .replace(/(\d+)\s*sets\b/g, '$1 sets')
    // "3 by 8", "3 into 8", "3 cross 8", "3 times 8", "3x8", "3 × 8"
    .replace(/(\d+(?:\.\d+)?)\s*(?:by|into|cross|times|multiplied by|x|×|\*)\s*(\d+(?:\.\d+)?)/g, '$1 x $2')
    .replace(/\bbody ?weight\b/g, 'bodyweight')
    .replace(/\s+/g, ' ');
  for (const [re, to] of MISHEARD) s = s.replace(re, to as any);
  return s.replace(/\s+/g, ' ').trim();
}

// ── Fuzzy name matching ──────────────────────────────────────────────────────
function lev(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return m || n;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}
const wordsClose = (a: string, b: string) => {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  const d = lev(a, b);
  return d <= (Math.max(a.length, b.length) <= 5 ? 1 : 2);
};
const stem = (w: string) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const tokens = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean).map(stem);
// Words in library names that people rarely say ("Barbell Bench Press - Medium Grip")
const QUIET = new Set(['medium', 'grip', 'barbell', 'machine', 'with', 'the', 'and', 'on', 'a', 'to']);

/** How well what was said matches a name, 0..1 (every spoken word should be in the name). */
function similarity(said: string[], name: string[]): number {
  if (!said.length || !name.length) return 0;
  let hit = 0;
  const used = new Set<number>();
  for (const w of said) {
    const j = name.findIndex((x, k) => !used.has(k) && wordsClose(w, x));
    if (j >= 0) { hit++; used.add(j); }
  }
  const missing = name.filter((x, k) => !used.has(k) && !QUIET.has(x)).length;
  return hit / said.length - missing * 0.12;
}

export function createSpokenParser(index: ExerciseIndex) {
  const commonTok = index.common.map(n => ({ n, t: tokens(n) }));
  const allTok = index.all.map(n => ({ n, t: tokens(n) }));
  const resolveCache = new Map<string, string | null>();

  /** Library name for a phrase, or null. */
  function resolve(phrase: string): string | null {
    const p = phrase.trim();
    if (!p) return null;
    if (resolveCache.has(p)) return resolveCache.get(p)!;
    let out: string | null = index.canonical(p);
    if (!out) {
      const said = tokens(p);
      // Best fuzzy match: everyday names first, then the whole library (needs a closer match)
      let best: { n: string; s: number } | null = null;
      for (const { n, t } of commonTok) {
        const s = similarity(said, t);
        if (s >= 0.75 && (!best || s > best.s || (s === best.s && t.length < tokens(best.n).length))) best = { n, s };
      }
      if (!best) {
        for (const { n, t } of allTok) {
          const s = similarity(said, t);
          if (s >= 0.85 && (!best || s > best.s)) best = { n, s };
        }
      }
      // A known name inside a longer phrase ("my usual bench press")
      if (!best && said.length > 1) {
        for (let len = Math.min(4, said.length); len >= 1 && !best; len--) {
          for (let i = 0; i + len <= said.length && !best; i++) {
            const sub = said.slice(i, i + len).join(' ');
            const c = index.canonical(sub);
            if (c && (len > 1 || sub.length > 3)) best = { n: c, s: 1 };
          }
        }
      }
      out = best ? index.canonical(best.n) ?? best.n : null;
    }
    resolveCache.set(p, out);
    return out;
  }

  /** Words that name the exercise, with numbers, units and filler taken out. */
  function nameWords(seg: string): string {
    return seg
      .replace(NAME_PAIRS, '$1_up')
      .split(' ')
      .filter(w => w && !/^\d/.test(w) && !FILLER.has(w))
      .join(' ')
      .replace(/_up\b/g, ' up')
      .trim();
  }

  /** Numbers in one exercise's words → sets, reps, weight. */
  function numbersOf(seg: string, hasName: string) {
    let sets: number | null = null, reps: number | null = null, weight: number | null = null;
    let unit: 'kg' | 'lbs' = 'kg';
    let s = ` ${seg} `;
    const take = (re: RegExp, fn: (m: RegExpMatchArray) => void) => {
      const m = s.match(re);
      if (m) { fn(m); s = s.replace(m[0], ' '); }
    };
    take(/(\d+(?:\.\d+)?) (kg|lbs)\b/, m => { weight = +m[1]; unit = m[2] as any; });
    take(/(\d+) x (\d+) x (\d+(?:\.\d+)?)/, m => { sets = +m[1]; reps = +m[2]; if (weight == null) weight = +m[3]; });
    take(/(\d+) sets (?:of |and |with |for |x )?(\d+)(?: reps)?/, m => { sets = +m[1]; reps = +m[2]; });
    take(/(\d+) reps (?:for |of |in |and |x |times )?(\d+) sets/, m => { reps = +m[1]; sets = +m[2]; });
    take(/(\d+) x (\d+(?:\.\d+)?)/, m => { sets = +m[1]; reps = +m[2]; });
    if (sets == null) take(/(\d+) sets/, m => { sets = +m[1]; });
    if (reps == null) take(/(\d+) reps/, m => { reps = +m[1]; });
    if (weight == null) take(/\b(?:at|with|using|of) (\d+(?:\.\d+)?)\b(?! reps| sets)/, m => { weight = +m[1]; });

    const bare = [...s.matchAll(/\b\d+(?:\.\d+)?\b/g)].map(m => +m[0]);
    if (sets == null && reps == null && weight == null) {
      if (bare.length >= 3) {
        // "bench 60 3 8" or "bench 3 8 60": the big one is the weight
        const big = bare.indexOf(Math.max(...bare));
        weight = bare[big];
        const rest = bare.filter((_, i) => i !== big);
        [sets, reps] = rest;
      } else if (bare.length === 2) {
        const [a, b] = bare;
        if (a > 30 && b <= 30) { weight = a; reps = b; }
        else if (b > 30 && a <= 30) { reps = a; weight = b; }
        else { sets = a; reps = b; }
      } else if (bare.length === 1) {
        reps = bare[0];
      }
    } else {
      for (const n of bare) {
        if (reps == null && n <= 100) reps = n;
        else if (weight == null) weight = n;
        else if (sets == null && n <= 20) sets = n;
      }
    }
    if (/\bbodyweight\b/.test(seg)) weight = 0;
    return { sets: sets ?? 1, reps: reps ?? 0, weight: weight ?? 0, unit, any: sets != null || reps != null || weight != null };
  }

  /** Splits text into one piece per exercise. */
  function pieces(text: string): string[] {
    const rough = text
      .split(/\s*(?:\band then\b|\bthen\b|\bafter that\b|\bfollowed by\b|\bnext\b|\balso\b|\bplus\b|\band\b|[,;]|\.(?!\d))\s*/)
      .map(x => x.trim()).filter(Boolean);
    // Pieces without an exercise name ("and 8 reps") belong to the one before
    const merged: string[] = [];
    for (const p of rough) {
      if (merged.length && !nameWords(p)) merged[merged.length - 1] += ' ' + p;
      else if (merged.length && !/\d|bodyweight/.test(merged[merged.length - 1]) && !resolve(nameWords(merged[merged.length - 1]))) merged[merged.length - 1] += ' ' + p;
      else merged.push(p);
    }
    if (merged.length > 1 && !nameWords(merged[0])) { merged[1] = merged[0] + ' ' + merged[1]; merged.shift(); }
    // Several exercises without separators: "bench 60 kg 3 x 8 squat 100 kg 5 x 5"
    const out: string[] = [];
    for (const p of merged) {
      const ws = p.split(' ');
      const runs: { start: number; end: number }[] = [];
      for (let i = 0; i < ws.length; i++) {
        const isName = !/^\d/.test(ws[i]) && !FILLER.has(ws[i]);
        if (!isName) continue;
        if (runs.length && runs[runs.length - 1].end === i - 1) runs[runs.length - 1].end = i;
        else runs.push({ start: i, end: i });
      }
      const named = runs.filter(r => resolve(ws.slice(r.start, r.end + 1).join(' ')));
      if (named.length < 2) { out.push(p); continue; }
      // Numbers come after the name ("bench 60 kg 3 x 8") unless the text starts with numbers
      const numbersFirst = /^\d/.test(p);
      let cut = 0;
      for (let k = 1; k < named.length; k++) {
        const at = numbersFirst ? named[k - 1].end + 1 : named[k].start;
        out.push(ws.slice(cut, at).join(' '));
        cut = at;
      }
      out.push(ws.slice(cut).join(' '));
    }
    return out.filter(x => x.trim());
  }

  function parse(input: string): SpokenExercise[] {
    const text = normalizeSpeech(input);
    if (!text) return [];
    const result: SpokenExercise[] = [];
    for (const piece of pieces(text)) {
      const words = nameWords(piece);
      if (!words) continue;
      const known = resolve(words);
      const nums = numbersOf(piece, words);
      result.push({
        exercise: known ?? words.replace(/\b\w/g, c => c.toUpperCase()),
        known: !!known,
        sets: Math.max(1, Math.min(20, Math.round(nums.sets))),
        reps: Math.max(0, Math.min(200, Math.round(nums.reps))),
        weight: Math.max(0, Math.min(1000, nums.weight)),
        unit: nums.unit,
      });
    }
    return result;
  }

  /** How sure we are this text is a workout log: higher = more recognised exercises and numbers. */
  function score(input: string): number {
    return parse(input).reduce((n, e) => n + (e.known ? 3 : 0) + (e.reps > 0 ? 1 : 0) + (e.weight > 0 ? 1 : 0), 0);
  }

  return { parse, score, resolve };
}
