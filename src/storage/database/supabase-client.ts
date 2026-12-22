import { createClient, SupabaseClient } from "@supabase/supabase-js";

interface SupabaseCredentials {
  url: string;
  anonKey: string;
}

function getSupabaseCredentials(): SupabaseCredentials {
  const url = process.env.COZE_SUPABASE_URL;
  const anonKey = process.env.COZE_SUPABASE_ANON_KEY;
  if (!url) throw new Error("COZE_SUPABASE_URL is not set");
  if (!anonKey) throw new Error("COZE_SUPABASE_ANON_KEY is not set");
  return { url, anonKey };
}

/**
 * Supabase is an identity provider for DataBridge, not the migration target.
 * This client never escalates to a service-role key.
 */
function getSupabaseClient(token?: string): SupabaseClient {
  const { url, anonKey } = getSupabaseCredentials();
  return createClient(url, anonKey, {
    global: token
      ? { headers: { Authorization: `Bearer ${token}` } }
      : undefined,
    db: { timeout: 60000 },
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

export {
  getSupabaseCredentials,
  getSupabaseClient,
};
