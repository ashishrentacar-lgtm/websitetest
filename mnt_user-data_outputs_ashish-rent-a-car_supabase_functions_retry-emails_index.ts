// Admin-only: resends emails that are stuck in 'pending' or 'failed' (max 5 attempts). Safe to run repeatedly.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { db, deliver } from '../_shared/email.ts';
Deno.serve(async (req) => {
  const user = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
  const { data: ok } = await user.rpc('is_admin');
  if (!ok) return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 });
  const c = db(); const { data } = await c.from('email_logs').select('*').in('status', ['pending', 'failed']).lt('attempts', 5).limit(25);
  for (const l of data ?? []) await deliver(c, l);
  return new Response(JSON.stringify({ retried: data?.length ?? 0 }), { headers: { 'Content-Type': 'application/json' } });
});
