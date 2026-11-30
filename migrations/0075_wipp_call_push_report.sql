-- What happened when the server rang a phone for this call (answer of Apple / Google for each
-- address, fallback notification): explains a call that « sonne dans le vide ».
alter table public.wipp_call_invites add column if not exists push_report text;
