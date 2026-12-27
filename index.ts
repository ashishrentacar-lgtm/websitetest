// Public endpoint: validates, rate-limits, saves, then emails. Booking is saved BEFORE any email attempt.
import { db, esc, rows, queue } from '../_shared/email.ts';
const origins = (Deno.env.get('ALLOWED_ORIGIN') ?? '').split(',').map((s) => s.trim());
const cors = (req: Request) => ({ 'Access-Control-Allow-Origin': origins.includes(req.headers.get('origin') ?? '') ? req.headers.get('origin')! : origins[0] ?? '',
  'Access-Control-Allow-Headers': 'content-type', 'Vary': 'Origin' });
const reply = (req: Request, code: number, o: unknown) => new Response(JSON.stringify(o), { status: code, headers: { ...cors(req), 'Content-Type': 'application/json' } });
const s = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRIPS = ['one-way', 'round-trip', 'airport', 'hourly', 'tour'];
const sha = async (t: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, '0')).join('');

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors(req) });
  if (req.method !== 'POST') return reply(req, 405, { error: 'Method not allowed' });
  const c = db();
  let b: any; try { b = await req.json(); } catch { return reply(req, 400, { error: 'Invalid request' }); }
  if (b.website) return reply(req, 200, { ok: true });                       // honeypot: bots fill this hidden field
  if (!UUID.test(b.request_key ?? '')) return reply(req, 400, { error: 'Invalid request' });

  const ip = await sha((req.headers.get('x-forwarded-for') ?? 'x').split(',')[0] + Deno.env.get('RATE_SALT'));
  const { count } = await c.from('rate_limits').select('*', { count: 'exact', head: true }).eq('ip_hash', ip).gte('created_at', new Date(Date.now() - 3600e3).toISOString());
  if ((count ?? 0) >= 8) return reply(req, 429, { error: 'Too many requests. Please call us instead.' });
  await c.from('rate_limits').insert({ ip_hash: ip });

  const name = s(b.name, 80), phone = s(b.phone, 20).replace(/[\s-]/g, ''), email = s(b.email, 120), message = s(b.message, 1000);
  const errors: Record<string, string> = {};
  if (name.length < 2) errors.name = 'Enter your full name.';
  if (!/^\+?\d{10,13}$/.test(phone)) errors.phone = 'Enter a valid mobile number.';
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errors.email = 'Enter a valid email address.';
  const company = Deno.env.get('COMPANY_EMAIL')!, from = Deno.env.get('EMAIL_FROM')!;
  const now = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

  if (b.type === 'contact') {
    if (message.length < 3) errors.message = 'Enter your message.';
    if (Object.keys(errors).length) return reply(req, 422, { errors });
    let { data, error } = await c.from('contact_enquiries').insert({ request_key: b.request_key, name, phone, email: email || null, message }).select().single();
    if (error?.code === '23505') ({ data } = await c.from('contact_enquiries').select().eq('request_key', b.request_key).single());   // duplicate submit: reuse
    else if (error) return reply(req, 500, { error: 'Could not save. Please call us.' });
    await queue(c, { ref_type: 'contact', ref_id: data.id, template: 'company', to_email: company, subject: `New Contact Enquiry – ${name}`,
      html: `<h2>New contact enquiry</h2>${rows({ Name: name, Mobile: phone, Email: email, Message: message, Submitted: now })}` });
    return reply(req, 200, { ok: true });
  }

  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const trip = s(b.trip_type, 20), date = s(b.travel_date, 10), time = s(b.travel_time, 5), ret = s(b.return_date, 10), pax = Number(b.passengers);
  const pickup = s(b.pickup, 160), dest = s(b.destination, 160);
  if (!TRIPS.includes(trip)) errors.trip_type = 'Choose a trip type.';
  if (pickup.length < 3) errors.pickup = 'Enter a pickup location.';
  if (trip !== 'hourly' && dest.length < 3) errors.destination = 'Enter a destination.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today) errors.travel_date = 'Choose today or a future date.';
  if (!/^\d{2}:\d{2}$/.test(time)) errors.travel_time = 'Choose a time.';
  if (trip === 'round-trip' && (!/^\d{4}-\d{2}-\d{2}$/.test(ret) || ret < date)) errors.return_date = 'Return must be on or after pickup.';
  if (!Number.isInteger(pax) || pax < 1 || pax > 60) errors.passengers = 'Enter 1 to 60 passengers.';
  let pkg: any = null;
  if (UUID.test(b.package_id ?? '')) { ({ data: pkg } = await c.from('tour_packages').select('id,title').eq('id', b.package_id).eq('is_published', true).maybeSingle()); if (!pkg) errors.package_id = 'Package not available.'; }
  if (Object.keys(errors).length) return reply(req, 422, { errors });

  let { data: bk, error } = await c.from('bookings').insert({ request_key: b.request_key, customer_name: name, phone, email: email || null, trip_type: trip, pickup, destination: dest || null,
    travel_date: date, travel_time: time, return_date: trip === 'round-trip' ? ret : null, passengers: pax, vehicle_pref: s(b.vehicle_pref, 80) || null, message: message || null, package_id: pkg?.id ?? null }).select().single();
  if (error?.code === '23505') ({ data: bk } = await c.from('bookings').select().eq('request_key', b.request_key).single());   // duplicate submit: same reference, no second record
  else if (error) return reply(req, 500, { error: 'Could not save your request. Please call us.' });

  const d = { Reference: bk.reference, Name: name, Mobile: phone, Email: email, 'Trip type': trip, Package: pkg?.title, Pickup: pickup, Destination: dest, 'Travel date': date, 'Travel time': time,
    'Return date': bk.return_date, Passengers: pax, 'Preferred vehicle': bk.vehicle_pref, Message: message, Submitted: now };
  await queue(c, { ref_type: 'booking', ref_id: bk.id, template: 'company', to_email: company, subject: `${pkg ? 'New Tour Package Enquiry' : 'New Cab Booking Request'} – ${bk.reference}`, html: `<h2>${pkg ? 'Tour package enquiry' : 'New cab booking request'}</h2>${rows(d)}` });
  if (email) await queue(c, { ref_type: 'booking', ref_id: bk.id, template: 'customer', to_email: email, subject: `We received your request – ${bk.reference}`,
    html: `<p>Hello ${esc(name)},</p><p>Thank you! Your booking request has been received. <b>It is not yet confirmed.</b> Our team will contact you shortly to confirm availability and pricing.</p><p>Your reference: <b>${esc(bk.reference)}</b></p>${rows({ Pickup: pickup, Destination: dest, Date: date, Time: time, Passengers: pax })}<p>Ashish Rent A Car</p>` });
  return reply(req, 200, { ok: true, reference: bk.reference });
});
