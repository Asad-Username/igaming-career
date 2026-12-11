create table public.candidate_resumes (
  user_id uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  draft jsonb not null default '{}'::jsonb,
  constraint candidate_resumes_json_object check (jsonb_typeof(draft) = 'object'),
  constraint candidate_resumes_size check (octet_length(draft::text) <= 65536)
);

alter table public.candidate_resumes enable row level security;
revoke all on public.candidate_resumes from anon, authenticated;
grant select, insert, update, delete on public.candidate_resumes to authenticated;
create policy "Members manage their own drafts" on public.candidate_resumes
  for all to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('candidate-resumes', 'candidate-resumes', false, 5242880, array[
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain'
]);

create policy "Members manage files in their own CV folder" on storage.objects
  for all to authenticated
  using (bucket_id = 'candidate-resumes' and (storage.foldername(name))[1] = (select auth.uid()::text))
  with check (
    bucket_id = 'candidate-resumes'
    and name in (
      (select auth.uid()::text) || '/resume.pdf',
      (select auth.uid()::text) || '/resume.docx',
      (select auth.uid()::text) || '/resume.txt'
    )
  );

create schema if not exists career_internal;
revoke all on schema career_internal from public, anon, authenticated;

create table career_internal.ai_usage (
  scope text primary key,
  day date not null,
  count integer not null check (count > 0)
);

create function public.consume_career_ai_quota(candidate_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  utc_day date := (current_timestamp at time zone 'UTC')::date;
begin
  if candidate_id is null then
    return false;
  end if;

  -- The nested block rolls back both increments when either limit is exceeded.
  begin
    insert into career_internal.ai_usage as meter (scope, day, count)
    values (candidate_id::text, utc_day, 1)
    on conflict (scope) do update
      set day = excluded.day, count = case when meter.day = excluded.day then meter.count + 1 else 1 end
      where meter.day < excluded.day or meter.count < 5;
    if not found then
      return false;
    end if;

    insert into career_internal.ai_usage as meter (scope, day, count)
    values ('global', utc_day, 1)
    on conflict (scope) do update
      set day = excluded.day, count = case when meter.day = excluded.day then meter.count + 1 else 1 end
      where meter.day < excluded.day or meter.count < 100;
    if not found then
      raise sqlstate 'P4001';
    end if;
  exception when sqlstate 'P4001' then
    return false;
  end;
  return true;
end;
$$;

revoke execute on function public.consume_career_ai_quota(uuid) from public, anon, authenticated;
grant execute on function public.consume_career_ai_quota(uuid) to service_role;
