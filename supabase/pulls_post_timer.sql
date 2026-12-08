-- PULLS-POST TIMER (7 Dec 2026). Already applied -- kept here as the record.
-- Moves the Infinite Pulls Instagram/Facebook auto-poster off Mike's computer.
-- Wakes the pulls-post function every hour at :15. The function itself only
-- posts in the 12 PM and 7 PM New York hours, once each (so daylight saving
-- never moves it).
select cron.schedule(
  'infinite-pulls-social-post',
  '15 * * * *',
  $$ select net.http_post(
       url := 'https://rrkyvcouxdmurwdyuugv.functions.supabase.co/pulls-post',
       headers := '{"Content-Type":"application/json"}'::jsonb,
       body := '{}'::jsonb,
       timeout_milliseconds := 120000); $$
);
-- To switch it off:  select cron.unschedule('infinite-pulls-social-post');
-- To test without posting: call .../pulls-post?check=1
