-- Small key/value settings changed from the admin panel without a new release.
-- First use: « app_icon » = {"icon": "<key>", "until": "<ISO date or null>"} — the event icon the apps
-- put on the home screen (Noël, Saint-Valentin, …); after « until », back to the normal icon.
create table if not exists public.wipp_app_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);
