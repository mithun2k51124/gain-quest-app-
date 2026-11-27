// utils/supabase.ts — the connection to the Friends & Leaderboard server.
// Only the Account / Friends features use it; the rest of the app stays fully offline.
import 'react-native-url-polyfill/auto';
import { AppState } from 'react-native';
import { createClient } from '@supabase/supabase-js';
import SessionStorage from 'expo-sqlite/kv-store';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from '../constants/supabase';

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storage: SessionStorage,   // keeps you signed in between app starts
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

// Only refresh the sign-in while the app is on screen (saves battery and data)
AppState.addEventListener('change', s => {
  if (s === 'active') supabase.auth.startAutoRefresh();
  else supabase.auth.stopAutoRefresh();
});
