create or replace function public.reopen_confirmed_rewrite(p_stage_id uuid)
returns void language plpgsql security definer set search_path=public as $$
declare t public.tasks; s public.stages;
begin
  select * into t from public.tasks where id=(select task_id from public.stages where id=p_stage_id)
    and owner=auth.uid() for update;
  if t.id is null then raise exception '无权操作该任务'; end if;
  perform 1 from public.stages where task_id=t.id order by seq for update;
  select * into s from public.stages where id=p_stage_id and kind='rewrite' and status='done';
  if s.id is null then raise exception '当前文稿不能返回修改'; end if;
  if exists(select 1 from public.stages where task_id=t.id and status='processing') then
    raise exception '任务正在处理，请结束后再修改文稿';
  end if;
  if exists(select 1 from public.image_replacement_requests where task_id=t.id and status='processing' and invalidated_at is null) then
    raise exception '画面正在替换，请结束后再修改';
  end if;
  update public.stages set status='needs_review',error=null where id=s.id;
  update public.stages set status='pending',error=null,output_ref=null,
    params=params-'external_id'-'external_job'-'subtitle_path'
    where task_id=t.id and kind='tts';
  update public.tasks set status='needs_review' where id=t.id;
  update public.stages set status='pending',error=null,output_ref=null,
    params=params-'external_visual_text'-'image_provider_jobs'
    where task_id=t.id and kind in ('image','book','render');
end $$;
revoke execute on function public.reopen_confirmed_rewrite(uuid) from public;
grant execute on function public.reopen_confirmed_rewrite(uuid) to authenticated;
