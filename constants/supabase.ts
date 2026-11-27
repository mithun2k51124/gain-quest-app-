// constants/supabase.ts — where the Friends & Leaderboard server lives.
//
// Both values are PUBLIC by design (they ship inside the app). What protects the data is the
// Row-Level Security in supabase/schema.sql, not keeping these secret.
// NEVER put the "secret" / service_role key in the app.
export const SUPABASE_URL = 'https://xsjvzrotbrjtanbjqmom.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_JFB_1q2cp_-2nvjxP5_TTg_wpTOlaNf';

// Google sign-in: the WEB client ID from Google Cloud (project gainquest-513617).
// Google puts it in the ID token, and Supabase checks it. Public, not a secret.
export const GOOGLE_WEB_CLIENT_ID = '235388131299-5tf8lkmvm8nfu23meth565hcen5gk81r.apps.googleusercontent.com';
