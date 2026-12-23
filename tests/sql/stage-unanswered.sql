-- Only the three randomly named fixture conversations may be changed.
-- Hold a consistent baseline even if another session receives messages.
begin isolation level repeatable read;
set local role service_role;
set local time zone 'UTC';

do $test$
declare
  before_board jsonb := public.bormex_stage_board();
  rev integer := (before_board->>'revision')::integer;
  home text := before_board->>'defaultStageId';
  destination text;
  wa_stage text := home;
  marker text := 'stageqa' || replace(gen_random_uuid()::text, '-', '');
  wa text := marker || '-wa';
  ms text := marker || '-ms';
  ig text := marker || '-ig';
  base_time timestamptz := date_trunc('second',now()) - interval '1 minute';
  iso text := 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
  step text;
  wa_pending integer;
  ms_pending integer;
  board jsonb;
  moved jsonb;
  chats jsonb;
  expected record;
  contact_path text[];
  pending_path text[];
begin
  if home is null or rev is null or not (before_board ?& array['counts','countsByChannel','unanswered','unansweredByChannel']) then
    raise exception 'Missing board metadata or counters';
  end if;
  select s->>'id' into destination from jsonb_array_elements(before_board->'stages') s
    where s->>'id' <> home limit 1;
  if destination is null then
    raise notice 'Single-stage board. Testing reset to default instead of a cross-stage move.';
    destination := home;
  end if;

  insert into public.bormex_conversations(id, data)
  select cid, jsonb_build_object('id',cid,'name',cid,'channel',channel,'unread',unread,'lastAt',to_char(base_time,iso))
  from (values (wa,'whatsapp',9), (ms,'messenger',0), (ig,'instagram',0)) c(cid,channel,unread);

  -- Expected unanswered messages after each change. Instagram includes a
  -- historical outbound with status "received" and must stay at zero.
  for step, wa_pending, ms_pending in values
    ('empty',0,0), ('initial batch',2,1), ('read and replay',2,1),
    ('move',2,1), ('sent',0,1), ('out of order',1,1), ('late failure',4,1),
    ('delivered',1,1), ('corrected time',0,1), ('read reply',0,1), ('delete reply',1,1),
    ('reassign message',0,2), ('delete inbound',0,1), ('delete last answer',3,1)
  loop
    case step
    when 'empty' then null;
    when 'initial batch' then
      -- Two questions in one second are still one contact on the board.
      insert into public.bormex_messages(id,data)
      select marker||suffix, jsonb_build_object('id',marker||suffix,'conversationId',cid,'channel',channel,
        'direction',direction,'status',status,'text',suffix,'at',to_char(base_time + seconds * interval '1 second',iso))
      from (values
        ('-a',wa,'whatsapp','inbound','received',1),
        ('-b',wa,'whatsapp','inbound','received',1),
        ('-reply',wa,'whatsapp','outbound','pending',3),
        ('-failed',wa,'whatsapp','outbound','failed',4),
        ('-ms-out',ms,'messenger','outbound','received',1),
        ('-ms-in',ms,'messenger','inbound','received',2),
        ('-ig-in',ig,'instagram','inbound','received',1),
        ('-ig-out',ig,'instagram','outbound','received',2)
      ) m(suffix,cid,channel,direction,status,seconds);
    when 'read and replay' then
      update public.bormex_conversations set data=data||'{"unread":0}'::jsonb where id=wa;
      insert into public.bormex_messages(id,data)
        select id,data from public.bormex_messages where id=marker||'-a'
        on conflict(id) do update set data=excluded.data;
      update public.bormex_messages set data=data||'{"text":"edited","status":"read"}'::jsonb where id=marker||'-b';
      -- A reaction is neither a new question nor a response to the conversation.
      insert into public.bormex_messages(id,data)
      select marker||suffix, jsonb_build_object('id',marker||suffix,'conversationId',wa,'channel','whatsapp',
        'direction',direction,'status',status,'type','reaction','at',to_char(now(),iso))
      from (values ('-react-in','inbound','received'),('-react-out','outbound','sent')) r(suffix,direction,status);
    when 'move' then
      moved := public.bormex_change_stage(rev,null,wa,home,case when home=destination then '' else destination end);
      wa_stage := destination;
      if home<>destination and (moved#>>array['assignments',wa] is distinct from destination
          or public.bormex_change_stage(rev,null,wa,home,'') is distinct from '{"conflict":true}'::jsonb) then
        raise exception 'Wrong assignment or stale move accepted';
      end if;
      chats := public.bormex_stage_chats(wa_stage,'whatsapp',marker,0,1);
      if chats->>'total' is distinct from '1' or chats#>>'{conversations,0,id}' is distinct from wa
          or chats#>>'{conversations,0,unansweredCount}' is distinct from '2' then
        raise exception 'Moved chat missing from filtered list';
      end if;
    when 'sent' then
      update public.bormex_messages set data=data||'{"status":"sent"}'::jsonb where id=marker||'-reply';
    when 'out of order' then
      -- Only the newer question counts, even if the older one arrives last.
      insert into public.bormex_messages(id,data)
      select marker||suffix, jsonb_build_object('id',marker||suffix,'conversationId',wa,'channel','whatsapp',
        'direction','inbound','status','received','at',to_char(base_time + seconds * interval '1 second',iso),
        'attachments',jsonb_build_array(jsonb_build_object('type','image')))
      from (values ('-later',5),('-older',2)) m(suffix,seconds);
    when 'late failure' then
      update public.bormex_messages set data=data||jsonb_build_object('status','failed','failedAt',to_char(now(),iso))
        where id=marker||'-reply';
    when 'delivered' then
      update public.bormex_messages set data=data||'{"status":"delivered"}'::jsonb where id=marker||'-failed';
    when 'corrected time' then
      update public.bormex_messages set data=data||jsonb_build_object('at',to_char(base_time+interval '6 seconds',iso))
        where id=marker||'-failed';
    when 'read reply' then
      update public.bormex_messages set data=(data-'failedAt')||'{"status":"read"}'::jsonb
        where id=marker||'-reply';
    when 'delete reply' then
      delete from public.bormex_messages where id=marker||'-failed';
    when 'reassign message' then
      update public.bormex_messages set data=data||jsonb_build_object('conversationId',ms,'channel','messenger')
        where id=marker||'-later';
    when 'delete inbound' then
      delete from public.bormex_messages where id=marker||'-later';
    when 'delete last answer' then
      delete from public.bormex_messages where id=marker||'-reply';
    end case;

    board := public.bormex_stage_board();
    if step='move' and moved is distinct from board then raise exception 'Move returned stale board'; end if;
    -- Compare both stage totals and every channel against the original snapshot.
    -- Empty channels/stages can be absent from the JSON maps.
    for expected in
      with fixtures(channel,stage,pending) as (
        values ('whatsapp',wa_stage,wa_pending),('messenger',home,ms_pending),('instagram',home,0)
      ), stages as (select distinct unnest(array[home,destination]) as stage)
      select s.stage,c.channel,count(f.channel) as contacts,count(f.channel) filter (where f.pending>0) as pending
      from stages s cross join (values ('all'),('whatsapp'),('messenger'),('instagram')) c(channel)
      left join fixtures f on f.stage=s.stage and (c.channel='all' or c.channel=f.channel)
      group by s.stage,c.channel
    loop
      if expected.channel='all' then
        contact_path := array['counts',expected.stage];
        pending_path := array['unanswered',expected.stage];
      else
        contact_path := array['countsByChannel',expected.channel,expected.stage];
        pending_path := array['unansweredByChannel',expected.channel,expected.stage];
      end if;
      if coalesce((board#>>contact_path)::bigint,0) - coalesce((before_board#>>contact_path)::bigint,0) <> expected.contacts then
        raise exception '% / %: contact count delta should be %',step,expected.channel,expected.contacts;
      end if;
      if coalesce((board#>>pending_path)::bigint,0) - coalesce((before_board#>>pending_path)::bigint,0) <> expected.pending then
        raise exception '% / %: pending contact delta should be %',step,expected.channel,expected.pending;
      end if;
    end loop;
    -- Limit whole-inbox text searches while holding a test transaction.
    if step in ('initial batch','late failure','read reply') then
      chats := public.bormex_stage_chats(null,'all',marker,0,3);
      if chats->>'total' is distinct from '3' or (chats->'conversations' @> jsonb_build_array(
            jsonb_build_object('id',wa,'unansweredCount',wa_pending),
            jsonb_build_object('id',ms,'unansweredCount',ms_pending),
            jsonb_build_object('id',ig,'unansweredCount',0))) is not true then
        raise exception '%: incorrect individual chat counts',step;
      end if;
    end if;
  end loop;

  delete from public.bormex_messages where data->>'conversationId' in (wa,ms,ig);
  delete from public.bormex_conversations where id in (wa,ms,ig);
  if public.bormex_stage_board() is distinct from before_board then
    raise exception 'Deleting fixtures left stale assignments or counts';
  end if;
end;
$test$;
select true as stage_unanswered_passed;
rollback;
