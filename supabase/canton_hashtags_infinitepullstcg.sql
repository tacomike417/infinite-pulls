-- CANTON HASHTAGS ON EVERY INFINITEPULLSTCG POST (12 Dec 2026, Mike).
-- The shop account's photo posts and Loops end with the Canton tags so local
-- people searching those tags find Jeff. Done in the database, not the app,
-- so every way of posting (the + button, the house-loop uploader, the admin)
-- gets it without anyone remembering. Existing posts were tagged by hand the
-- same day; this covers everything new. A caption that already has the tags
-- is left alone, and a Loop caption is kept under its 500-character limit.

create or replace function public.add_canton_tags()
returns trigger
language plpgsql
as $$
declare
  tags constant text := '#Canton #CantonOH #StarkCounty #HOFCity #CantonOhio';
begin
  if coalesce(new.caption, '') ilike '%#CantonOH%' then
    return new;
  end if;
  if coalesce(new.caption, '') = '' then
    new.caption := tags;
  elsif char_length(new.caption) <= 440 then
    new.caption := new.caption || E'\n\n' || tags;
  end if;
  return new;
end;
$$;

-- The shop account only.
drop trigger if exists canton_tags_photos on public.user_photos;
create trigger canton_tags_photos
  before insert or update of caption on public.user_photos
  for each row
  when (new.user_id = '7b229c0c-12a0-49d8-bfeb-26b55d79236e')
  execute function public.add_canton_tags();

drop trigger if exists canton_tags_loops on public.user_loops;
create trigger canton_tags_loops
  before insert or update of caption on public.user_loops
  for each row
  when (new.user_id = '7b229c0c-12a0-49d8-bfeb-26b55d79236e')
  execute function public.add_canton_tags();

-- house_loops is the shop account's own queue, so every row gets the tags.
drop trigger if exists canton_tags_house_loops on public.house_loops;
create trigger canton_tags_house_loops
  before insert or update of caption on public.house_loops
  for each row
  execute function public.add_canton_tags();
