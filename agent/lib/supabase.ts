import { createClient, SupabaseClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_ANON_KEY;

if (!url || !key) {
  throw new Error('SUPABASE_URL and SUPABASE_ANON_KEY must be set');
}

export const supabase: SupabaseClient = createClient(url, key, {
  auth: {
    persistSession: false,             // server-side: no session persistence
    autoRefreshToken: false,
  },
});
