# Ashish Rent A Car – backend setup (Phases 3–4)

This folder holds the database and email backend. The React frontend and admin dashboard come in the next phases.
Prices stay "Price on request". Bookings are never auto-confirmed.

## 1. Supabase
1. Create a project at supabase.com (create a separate one for testing and one for production).
2. SQL Editor: paste and run `supabase/migrations/0001_schema.sql`.
3. Authentication > Users > Add user (your email + strong password). Disable public sign-ups under Authentication > Providers > Email.
4. Copy that user's UUID and run: `insert into user_roles (user_id, role) values ('UUID', 'admin');`

## 2. Resend
1. Create an account, add your domain, and add the DNS records Resend shows at GoDaddy (DNS settings).
2. Wait until the domain shows "Verified", then create an API key.

## 3. Deploy the functions (install the Supabase CLI first)
```
supabase login && supabase link --project-ref YOUR-REF
supabase secrets set RESEND_API_KEY=... EMAIL_FROM="Ashish Rent A Car <bookings@yourdomain.com>" COMPANY_EMAIL=... ALLOWED_ORIGIN=https://yourdomain.com RATE_SALT=...
supabase functions deploy submit-enquiry --no-verify-jwt   # public form endpoint; validates and rate-limits itself
supabase functions deploy retry-emails                      # admin only (checks login + role)
```

## 4. Vercel + GitHub + GoDaddy (when the frontend is added)
Push to GitHub, import the repo in Vercel, add the `VITE_*` variables, deploy. In Vercel > Domains add your domain and copy the exact DNS records
it shows into GoDaddy > DNS. Every push makes a preview; "Promote"/"Rollback" in Vercel controls production. Deploys never touch the database.

## 5. Backups
Check your Supabase plan for automatic daily backups. If you are on a plan without them, run `pg_dump` weekly and store the file safely.

## How reliability works
- The booking is saved first; email is attempted after. If Resend fails, the booking stays and `email_logs` shows `failed` with the error.
- The form sends a random `request_key`, so a double-click or retry returns the same reference and never creates a second booking.
- `email_logs` is unique per (record, template), and Resend gets an Idempotency-Key, so an email can't be sent twice.
- Admin "Retry failed emails" calls `retry-emails` (max 5 attempts each).
