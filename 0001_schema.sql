-- Ashish Rent A Car: schema + Row Level Security. Run once in Supabase SQL editor (or `supabase db push`).
create extension if not exists pgcrypto;

create table user_roles (user_id uuid primary key references auth.users(id) on delete cascade, role text not null check (role in ('admin','staff')), created_at timestamptz default now());
create table profiles (id uuid primary key references auth.users(id) on delete cascade, full_name text, created_at timestamptz default now());
create function is_admin() returns boolean language sql stable security definer set search_path=public as
$$ select exists(select 1 from user_roles where user_id=auth.uid()) $$;

create function touch() returns trigger language plpgsql as $$ begin new.updated_at=now(); return new; end $$;
create sequence booking_seq;
create function new_reference() returns text language sql as
$$ select 'AR-'||to_char(now() at time zone 'Asia/Kolkata','YYMM')||'-'||lpad(nextval('booking_seq')::text,5,'0') $$;

create table site_settings (key text primary key, value jsonb not null, updated_at timestamptz default now());
create table vehicles (id uuid primary key default gen_random_uuid(), name text not null, category text not null check (category in ('Sedan','SUV','Van')),
  image_url text, seats int not null check (seats between 1 and 60), luggage text, features text[] default '{}', is_active boolean default true, sort_order int default 0,
  created_at timestamptz default now(), updated_at timestamptz default now());
create table destinations (id uuid primary key default gen_random_uuid(), name text not null, note text, image_url text, is_active boolean default true, sort_order int default 0,
  created_at timestamptz default now(), updated_at timestamptz default now());
create table tour_packages (id uuid primary key default gen_random_uuid(), title text not null, destination text, description text, duration text, image_url text, vehicle_info text,
  price_text text default 'Price on request', is_published boolean default false, sort_order int default 0, created_at timestamptz default now(), updated_at timestamptz default now());

create table bookings (id uuid primary key default gen_random_uuid(), reference text unique not null default new_reference(), request_key uuid unique not null,
  customer_name text not null, phone text not null, email text, trip_type text not null check (trip_type in ('one-way','round-trip','airport','hourly','tour')),
  pickup text not null, destination text, travel_date date not null, travel_time time not null, return_date date, passengers int not null check (passengers between 1 and 60),
  vehicle_pref text, message text, package_id uuid references tour_packages(id) on delete set null,
  status text not null default 'Pending' check (status in ('Pending','Contacted','Quotation Sent','Confirmed','Cancelled','Completed')),
  quoted_fare numeric(10,2), created_at timestamptz default now(), updated_at timestamptz default now());
create index on bookings (status, created_at desc); create index on bookings (travel_date); create index on bookings (phone);
create table contact_enquiries (id uuid primary key default gen_random_uuid(), request_key uuid unique not null, name text not null, phone text not null, email text, message text not null,
  handled boolean default false, created_at timestamptz default now(), updated_at timestamptz default now());
create table booking_notes (id uuid primary key default gen_random_uuid(), booking_id uuid not null references bookings(id) on delete restrict, author uuid references auth.users(id),
  kind text not null default 'note' check (kind in ('note','contact')), note text not null, created_at timestamptz default now());
create table booking_status_history (id uuid primary key default gen_random_uuid(), booking_id uuid not null references bookings(id) on delete restrict,
  old_status text, new_status text, changed_by uuid, created_at timestamptz default now());
create table email_logs (id uuid primary key default gen_random_uuid(), ref_type text not null, ref_id uuid not null, template text not null, to_email text not null, subject text not null, html text not null,
  status text not null default 'pending' check (status in ('pending','sent','failed')), provider_id text, error text, attempts int default 0,
  created_at timestamptz default now(), updated_at timestamptz default now(), unique (ref_id, template));
create table rate_limits (id bigserial primary key, ip_hash text not null, created_at timestamptz default now()); create index on rate_limits (ip_hash, created_at);

create function log_status() returns trigger language plpgsql security definer set search_path=public as
$$ begin if new.status is distinct from old.status then insert into booking_status_history(booking_id,old_status,new_status,changed_by) values (new.id,old.status,new.status,auth.uid()); end if; return new; end $$;
create trigger t_status after update on bookings for each row execute function log_status();
do $$ declare t text; begin foreach t in array array['vehicles','destinations','tour_packages','bookings','contact_enquiries','email_logs'] loop
  execute format('create trigger t_touch before update on %I for each row execute function touch()',t); end loop; end $$;

-- RLS: public can only READ active site content. Bookings/enquiries/logs are never readable by the public.
-- Customer submissions go through the submit-enquiry Edge Function (service role), not direct table access.
do $$ declare t text; begin foreach t in array array['user_roles','profiles','site_settings','vehicles','destinations','tour_packages','bookings','contact_enquiries','booking_notes','booking_status_history','email_logs','rate_limits'] loop
  execute format('alter table %I enable row level security',t); end loop; end $$;
create policy pub_vehicles on vehicles for select using (is_active);
create policy pub_dest on destinations for select using (is_active);
create policy pub_pkg on tour_packages for select using (is_published);
create policy pub_settings on site_settings for select using (true);
create policy adm_vehicles on vehicles for all using (is_admin()) with check (is_admin());
create policy adm_dest on destinations for all using (is_admin()) with check (is_admin());
create policy adm_pkg on tour_packages for all using (is_admin()) with check (is_admin());
create policy adm_settings on site_settings for all using (is_admin()) with check (is_admin());
create policy adm_bookings_r on bookings for select using (is_admin());
create policy adm_bookings_u on bookings for update using (is_admin()) with check (is_admin());   -- no delete policy: bookings are never deleted
create policy adm_contact_r on contact_enquiries for select using (is_admin());
create policy adm_contact_u on contact_enquiries for update using (is_admin()) with check (is_admin());
create policy adm_notes_r on booking_notes for select using (is_admin());
create policy adm_notes_i on booking_notes for insert with check (is_admin() and author=auth.uid());
create policy adm_hist_r on booking_status_history for select using (is_admin());
create policy adm_email_r on email_logs for select using (is_admin());
create policy own_profile on profiles for select using (id=auth.uid() or is_admin());
create policy own_role on user_roles for select using (user_id=auth.uid());

insert into storage.buckets (id,name,public) values ('site-images','site-images',true) on conflict do nothing;
create policy img_read on storage.objects for select using (bucket_id='site-images');
create policy img_write on storage.objects for insert with check (bucket_id='site-images' and is_admin());
create policy img_upd on storage.objects for update using (bucket_id='site-images' and is_admin());
create policy img_del on storage.objects for delete using (bucket_id='site-images' and is_admin());

-- Starting content (edit later from the admin dashboard)
insert into site_settings values ('company','{"name":"Ashish Rent A Car","tagline":"Chauffeur-driven luxury and family cars in Dadar, Mumbai. Open 24x7.","email":"reservations@ashishrentacar.com","phones":["+91 9920466606","+91 9987325097","+91 9769690900"],"whatsapp":"919920466606","address":"Dadar, Mumbai","social":{}}');
insert into vehicles (name,category,seats,luggage,features,sort_order) values
('New Mercedes E Class','Sedan',4,'3 bags','{Luxury,Chauffeur}',1),('BMW 5 Series','Sedan',4,'3 bags','{Luxury,Chauffeur}',2),('New Kia Carnival','Van',7,'5 bags','{Premium MPV,Chauffeur}',3),
('New Audi Q7','SUV',6,'4 bags','{Luxury,Chauffeur}',4),('New Camry Hybrid','Sedan',4,'3 bags','{Hybrid,Chauffeur}',5),('New Fortuner','SUV',6,'4 bags','{Spacious,Chauffeur}',6),
('New Hycross Hybrid','Van',7,'4 bags','{Hybrid,Chauffeur}',7),('New Innova Crysta','Van',7,'4 bags','{Family favourite,Chauffeur}',8),('Kia Carens','SUV',6,'3 bags','{Family,Chauffeur}',9),
('Toyota Corolla Altis','Sedan',4,'3 bags','{Comfort,Chauffeur}',10),('Honda City','Sedan',4,'2 bags','{City rides,Chauffeur}',11);
insert into destinations (name,note,sort_order) values ('Mumbai Airport','Terminal 1 and 2 pickups and drops.',1),('Pune','Comfortable expressway drive, about 3 hours.',2),('Lonavala','A weekend getaway in the hills.',3),
('Alibaug','Coastal escape via road or ferry pickup.',4),('Nashik','Vineyards and temples.',5),('Shirdi','Pilgrimage trips, one day or overnight.',6);

-- After creating your admin user in Supabase Auth, run:
--   insert into user_roles (user_id, role) values ('<your-auth-user-uuid>', 'admin');
