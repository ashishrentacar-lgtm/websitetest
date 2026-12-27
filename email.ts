import { createClient } from 'npm:@supabase/supabase-js@2';
export const db = () => createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export const rows = (o: Record<string, unknown>) => `<table style="border-collapse:collapse;font-family:Arial,sans-serif">${Object.entries(o).filter(([, v]) => v).map(([k, v]) =>
  `<tr><td style="padding:6px 14px 6px 0;color:#666">${esc(k)}</td><td style="padding:6px 0"><b>${esc(v)}</b></td></tr>`).join('')}</table>`;

// Sends one stored email via Resend. The log id is the Idempotency-Key, so a retry can never double-send.
export async function deliver(c: ReturnType<typeof db>, log: any) {
  let ok = false, id = null, err: string | null = null;
  try {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST',
      headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json', 'Idempotency-Key': log.id },
      body: JSON.stringify({ from: Deno.env.get('EMAIL_FROM'), to: [log.to_email], subject: log.subject, html: log.html }) });
    const j = await r.json().catch(() => ({})); ok = r.ok; id = j.id ?? null; err = ok ? null : String(j.message || r.status).slice(0, 300);
  } catch (e) { err = String(e).slice(0, 300); }
  await c.from('email_logs').update({ status: ok ? 'sent' : 'failed', provider_id: id, error: err, attempts: (log.attempts ?? 0) + 1 }).eq('id', log.id);
}
// Saves the email first, then tries to send. A conflict on (ref_id, template) means it was already queued: skip.
export async function queue(c: ReturnType<typeof db>, row: Record<string, unknown>) {
  const { data } = await c.from('email_logs').upsert(row, { onConflict: 'ref_id,template', ignoreDuplicates: true }).select().maybeSingle();
  if (data) await deliver(c, data);
}
