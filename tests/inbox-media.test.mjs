import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { webcrypto } from 'node:crypto';
import * as shipping from "../supabase/functions/bormex-crm/shipping.mjs";
const source = fs.readFileSync(new URL('../supabase/functions/bormex-crm/index.ts', import.meta.url),'utf8')
  .replace(/^import \{ [\w, ]+ \} from "\.\/shipping\.mjs";/,'');
const checks=[];
async function test(name,fn){try{await fn();checks.push({name,pass:true});}catch(e){checks.push({name,pass:false,error:e.stack});}}
function fn(source,name){const start=source.indexOf(`function ${name}(`);assert(start>=0,name);return source.slice(start,source.indexOf('\n}',start)+2);}
function harness(overrides={}) {
  const env={PANEL_PASSWORD:'test-password',SUPABASE_URL:'https://storage.test',SUPABASE_SERVICE_ROLE_KEY:'test-service',MESSENGER_PAGE_ACCESS_TOKEN:'page-token',MESSENGER_PAGE_ID:'page123',INSTAGRAM_ACCOUNT_ID:'ig123',INSTAGRAM_ACCESS_TOKEN:'ig-token',WHATSAPP_SEND_ACCESS_TOKEN:'wa-send',WHATSAPP_PHONE_NUMBER_ID:'wa123',...overrides};
  const tables=Object.fromEntries(["conversations","messages","settings","sales","leads","spend","ads"].map(name=>[`bormex_${name}`,new Map()]));
  for(const channel of ['whatsapp','messenger','instagram'])tables.bormex_conversations.set(`${channel}_contact`,{id:`${channel}_contact`,channel,contactId:'contact',phone:'521234567890',name:'Prueba',tags:['keep'],unread:3,lastAt:'2026-10-27T12:00:00Z'});
  const faqSessions=new Map(),faqDispatches=new Map();
  const reactionEvents=new Map(),failedReactions=new Set(),revokedTargets=[];
  let reactionVersion=0;
  const calls=[];const errorLogs=[];const storedObjects=new Map();let handler,bucket=false,sequence=0;
  const response=(x,status=200,headers={})=>new Response(JSON.stringify(x),{status,headers:{'content-type':'application/json',...headers}});
  const fetch=async(input,options={})=>{
    const url=new URL(input);const method=options.method||'GET';calls.push({url:String(url),method,options});
    if(url.hostname==='storage.test'&&url.pathname.startsWith('/rest/v1/rpc/bormex_')&&url.pathname.includes('ads_faq')){
      const p=JSON.parse(options.body),name=url.pathname.split('/').at(-1);
      const pause=cid=>{const s=faqSessions.get(cid);if(s)s.status='human';for(const d of faqDispatches.values())if(d.conversationId===cid&&d.status==='reserved')d.status='cancelled';};
      if(name==='bormex_save_ads_faq_content'){
        const before=tables.bormex_settings.get('whatsappAdsFaqContent'),revision=before?.revision||0;
        if(p.p_expected_revision!==revision)return response({conflict:true,currentRevision:revision});
        if(before)tables.bormex_settings.set('whatsappAdsFaqContent:previous',structuredClone(before));
        tables.bormex_settings.set('whatsappAdsFaqContent',{...p.p_content,revision:revision+1,updatedAt:new Date().toISOString(),schemaVersion:1});
        return response({conflict:false,revision:revision+1});
      }
      if(name==='bormex_pause_ads_faq'){pause(p.p_conversation_id);return response({ok:true});}
      if(name==='bormex_claim_ads_faq_media'){
        const parent=faqDispatches.get(p.p_parent_id),media=parent?.payload.faqMedia?.[p.p_index],cfg=tables.bormex_settings.get('whatsappAdsFaq');
        const id=p.p_parent_id+':media:'+p.p_index;
        if(!cfg?.enabled||parent?.status!=='sent'||faqSessions.get(parent.conversationId)?.status!=='active'||!media||faqDispatches.has(id))return response({claimed:false});
        faqDispatches.set(id,{conversationId:parent.conversationId,status:'reserved',kind:'media',payload:media,replyIds:[]});
        return response({claimed:true,eventId:id,media});
      }
      if(name==='bormex_claim_ads_faq'){
        const e=p.p_event,cfg=tables.bormex_settings.get('whatsappAdsFaq')||{},skip=reason=>response({claimed:false,reason});
        if(!cfg.enabled)return skip('disabled');
        if(e.phoneNumberId!==cfg.phoneNumberId||e.wabaId!==cfg.wabaId)return skip('wrong_account');
        const stamp=Date.parse(e.at);if(stamp<Date.parse(cfg.activatedAt)||stamp<Date.now()-300000||stamp>Date.now()+60000)return skip('stale_event');
        if(e.kind==='welcome'){if(!e.sourceIsAd)return skip('not_an_ad');if(faqSessions.has(e.conversationId))return skip('already_started');faqSessions.set(e.conversationId,{status:'active',lastAt:e.at});}
        const session=faqSessions.get(e.conversationId);if(!session||session.status!=='active')return skip('no_active_ad_session');
        if(e.at<session.lastAt)return skip('out_of_order');
        if(faqDispatches.has(e.id))return skip('duplicate');
        if(e.replyId&&![...faqDispatches.values()].some(d=>d.conversationId===e.conversationId&&d.status==='sent'&&d.providerId===e.contextId&&d.replyIds.includes(e.replyId)))return skip('unknown_reply_context');
        if(e.kind==='free_text'){pause(e.conversationId);return skip('human_question');}
        faqDispatches.set(e.id,{conversationId:e.conversationId,status:'reserved',kind:e.kind,replyIds:[],payload:p.p_payload});session.lastAt=e.at;if(e.kind==='human')session.status='human';return response({claimed:true});
      }
      if(name==='bormex_authorize_ads_faq'){const d=faqDispatches.get(p.p_event_id);return response({allowed:Boolean(tables.bormex_settings.get('whatsappAdsFaq')?.enabled&&d&&d.status==='reserved'&&(faqSessions.get(d.conversationId)?.status==='active'||d.kind==='human'))});}
      if(name==='bormex_finish_ads_faq'){const d=faqDispatches.get(p.p_event_id);if(d){d.status=p.p_status;d.providerId=p.p_message_id;d.replyIds=p.p_reply_ids;if(['failed','uncertain'].includes(p.p_status))pause(d.conversationId);}return response({ok:true});}
      throw Error('Unknown FAQ RPC');
    }
    if(url.hostname==='storage.test'&&url.pathname==='/rest/v1/rpc/bormex_revoked_ids'){
      if(env.TEST_REVOKE_READ_ERROR)return response({},503);
      const ids=new Set(JSON.parse(options.body).p_ids);
      return response(revokedTargets.filter(row=>ids.has(row.targetId)));
    }
    if(url.hostname==='storage.test'&&url.pathname==='/rest/v1/rpc/bormex_revoke_messages'){
      if(env.TEST_REVOKE_ERROR)return response({},503);
      let applied=0;
      for(const event of JSON.parse(options.body).p_events){
        revokedTargets.push(event);
        const original=tables.bormex_messages.get(event.targetId);
        if(!original||original.channel!=='whatsapp'||original.deleted||original.conversationId!==event.conversationId||original.direction!==event.actor)continue;
        Object.assign(original,{deleted:true,type:'deleted',status:'deleted',text:'',attachments:[]});
        applied++;
      }
      return response({applied});
    }
    if(url.hostname==='storage.test'&&url.pathname==='/rest/v1/rpc/bormex_record_reactions'){
      const {p_events,p_failed_ids}=JSON.parse(options.body);
      assert.equal(method,'POST');
      assert(Array.isArray(p_events)&&Array.isArray(p_failed_ids));
      for(const row of p_events){
        assert(row.eventId && row.targetId && row.conversationId && Number.isFinite(Date.parse(row.at)));
        assert(['outbound','inbound'].includes(row.actor) && typeof row.emoji==='string');
        if(!reactionEvents.has(row.eventId))reactionEvents.set(row.eventId,{...row,version:++reactionVersion});
      }
      for(const id of p_failed_ids){
        const row=reactionEvents.get(id);
        if(row?.actor==='outbound'&&!failedReactions.has(id)){failedReactions.add(id);row.version=++reactionVersion;}
      }
      return new Response(null,{status:204});
    }
    if(url.hostname==='storage.test'&&url.pathname==='/rest/v1/rpc/bormex_chat_reactions'){
      const {p_chat}=JSON.parse(options.body);
      assert.equal(method,'POST');assert(p_chat);
      const result=Object.create(null);
      for(const row of [...reactionEvents.values()].filter(r=>r.conversationId===p_chat).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))){
        const state=result[row.targetId]??={reactions:{},reactionError:'',reactionVersion:0};
        state.reactionVersion=Math.max(row.version,state.reactionVersion);
        const failed=failedReactions.has(row.eventId);
        if(row.actor==='outbound')state.reactionError=failed?'WhatsApp no entregó tu reacción.':'';
        if(failed)continue;
        if(row.emoji)state.reactions[row.actor]=row.emoji;
        else delete state.reactions[row.actor];
      }
      return response(result);
    }
    // Stand in for the read-only database pages. Keep the HTTP handler,
    // validation, quote hydration and media signing under test.
    if(url.hostname==='storage.test'&&url.pathname==='/rest/v1/rpc/bormex_search_messages'){
      assert.equal(method,'POST');
      return response(env.TEST_SEARCH_PAGE);
    }
    if(url.hostname==='storage.test'&&url.pathname==='/rest/v1/rpc/bormex_message_context'){
      assert.equal(method,'POST');
      return response(env.TEST_CONTEXT_PAGE);
    }
    if(url.hostname==='storage.test'&&url.pathname==='/rest/v1/rpc/bormex_mark_chat_read'){
      const {p_id,p_last_at,p_unread}=JSON.parse(options.body);
      const chat=tables.bormex_conversations.get(p_id);
      if(!chat)return response({missing:true});
      if(chat.lastAt!==p_last_at || chat.unread!==p_unread)return response({conflict:true});
      return response({...chat,unread:0,unansweredCount:0});
    }
    if(url.hostname==='storage.test'&&url.pathname==='/rest/v1/rpc/bormex_inbox_changes'){
      const {p_chat}=JSON.parse(options.body);
      return response({partial:true,serverTime:new Date().toISOString(),conversationId:p_chat,
        conversations:[...tables.bormex_conversations.values()],reactionsByMessage:{},
        messages:[...tables.bormex_messages.values()].filter(m=>m.conversationId===p_chat)});
    }
    if(url.hostname==='storage.test'&&url.pathname==='/rest/v1/rpc/bormex_receive_whatsapp'){
      assert.equal(method,'POST');
      const {p_events}=JSON.parse(options.body);
      assert(Array.isArray(p_events)&&p_events.length<=50);
      let inserted=0;
      for(const {message,chat} of p_events){
        assert(message.id&&message.channel==='whatsapp'&&chat.channel===message.channel);
        assert.equal(message.conversationId,chat.id);
        assert.equal(message.at,chat.lastAt);
        if(tables.bormex_messages.has(message.id)||revokedTargets.some(row=>
          row.targetId===message.id&&row.conversationId===chat.id&&row.actor===message.direction))continue;
        const existing=tables.bormex_conversations.get(chat.id);
        const older=Date.parse(existing?.lastAt)>Date.parse(message.at);
        const patch=older?{unreadDelta:message.direction==='inbound'?1:0}:chat;
        tables.bormex_conversations.set(chat.id,c.mergeConversationData(existing,patch));
        tables.bormex_messages.set(message.id,message);
        inserted++;
      }
      return response(inserted);
    }
    if(url.hostname==='storage.test'&&url.pathname==='/rest/v1/rpc/bormex_commit_sent_message'){
      if(env.TEST_ARCHIVE_ERROR)return response({},503);
      const {p_message:record,p_chat:preview}=JSON.parse(options.body);
      const conversation={...tables.bormex_conversations.get(preview.id),...preview};
      delete conversation.unreadReset;
      if(env.TEST_EARLY_RECEIPT)record.status='delivered';
      tables.bormex_messages.set(record.id,record);
      tables.bormex_conversations.set(preview.id,conversation);
      return response({record,conversation});
    }
    if(url.hostname==='storage.test'&&url.pathname==='/rest/v1/rpc/bormex_store_whatsapp_messages'){
      const payload=JSON.parse(options.body);assert(Array.isArray(payload.p_messages));
      // SQL merge/race behavior is covered separately against Postgres.
      if(!payload.p_receipts)for(const item of payload.p_messages)tables.bormex_messages.set(item.id,item);
      return response(payload.p_receipts?[]:payload.p_messages);
    }
    if(url.hostname==='storage.test'&&url.pathname.startsWith('/rest/v1/')){
      const table=tables[url.pathname.split('/').at(-1)];assert(table,'Unknown table');
      if(method==='POST'){for(const row of JSON.parse(options.body))table.set(row.id||row.key,row.data||row.value);return response({});}
      const key=url.searchParams.get('id')||url.searchParams.get('key');
      const ids=key?.startsWith('in.(')?new Set(JSON.parse('['+key.slice(4,-1)+']')):null;
      let rows=[...table].filter(([k])=>!key||ids?.has(k)||key===`eq.${k}`);
      if(method==='DELETE'){
        const deleted=[];
        for(const [id,data] of rows) {
          if(url.pathname.endsWith('bormex_spend') && data.source==='meta')continue;
          table.delete(id);
          deleted.push({id});
        }
        return response(deleted);
      }
      for(const [k,v]of url.searchParams)if(k.startsWith('data->>'))rows=rows.filter(([,r])=>v===`eq.${r[k.slice(7)]}`);
      if(url.searchParams.get('or')?.includes('adId.neq')) rows=rows.filter(([,r])=>r.adId||r.ad_id||r.metaAdId);
      if(url.searchParams.get('or')?.includes('deliveryError->>code.eq.131047')){
        if(env.TEST_WINDOW_UNAVAILABLE)return response({},503);
        rows=rows.filter(([,r])=>['inbound','in'].includes(r.direction)||(r.status==='failed'&&Number(r.deliveryError?.code)===131047));
      }
      const order=url.searchParams.get('order')||'';if(order.startsWith('data->>')){const [field,direction]=order.slice(7).split(',')[0].split('.');rows.sort(([,a],[,b])=>String(a[field]||'').localeCompare(String(b[field]||''))*(direction==='desc'?-1:1));}
      const offset=Number(url.searchParams.get('offset')||0);const limit=Number(url.searchParams.get('limit')||rows.length);rows=rows.slice(offset,offset+limit);
      return response(rows.map(([id,data])=>url.pathname.endsWith('bormex_settings')?{key:id,value:data}:{id,data}));
    }
    if(url.hostname==='storage.test'&&url.pathname.startsWith('/storage/v1/')){
      if(url.pathname==='/storage/v1/bucket/bormex-crm-media')return response({},bucket?200:404);
      if(url.pathname==='/storage/v1/bucket'){assert.equal(JSON.parse(options.body).public,false);assert(JSON.parse(options.body).file_size_limit<=50*1024*1024);bucket=true;return response({});}
      if(url.pathname.includes('/object/sign/'))return response({signedURL:'/object/sign/bormex-crm-media/a?token=temporary'});
      if(url.pathname==='/storage/v1/object/sign/bormex-crm-media/a')return new Response('binary',{headers:{'content-type':'image/png'}});
      if(method==='GET'&&url.pathname.startsWith('/storage/v1/object/authenticated/')){const k=url.pathname.replace('/storage/v1/object/authenticated/','');return storedObjects.has(k)?new Response(storedObjects.get(k)):response({},404);}
      if(method==='DELETE'&&url.pathname==='/storage/v1/object/bormex-crm-media'){for(const k of JSON.parse(options.body).prefixes)storedObjects.delete('bormex-crm-media/'+k);return response({});}
      if(method==='POST'&&url.pathname.includes('/object/')){storedObjects.set(url.pathname.replace('/storage/v1/object/',''),options.body);return response({Key:'file'});}
    }
    if(url.hostname==='api.dualhook.com'){
      assert.equal(options.headers instanceof Headers?options.headers.get('authorization'):options.headers.authorization,`Bearer ${env.DUALHOOK_RUNTIME_API_KEY}`);
      assert(!url.searchParams.has('appsecret_proof'));assert(!url.searchParams.has('access_token'));assert.equal(options.redirect,'error');
      if(url.pathname.endsWith('/media')&&method==='POST'){assert(options.body instanceof FormData);assert.deepEqual([...options.body.keys()],['messaging_product','file']);return response({id:'123456789123456'});}
      if(url.pathname.endsWith('/messages')&&method==='POST')return response({messages:[{id:`dhmid${++sequence}`}]});
      if(url.pathname.endsWith('/content')&&method==='GET')return new Response(new Uint8Array([1,2,3,4]),{status:206,headers:{'content-type':'video/mp4','content-range':'bytes 0-3/8','accept-ranges':'bytes'}});
      throw new Error('Unexpected runtime operation');
    }
    if(['graph.facebook.com','graph.instagram.com'].includes(url.hostname)){
      if(url.pathname.endsWith('/messages')&&method==='POST'&&env.TEST_SEND_WINDOW)return response({error:{code:131047,message:'untrusted'}},400);
      if(url.pathname.endsWith('/messages')&&method==='POST'&&env.TEST_SEND_DENIED)return response({error:{code:10,message:'Application does not have permission for this action'}},403);
      if(url.pathname.endsWith('/messages')&&method==='POST'&&env.TEST_SEND_EMPTY)return response({});
      if(url.pathname.endsWith('/messages')&&method==='POST'){
        const body=JSON.parse(options.body);
        if(body.sender_action)return response({recipient_id:body.recipient.id});
        if(body.type==='reaction')return response({messages:[{id:'wamid.action'+(++sequence)}]});
      }
      if(url.pathname.endsWith('/messages')&&method==='POST')return response({message_id:`mid${++sequence}`,messages:[{id:`mid${sequence}`} ]});
      if(url.pathname.endsWith('/media')&&method==='POST')return response({id:'wa-media-id'});
      if(url.pathname.endsWith('/subscribed_apps')&&method==='POST')return response({success:true});
      if(url.pathname.endsWith('/conversations'))return response({data:[{id:'thread123',participants:{data:[{id:'page123'},{id:'ig123'},{id:'contact',name:'Persona'}]}}],paging:{cursors:{after:'next'},next:'https://graph.facebook.com/next'}});
      if(url.pathname.endsWith('/thread123/messages'))return response({data:[{id:'history1',message:'Mensaje histórico',from:{id:'contact'},to:{data:[{id:'page123'}]},created_time:'2026-10-28T12:00:00Z',attachments:{data:[{id:'attachment123',video_data:{url:'https://video.xx.fbcdn.net/video.mp4'}}]}}]});
      if(url.searchParams.get('fields')==='attachments')return response({attachments:{data:[{image_data:{url:'https://scontent.xx.fbcdn.net/fresh.jpg'}}]}});
    }
    if(url.hostname.endsWith('.fbcdn.net')){
      if(url.pathname==='/expired.jpg')return response({},403);
      return new Response(new Uint8Array([1,2,3,4]),{status:206,headers:{'content-type':'video/mp4','content-range':'bytes 0-3/8','accept-ranges':'bytes'}});
    }
    throw new Error('Unexpected network request: '+url);
  };
  const c=vm.createContext({...shipping,Deno:{env:{get:k=>env[k]},serve:f=>handler=f},fetch,setTimeout,clearTimeout,URL,URLSearchParams,Request,Response,Headers,FormData,File,Blob,TextEncoder,TextDecoder,Uint8Array,ReadableStream,AbortSignal,AbortController,crypto:webcrypto,atob,btoa,structuredClone,console:{error:(...args)=>errorLogs.push(args)}});
  vm.runInContext(stripTypeScriptTypes(source),c);
  const request=(path,method='GET',body,auth=true,extraHeaders={})=>handler(new Request('https://crm.test/bormex-crm'+path,{method,headers:{...(auth?{authorization:'Basic '+btoa('panel:test-password')}:{ }),...extraHeaders},body:body instanceof FormData?body:body?JSON.stringify(body):undefined}));
  const upload=async(channel,type='image/png',name='foto.png',size=10)=>{
    const f=new FormData();f.set('channel',channel);f.set('conversationId',`${channel}_contact`);f.set('file',new File([new Uint8Array(size)],name,{type}));return request('/api/media/upload','POST',f);
  };
  return{c,env,tables,calls,request,upload,storedObjects,errorLogs,faqSessions,faqDispatches,reactionEvents};
}
await test('Un gasto protegido por Meta nunca aparece como eliminado y una baja manual se confirma',async()=>{
  const h=harness();
  const records=h.tables.bormex_spend;
  records.set('auto',{id:'auto',source:'meta'});
  records.set('manual',{id:'manual',source:'manual_import'});
  const rejected=await h.request('/api/records/spend/auto','DELETE');
  assert.equal(rejected.status,409);
  assert(records.has('auto'));
  const deleted=await h.request('/api/records/spend/manual','DELETE');
  assert.equal(deleted.status,200);
  assert.deepEqual((await deleted.json()).deleted,{id:'manual',collection:'spend'});
  assert(!records.has('manual'));
  assert.notEqual((await h.request('/api/records/spend/manual','DELETE')).status,200);
});
await test('La venta manual inválida no se registra ni dispara conversiones',async()=>{
  const h=harness();
  for(const invalid of [{phone:' '},{amount:0},{amount:-1},{amount:'letras'}]){
    const result=await h.request('/api/sales','POST',{phone:'5512345678',amount:75,...invalid});
    assert.equal(result.status,400);
  }
  assert.equal(h.tables.bormex_sales.size,0);
  assert(!h.calls.some(call=>call.url.includes('graph.facebook.com')));
});
await test("A media ticket can only read one attachment, cannot renew itself, and contains no panel login",async()=>{
  const h=harness();
  const m={id:"msg:01",channel:"messenger",attachments:[{type:"image",url:"https://scontent.xx.fbcdn.net/pic.jpg"}]};
  h.tables.bormex_messages.set(m.id,m);
  const {messages}=await h.c.withMediaTickets({messages:[m]});
  assert(!m.attachments[0].ticket);
  const ticket=messages[0].attachments[0].ticket;
  assert(ticket); assert(!ticket.includes(btoa('panel:test-password')));
  const path="/api/media/message/msg%3A01/0/test.jpg";
  const link=path+"?ticket="+ticket;
  assert.equal((await h.request(link,"GET",null,false)).status,206);
  for (const wrong of [link+"&renew=1",link.replace("/0/","/1/"),link.replace("01/","02/"),
      "/api/media/whatsapp/123/photo.jpg?ticket="+ticket,"/api/stages?ticket="+ticket,
      link.replace(ticket,ticket.replace(/^\d{10}/,"9999999999"))]){
    assert.equal((await h.request(wrong,"GET",null,false)).status,401);
  }
  assert.equal((await h.request(link,"POST",null,false)).status,401);
  assert.equal((await h.request(path+"?renew=1")).status,200);
  const proxy=new URL(await h.c.mediaProxyUrl("123","image.jpg","image/jpeg","image"));
  assert(!proxy.searchParams.has("media_token"));
  assert(await h.c.permitsMediaRead(h.c.mediaScope("/api/media/whatsapp/123/image.jpg"),proxy.searchParams.get("ticket")));
  assert(!await h.c.permitsMediaRead(h.c.mediaScope("/api/media/whatsapp/124/image.jpg"),proxy.searchParams.get("ticket")));
});
await test("CRM avatar routes require a session, restrict write access and never send to a channel", async()=>{
  const h=harness(), version='ba5f065a-c706-49c9-a879-ad8529ad6dfc',path='/api/conversations/whatsapp_contact/avatar';
  for(const [url,method] of [[path,'PUT'],['/api/media/avatar/'+version,'GET'],['/api/media/profile/messenger_contact','GET']]){
    assert.equal((await h.request(url,method,null,false)).status,401);
    assert(h.c.isPathAllowed(url,method,'sales'));assert(!h.c.isPathAllowed(url,method,'guest'));
  }
  const preflight=await h.request(path,'OPTIONS',null,false);
  assert(preflight.headers.get('access-control-allow-methods').includes('PUT'));
  for(const dataUrl of [null,undefined,'file:///private','data:image/jpeg;base64,YmFk','data:image/jpeg;base64,'+'x'.repeat(90001)]){
    assert.equal((await h.request(path,'PUT',{dataUrl,previous:''})).status,400);
  }
  assert.equal(h.calls.length,0);
  const encoded=Buffer.from('ffd8ffe000040000ffc0000b080100010001011100ffd9','hex').toString('base64');
  let stored='';
  h.c.fetch=async(url,options)=>{
    assert.equal(new URL(url).host,'storage.test');
    const args=JSON.parse(options.body);
    if(url.endsWith('/bormex_avatar')){
      assert.equal(args.p_version,version);return Response.json(stored||null);
    }
    assert(url.endsWith('/bormex_set_avatar'));assert.equal(args.p_id,'whatsapp_contact');
    if(args.p_previous!==(stored?'/api/media/avatar/'+version:''))return Response.json({conflict:true});
    stored=args.p_base64;
    return Response.json({conversation:{id:args.p_id,crmAvatarUrl:stored?'/api/media/avatar/'+version:''}});
  };
  const body={dataUrl:'data:image/jpeg;base64,'+encoded,previous:''};
  const r=await h.request(path,'PUT',body);assert.equal(r.status,200);
  const img=(await r.json()).conversation.crmAvatarUrl;
  assert.equal(img,'/api/media/avatar/'+version);
  const photo=await h.request(img);assert.equal(photo.headers.get('content-type'),'image/jpeg');
  assert.equal(Buffer.from(await photo.arrayBuffer()).toString('base64'),encoded);
  assert.equal((await h.request(path,'PUT',body)).status,409);
  assert.equal((await h.request(path,'PUT',{previous:img,dataUrl:''})).status,200);
  assert.equal((await h.request(img)).status,404);
});
await test("Messenger profile photos use the signed-in business account only, never a WhatsApp image", async()=>{
  const h=harness();
  assert.equal((await h.request('/api/media/profile/whatsapp_contact')).status,204);
  const normal=h.c.fetch;
  h.tables.bormex_conversations.get('messenger_contact').contactId='90000012';
  let count=0;
  h.c.fetch=async(url,opts)=>{
    if(new URL(url).host==='storage.test')return normal(url,opts);
    count++;
    if(new URL(url).host==='graph.facebook.com'){
      assert.equal(opts.headers.get('authorization'),'Bearer page-token');
      assert(new URL(url).pathname.endsWith('/90000012/picture'));
      assert.equal(new URL(url).searchParams.get('redirect'),'false');
      return Response.json({data:{url:'https://scontent.xx.fbcdn.net/pic.jpg',is_silhouette:false}});
    }
    assert.equal(String(url),'https://scontent.xx.fbcdn.net/pic.jpg');assert(!opts.headers);
    return new Response(new Uint8Array(15),{headers:{'content-type':'image/jpeg'}});
  };
  const social=await h.request('/api/media/profile/messenger_contact');
  assert.equal(social.status,200);assert.equal(count,2);
});
await test("Inbound WhatsApp uses the active CRM pair and preserves Safari byte ranges",async()=>{
  const h=harness({WHATSAPP_MEDIA_ACCESS_TOKEN:'revoked',WHATSAPP_MEDIA_APP_SECRET:'old',WHATSAPP_SEND_APP_SECRET:'active'});
  h.c.fetch=async(input,options)=>{
    const u=new URL(input);
    assert.equal(new Headers(options.headers).get('authorization'),'Bearer wa-send');
    assert(!u.searchParams.has('access_token'));
    assert.equal(options.redirect,'error');
    if(u.hostname==='graph.facebook.com'){
      assert.equal(u.searchParams.get('appsecret_proof'),await h.c.metaAppSecretProof('wa-send','active'));
      return Response.json({url:'https://lookaside.fbsbx.com/file',mime_type:'video/mp4'});
    }
    assert.equal(options.headers.get('range'),'bytes=0-1');
    return new Response(new Uint8Array(2),{status:206,headers:{'content-range':'bytes 0-1/150'}});
  };
  const r=await h.request('/api/media/whatsapp/123/video.mp4','GET',null,true,{range:'bytes=0-1'});
  assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),'bytes 0-1/150');
  assert.equal((await r.arrayBuffer()).byteLength,2);
});
await test("Media fallback signs each request separately and rejects untrusted binary hosts",async()=>{
  const h=harness({WHATSAPP_MEDIA_ACCESS_TOKEN:'legacy',WHATSAPP_MEDIA_APP_SECRET:'old',WHATSAPP_SEND_APP_SECRET:'active'});
  const seen=[];
  h.c.fetch=async(input,options)=>{
    const u=new URL(input);assert.equal(u.hostname,'graph.facebook.com');
    const token=options.headers.authorization.slice(7);seen.push(token);
    assert.equal(u.searchParams.get('appsecret_proof'),await h.c.metaAppSecretProof(token,token==='legacy'?'old':'active'));
    if(token==='wa-send')return Response.json({error:{code:190}},{status:400});
    return Response.json({url:'https://lookaside.fbsbx.com.example.org/file'});
  };
  assert.equal((await h.request('/api/media/whatsapp/123/foto.jpg')).status,502);
  assert.equal((await h.request('/api/media/whatsapp/bad/foto.jpg')).status,400);
  assert.deepEqual(seen,['wa-send','legacy']);
});
await test("The paired read credential replaces a revoked fallback and preserves Range",async()=>{
  const h=harness({WHATSAPP_MEDIA_ACCESS_TOKEN:"expired", WHATSAPP_MEDIA_APP_SECRET:"previous",
    WHATSAPP_ACCESS_TOKEN:"wa-read", WHATSAPP_SEND_APP_SECRET:"active",
    WHATSAPP_SEND_CREDENTIALS_SOURCE:"send",META_MESSAGING_APP_SECRET_SOURCE:"paired_whatsapp_media"});
  const used=[];
  h.c.fetch=async(input,opt)=>{
    const url=new URL(input);
    if(url.hostname==="graph.facebook.com"){
      const token=opt.headers.authorization.slice(7);
      used.push(token);
      assert.equal(url.searchParams.get("appsecret_proof"),await h.c.metaAppSecretProof(token,token==="wa-read"?"previous":"active"));
      if(token==="wa-send")return Response.json({error:{code:100,error_subcode:33}},{status:400});
      return Response.json({url:"https://lookaside.fbsbx.com/photo"});
    }
    assert.equal(opt.headers.get("authorization"),"Bearer wa-read");
    assert.equal(opt.headers.get("range"),"bytes=0-1");
    return new Response(Uint8Array.of(255,216),{status:206,headers:{"content-type":"image/jpeg"}});
  };
  const r=await h.request("/api/media/whatsapp/123/foto.jpg","GET",null,true,{range:"bytes=0-1"});
  assert.equal(r.status,206);
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())],[255,216]);
  assert.deepEqual(used,["wa-send","wa-read"]);
  assert.equal(h.c.whatsappSendAccessToken(),"wa-send");
  assert.equal(h.c.whatsappMediaPair().source,"whatsapp_read");
  h.env.META_MESSAGING_APP_SECRET_SOURCE="";
  assert.equal(h.c.whatsappMediaPair().source,"dedicated");
});
await test("A failed photo read refreshes a temporary URL once without retrying rate limits",async()=>{
  for(const mode of ["network","binary","throttled"]){
    const h=harness({WHATSAPP_SEND_APP_SECRET:"active"});let attempts=0;
    h.c.fetch=async input=>{
      if(new URL(input).hostname==="graph.facebook.com"){
        attempts++;
        if(mode==="network" && attempts===1)throw Error("offline");
        if(mode==="throttled")return Response.json({error:{code:4}},{status:429});
        return Response.json({url:"https://lookaside.fbsbx.com/"+attempts});
      }
      if(attempts===1)return new Response("expired",{status:404});
      return new Response("ok");
    };
    const r=await h.request("/api/media/whatsapp/123/foto.jpg");
    assert.equal(r.status,mode==="throttled"?429:200);
    assert.equal(attempts,mode==="throttled"?1:2);
  }
});
await test("No second WhatsApp POST on timeout, unreadable response, conflicting acknowledgement or 5xx",async()=>{
  const error={code:100,message:"Invalid parameter"};
  for(const response of [null,new Response("bad"),Response.json({error,messages:[{id:"accepted"}]},{status:400}),Response.json({error},{status:502})]){
    const h=harness();let n=0;
    h.c.fetch=async(input,options)=>{n++;assert(options.signal);if(!response)throw new Error("timeout");return response;};
    await assert.rejects(h.c.sendWhatsAppMessage("525512345678","",{id:"123456",type:"image",url:""}),e=>e.status===502&&e.uncertain===true);
    assert.equal(n,1);
  }
});
await test("Only admins can request the read-only photo probe and it returns no attachment data",async()=>{
  const h=harness({WHATSAPP_SEND_APP_SECRET:"active",WHATSAPP_MEDIA_ACCESS_TOKEN:"reader",WHATSAPP_MEDIA_APP_SECRET:"paired"});
  const path="/api/media/whatsapp/123456/pic.jpg";
  const query="?checkMedia=1&ticket="+encodeURIComponent(await h.c.mediaTicket(h.c.mediaScope(path)));
  assert.equal((await h.request(path+query,"GET",null,false)).status,403);
  assert.equal((await h.request(path+"?checkMedia=1")).status,403);
  assert.equal((await h.request(path.replace("123456","456")+query)).status,403);
  assert.equal(h.calls.length,0);
  h.c.fetch=async(input,opt)=>{
    const u=new URL(input);
    if(u.hostname==="graph.facebook.com")return Response.json({url:"https://lookaside.fbsbx.com/sample"});
    assert.equal(opt.headers.get("range"),"bytes=0-127");
    return new Response("private",{status:206,headers:{"content-type":"image/jpeg"}});
  };
  const result=await (await h.request(path+query)).json();
  assert.deepEqual(JSON.parse(JSON.stringify(result)),{checked:true,primary:{ok:true,status:206},secondary:{ok:true,status:206}});
});
await test("The sidebar only shows CRM and Confirmaciones while direct sale registration stays available",()=>{
  const html=fs.readFileSync(new URL("../index.html",import.meta.url),"utf8");
  const sidebar=html.match(/<nav class="nav"[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.deepEqual([...sidebar.matchAll(/data-view="([^"]+)"/g)].map(m=>m[1]),["crm","reviews"]);
  assert.match(html,/<section class="view active" id="crmView"/);
  const app=fs.readFileSync(new URL("../app.js",import.meta.url),"utf8");
  for (const [view,expected] of [["crm","crm"],["guestCrm","crm"],["reviews","reviews"],["sales","sales"]]) {
    const current=vm.runInNewContext(fn(app,"getActiveView")+"\ngetActiveView()",{document:{body:{dataset:{view}}}});
    assert.equal(current,expected);
  }
});
await test("Sidebar opens on demand and closes after pointer inactivity without timing out keyboard users",()=>{
  const html=fs.readFileSync(new URL("../index.html",import.meta.url),"utf8");
  assert.match(html,/<dialog id="sidebarDrawer" aria-label="Menú principal">/);
  assert.equal((html.match(/data-open-sidebar /g)||[]).length,2);
  const app=fs.readFileSync(new URL("../app.js",import.meta.url),"utf8");
  const target=()=>({listeners:{},addEventListener(name,handler){this.listeners[name]=handler;},
    setAttribute(name,value){this[name]=value;}});
  const drawer={...target(),open:false,showModal(){this.open=true;},close(){this.open=false;}};
  const buttons=[target(),target()];
  const doc={...target(),getElementById:()=>drawer,querySelectorAll:()=>buttons,
    documentElement:{classList:{toggle(){}}}};
  let timer;
  const sidebar=vm.runInNewContext(fn(app,"bindSidebar")+"\nbindSidebar()",{
    document:doc,window:target(),setTimeout:(callback,ms)=>(timer={callback,ms}),
    clearTimeout:()=>{timer=null;},
  });
  assert(!drawer.open);
  buttons[0].listeners.click({detail:1});
  assert(drawer.open);
  assert.equal(buttons[0]["aria-expanded"],"true");
  assert.equal(timer.ms,6000);
  const first=timer;
  drawer.listeners.pointermove();
  assert.notEqual(timer,first);
  timer.callback();
  assert(!drawer.open);
  assert.equal(buttons[0]["aria-expanded"],"false");
  buttons[1].listeners.click({detail:0});
  assert(drawer.open);
  assert.equal(timer,null);
  drawer.listeners.click({target:drawer});
  assert(!drawer.open);
  buttons[0].listeners.click({detail:1});
  drawer.listeners.keydown({stopPropagation(){}});
  assert.equal(timer,null);
  sidebar.close();
  assert(!drawer.open);
});
await test('Protected upload, media and inbox reject unauthenticated requests',async()=>{
  const h=harness();for(const [path,method]of [['/api/media/upload','POST'],['/api/media/message/id/0/photo.jpg','GET'],['/api/meta/inbox/sync','POST']])assert.equal((await h.request(path,method,undefined,false)).status,401);
});
await test('Sales role can use the three new protected routes',()=>{const h=harness();for(const [p,m]of [['/api/media/upload','POST'],['/api/media/message/x/0/x.jpg','GET'],['/api/meta/inbox/sync','POST']])assert(h.c.isPathAllowed(p,m,'sales'));});
await test('Messages decode webhook URLs and Graph image/video/file responses',()=>{
  const h=harness();const a=h.c.extractMetaMessageAttachments({attachments:{data:[{image_data:{url:'https://scontent.xx.fbcdn.net/a'}},{video_data:{url:'https://video.xx.fbcdn.net/b'}},{name:'p.pdf',file_url:'https://x.fbsbx.com/c'}]}});assert.deepEqual(Array.from(a,a=>a.type),['image','video','document']);assert(a.every(a=>a.url));
});
for(const channel of ['whatsapp','messenger','instagram'])await test(`${channel}: upload archives the original in private storage`,async()=>{
  const h=harness();const r=await h.upload(channel);assert.equal(r.status,200,await r.clone().text());const media=await r.json();assert(media.storagePath.startsWith('uploads/'));const stored=h.calls.find(x=>x.url.includes('/object/bormex-crm-media/'));assert.equal(new Headers(stored.options.headers).get('content-type'),'image/png');assert(h.calls.some(x=>x.url.includes('/bucket')&&x.method==='POST'));
});
await test('Instagram rejects documents before creating an object',async()=>{const h=harness();assert.equal((await h.upload('instagram','application/pdf','test.pdf')).status,400);assert(!h.calls.some(x=>x.url.includes('/object/')));});
await test('Oversized photo is rejected before provider or storage calls',async()=>{const h=harness();assert.equal((await h.upload('whatsapp','image/png','large.png',5*1024*1024+1)).status,400);assert(!h.calls.some(x=>x.url.includes('graph.facebook.com')));});
await test('Messenger and Instagram send to their own account endpoint and keep private attachment references',async()=>{
  for(const channel of ['messenger','instagram']){
    const h=harness();const media=await(await h.upload(channel)).json();const r=await h.request('/api/messages','POST',{channel,conversationId:`${channel}_contact`,to:'contact',mediaType:'image',mediaStoragePath:media.storagePath});assert.equal(r.status,200,await r.clone().text());const body=await r.json();assert.equal(body.messages[0].attachments[0].url,'');assert.equal(body.messages[0].attachments[0].storagePath,media.storagePath);const call=h.calls.find(x=>x.url.includes('graph.facebook.com')&&x.method==='POST');assert(call.url.endsWith(`/${channel==='messenger'?'page123':'ig123'}/messages`));assert.equal(JSON.parse(call.options.body).message.attachment.type,'image');
  }
});
await test('Instagram Login uses graph.instagram.com for photo sends',async()=>{const h=harness({INSTAGRAM_LOGIN_MODE:'instagram'});await h.c.sendInstagramMessage('contact','',{type:'image',url:'https://temporary.test/x'});assert(h.calls.at(-1).url.startsWith('https://graph.instagram.com/'));});
await test('Stored file cannot be reused in another channel/conversation',async()=>{const h=harness();const media=await(await h.upload('messenger')).json();const r=await h.request('/api/messages','POST',{channel:'instagram',conversationId:'instagram_contact',to:'contact',mediaStoragePath:media.storagePath});assert.equal(r.status,400);});
await test('Incomplete social connection fails explicitly and does not send',async()=>{const h=harness({MESSENGER_PAGE_ID:'',INSTAGRAM_ACCOUNT_ID:''});for(const channel of ['messenger','instagram']){const r=await h.request('/api/meta/inbox/sync','POST',{channel});assert.equal(r.status,503);}assert(!h.calls.some(x=>x.url.includes('graph.')));});
await test('Conversation import deduplicates, preserves tags/unread and exposes cursor',async()=>{const h=harness();for(let i=0;i<2;i++){const r=await h.request('/api/meta/inbox/sync','POST',{channel:'messenger'});assert.equal(r.status,200,await r.clone().text());const body=await r.json();assert.equal(body.imported,i?0:1);assert.equal(body.nextAfter,'next');}assert.equal(h.tables.bormex_messages.size,1);assert.equal(h.tables.bormex_conversations.get('messenger_contact').unread,3);assert.equal(h.tables.bormex_conversations.get('messenger_contact').tags[0],'keep');});
await test('Media proxy forwards byte ranges and renews expired Meta links',async()=>{const h=harness();h.tables.bormex_messages.set('message1',{id:'message1',channel:'messenger',attachments:[{url:'https://scontent.xx.fbcdn.net/expired.jpg',type:'image'}]});const r=await h.request('/api/media/message/message1/0/photo.jpg');assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),'bytes 0-3/8');assert.equal(h.tables.bormex_messages.get('message1').attachments[0].url,'https://scontent.xx.fbcdn.net/fresh.jpg');});
await test('Media proxy does not fetch arbitrary/private server URLs',async()=>{const h=harness();for(const url of ['http://127.0.0.1/a','https://evil.test/a','https://fbcdn.net.evil.test/a','https://user@x.fbcdn.net/a']){h.tables.bormex_messages.set('bad',{id:'bad',channel:'instagram',attachments:[{url}]});assert.equal((await h.request('/api/media/message/bad/0/x')).status,404);}assert(!h.calls.some(x=>x.url.includes('evil.test')));});
await test('Channel filter queries server-side instead of only 300 recent rows',async()=>{const h=harness();const r=await h.request('/api/conversations/search?channel=instagram');assert.equal(r.status,200);assert.equal((await r.json()).conversations.length,1);});
await test('Sending proof uses the explicit paired secret and keeps webhook secret unchanged',async()=>{const h=harness({WHATSAPP_SEND_APP_SECRET:'send-secret'});const url=await h.c.whatsappSendEndpoint('wa123','media','wa-send');assert(url.searchParams.get('appsecret_proof'));assert.equal(h.env.META_APP_SECRET,undefined);});
await test('An unrelated read token never supplies the sending app secret',()=>{const h=harness({WHATSAPP_MEDIA_ACCESS_TOKEN:'different-token',WHATSAPP_MEDIA_APP_SECRET:'read-secret'});assert.equal(h.c.whatsappSendAppSecret(),'');});
await test('The dedicated media secret is reusable only for an exactly matching token',()=>{const h=harness({WHATSAPP_MEDIA_ACCESS_TOKEN:'wa-send',WHATSAPP_MEDIA_APP_SECRET:'same-app-secret'});assert.equal(h.c.whatsappSendAppSecret(),'same-app-secret');});
await test('An explicit owner-selected credential source uses the verified pair',()=>{const h=harness({WHATSAPP_SEND_CREDENTIALS_SOURCE:'paired_media',WHATSAPP_MEDIA_ACCESS_TOKEN:'verified-pair-token',WHATSAPP_MEDIA_APP_SECRET:'verified-pair-secret'});assert.equal(h.c.whatsappSendAccessToken(),'verified-pair-token');assert.equal(h.c.whatsappSendAppSecret(),'verified-pair-secret');});
await test('An incomplete explicitly selected pair fails without another token',()=>{const h=harness({WHATSAPP_SEND_CREDENTIALS_SOURCE:'paired_media'});assert.throws(()=>h.c.whatsappSendAccessToken());});
await test('Messenger webhook accepts only the configured business page',()=>{const h=harness();const event={sender:{id:'customer'},recipient:{id:'page123'},timestamp:1793200000000,message:{mid:'business-msg',text:'Cotización'}};const r=h.c.extractMetaMessagingEvents({object:'page',entry:[{id:'page123',messaging:[event]},{id:'personal-eder',messaging:[{...event,message:{mid:'personal-msg',text:'Personal'}}]}]});assert.equal(r.messages.length,1);assert.equal(r.messages[0].id,'business-msg');assert.equal(r.conversations[0].businessAccountId,'page123');});
await test('Instagram webhook rejects a different Instagram account',()=>{const h=harness();const r=h.c.extractMetaMessagingEvents({object:'instagram',entry:[{id:'personal-instagram',messaging:[{sender:{id:'customer'},recipient:{id:'personal-instagram'},message:{mid:'personal',text:'Personal'}}]}]});assert.equal(r.messages.length,0);});

// All profile URL examples are synthetic. The standard customer payload has no photo field.
function profileEvent(h, contacts, message, signed = true, account="waba", field="messages") {
  return h.c.extractWhatsAppEvents({object:"whatsapp_business_account",entry:[{id:account,changes:[{field,value:{
    metadata:{phone_number_id:"wa123",display_phone_number:"522220000001"},contacts,
    messages:[{id:"demo",type:"text",text:{body:"Hola"},timestamp:"1793188800",...message}],
  }}]}]},signed).conversations[0];
}
await test("WhatsApp profiles use the chat partner, never the business or an unidentified contact",()=>{
  const h=harness({WHATSAPP_BUSINESS_ACCOUNT_ID:"waba"});
  const owner={wa_id:"522220000001",profile:{name:"Negocio",picture:"https://pps.whatsapp.net/self.jpg"}};
  const contact={wa_id:"5212220000002",profile:{name:"Cliente",profile_picture_url:"https://pps.whatsapp.net/demo.jpg"}};
  const outbound={from:owner.wa_id,to:"522220000002",from_me:true};
  const echo=profileEvent(h,[owner],outbound);
  assert.equal(echo.whatsappProfileName,undefined);assert(!echo.avatarUrl);
  assert(!profileEvent(h,[{profile:owner.profile}],{sender:{wa_id:outbound.to}}).avatarUrl);
  for(const message of [outbound,{from:outbound.to}]){
    const chat=profileEvent(h,[owner,contact],message);
    assert.equal(chat.whatsappProfileName,"Cliente");assert.equal(chat.avatarUrl,contact.profile.profile_picture_url);
  }
  const usual=profileEvent(h,[{wa_id:contact.wa_id,profile:{name:"Cliente"}}],{from:outbound.to,referral:{image_url:owner.profile.picture},image:{id:"123"}});
  assert.equal(usual.whatsappProfileName,"Cliente");assert(!usual.avatarUrl);
});
await test("Only an explicit verified account photo from a Meta host is eligible",()=>{
  const h=harness({WHATSAPP_BUSINESS_ACCOUNT_ID:"waba"});
  const from="522220000002", photo="https://pps.whatsapp.net/fixture";
  const test=(picture,signed=true,account="waba")=>profileEvent(h,[{wa_id:from,picture}],{from},signed,account);
  assert.equal(test({data:{url:photo}}).avatarUrl,photo);
  assert(!test(photo,false).avatarUrl);assert(!test(photo,true,"unrelated").avatarUrl);
  for(const bad of [{data:{url:photo,is_silhouette:true}},"http://pps.whatsapp.net/demo","https://pps.whatsapp.net.example.com/demo",
    "https://auth@pps.whatsapp.net/demo",photo+"?access_token=test","not an image"])assert(!test(bad).avatarUrl);
});
await test("International WhatsApp profile sync preserves the latest available photo independently of chat activity",()=>{
  const h=harness({WHATSAPP_BUSINESS_ACCOUNT_ID:"waba"});
  const from="14155552671", newest="https://pps.whatsapp.net/new", prior="https://pps.whatsapp.net/old";
  const state=(full_name,timestamp,photo)=>({type:"contact",action:"add",contact:{phone_number:from,full_name,photo},metadata:{timestamp}});
  const data=h.c.extractWhatsAppEvents({object:"whatsapp_business_account",entry:[{id:"waba",changes:[{field:"smb_app_state_sync",
    value:{metadata:{phone_number_id:"wa123"},state_sync:[state("Latest","1793188800",newest),state("Prior","1793188700",prior)]}}]}]},true);
  const recent=profileEvent(h,[{wa_id:from,profile:{name:"Example"}}],{from,timestamp:"1793188900"});
  const rows=h.c.compactItemsById([...data.conversations,recent]);assert.equal(rows.length,1);
  const [chat]=rows;
  assert.equal(chat.phone,from); assert.equal(chat.avatarUrl,newest); assert.equal(chat.whatsappContactName,"Latest");
  assert.equal(chat.lastAt,recent.lastAt); assert.equal(chat.lastMessage,"Hola");assert.equal(chat.unreadDelta,1);
  const merged=h.c.mergeConversationData({...chat,crmAvatarUrl:"manual"},data.conversations[1]);
  assert.equal(merged.avatarUrl,newest);assert.equal(merged.crmAvatarUrl,"manual");
});
await test('Business contact sync reads nested contacts and ignores other state types',()=>{
  const h=harness();const payload=h.c.extractWhatsAppEvents({entry:[{changes:[{field:'smb_app_state_sync',value:{state_sync:[
    {type:'contact',action:'add',metadata:{timestamp:'1793188800'},contact:{phone_number:'521234567890',full_name:'Nombre de agenda'}},
    {type:'label',action:'add',contact:{phone_number:'529999999999',full_name:'No es contacto'}}
  ]}}]}]});
  assert.equal(payload.conversations.length,1);const contact=payload.conversations[0];
  assert.equal(contact.whatsappContactName,'Nombre de agenda');assert.equal(contact.whatsappContactUpdatedAt,new Date(1793188800000).toISOString());
  for(const field of ['lastMessage','lastAt','unread','unreadDelta'])assert(!Object.hasOwn(contact,field));
  const legacy=h.c.getWhatsAppContactSyncItems({contacts:[{wa_id:'521234567890',full_name:'Anterior'}]});assert.equal(legacy.length,1);
});
await test('Saved business names, lists and tags survive public profiles and numeric echoes',()=>{
  const h=harness();const saved={id:'whatsapp_521234567890',channel:'whatsapp',phone:'521234567890',name:'Mi cliente',whatsappContactName:'Mi cliente',tags:['crm-tag'],whatsappLists:['wa-list'],unread:2,lastAt:'2026-10-20T12:00:00Z',lastMessage:'Pedido'};
  for(const incoming of [{name:'521234567890',phone:saved.phone},{name:'Perfil público',whatsappProfileName:'Perfil público',unreadDelta:1}]){
    const merged=h.c.mergeConversationData(saved,incoming);assert.equal(merged.name,'Mi cliente');assert.equal(merged.tags[0],'crm-tag');assert.equal(merged.whatsappLists[0],'wa-list');
  }
  assert.equal(h.c.mergeConversationData({...saved,customName:'Nombre CRM'},{name:'Perfil público'}).name,'Nombre CRM');
  assert.equal(h.c.mergeConversationData({...saved,whatsappContactName:''},{name:saved.phone,phone:saved.phone}).name,'Mi cliente');
});
await test('Contact metadata updates preserve chat activity and removals keep history',()=>{
  const h=harness();const before={id:'whatsapp_521234567890',channel:'whatsapp',phone:'521234567890',name:'Nombre anterior',whatsappContactName:'Nombre anterior',whatsappProfileName:'Perfil',tags:['keep'],whatsappLists:['list'],unread:4,lastAt:'2026-10-20T12:00:00Z',lastMessage:'Cotización'};
  const updated=h.c.mergeConversationData(before,{whatsappContactName:'Nombre nuevo',whatsappContactUpdatedAt:'2026-10-28T12:00:00Z'});
  assert.equal(updated.name,'Nombre nuevo');for(const field of ['lastAt','lastMessage','unread'])assert.equal(updated[field],before[field]);
  const removed=h.c.mergeConversationData(before,{whatsappContactName:'',whatsappContactRemoved:true});assert.equal(removed.name,'Perfil');assert.equal(removed.lastMessage,'Cotización');assert.equal(removed.tags[0],'keep');
  const patched=h.c.normalizeConversationPatch({...updated,crmNote:'Nota'});assert.equal(patched.whatsappContactName,'Nombre nuevo');assert.equal(patched.whatsappLists[0],'list');
  const stale=h.c.mergeConversationData({...updated,whatsappContactUpdatedAt:'2026-10-28T12:00:00Z'},{name:'Anterior',whatsappContactName:'Anterior',whatsappContactUpdatedAt:'2026-10-27T12:00:00Z'});assert.equal(stale.name,'Nombre nuevo');
});

await test('Chunk upload routes require auth and permit the sales role',async()=>{
  const h=harness();for(const suffix of ['session','part','finish','cancel']){const path='/api/media/upload/'+suffix;assert.equal((await h.request(path,'POST',{},false)).status,401);assert(h.c.isPathAllowed(path,'POST','sales'));}
});
await test('Chunk sessions validate channel and provider limits before storage writes',async()=>{
  const h=harness();for(const body of [{channel:'whatsapp',conversationId:'whatsapp_contact',size:17*1024*1024,filename:'v.mp4',mimeType:'video/mp4'},{channel:'whatsapp',conversationId:'instagram_contact',size:10,filename:'v.mp4',mimeType:'video/mp4'}])assert.equal((await h.request('/api/media/upload/session','POST',body)).status,400);
  assert(!h.calls.some(c=>c.url.includes('/storage/v1/')));
});
await test('Chunk assembly preserves all bytes, uploads once and cleans private staging',async()=>{
  const h=harness();const size=1024*1024+7;
  const session=await(await h.request('/api/media/upload/session','POST',{channel:'whatsapp',conversationId:'whatsapp_contact',filename:'complete.mp4',mimeType:'video/mp4',size})).json();assert.equal(session.parts,2);
  for(let i=0;i<2;i++){const form=new FormData();form.set('uploadId',session.uploadId);form.set('index',String(i));form.set('file',new File([new Uint8Array(i?7:1024*1024).fill(i+1)],'part.bin'));const r=await h.request('/api/media/upload/part','POST',form);assert.equal(r.status,200,await r.clone().text());}
  const one=await h.request('/api/media/upload/finish','POST',{uploadId:session.uploadId});assert.equal(one.status,200,await one.clone().text());const first=await one.json();
  const second=await(await h.request('/api/media/upload/finish','POST',{uploadId:session.uploadId})).json();assert.equal(first.mediaId,second.mediaId);
  assert.equal(h.calls.filter(c=>c.url.includes('graph.facebook.com')&&c.url.endsWith('/media')).length,1);
  assert(![...h.storedObjects.keys()].some(k=>k.includes('/staging/')));
  const file=h.storedObjects.get('bormex-crm-media/'+first.storagePath);const bytes=new Uint8Array(await file.arrayBuffer());assert.equal(bytes.length,size);assert.equal(bytes[0],1);assert.equal(bytes.at(-1),2);
});
await test('Incomplete or invalid chunks cannot reach Meta; cancellation removes staging',async()=>{
  const h=harness();const session=await(await h.request('/api/media/upload/session','POST',{channel:'whatsapp',conversationId:'whatsapp_contact',filename:'v.mp4',mimeType:'video/mp4',size:1024*1024+7})).json();
  const f=new FormData();f.set('uploadId',session.uploadId);f.set('index','0');f.set('file',new File([new Uint8Array(5)],'bad.bin'));assert.equal((await h.request('/api/media/upload/part','POST',f)).status,400);
  assert.equal((await h.request('/api/media/upload/finish','POST',{uploadId:session.uploadId})).status,400);assert(!h.calls.some(c=>c.url.includes('graph.facebook.com')));
  assert.equal((await h.request('/api/media/upload/cancel','POST',{uploadId:session.uploadId})).status,200);assert.equal((await h.request('/api/media/upload/finish','POST',{uploadId:session.uploadId})).status,404);
  assert.equal((await h.request('/api/media/upload/finish','POST',{uploadId:'../../private'})).status,400);
});

await test('WhatsApp video uses the uploaded media ID and records only a confirmed send',async()=>{
  const h=harness();const media=await(await h.upload('whatsapp','video/mp4','ready.mp4')).json();
  const r=await h.request('/api/messages','POST',{channel:'whatsapp',conversationId:'whatsapp_contact',to:'521234567890',mediaType:'video',mediaId:media.mediaId,mediaStoragePath:media.storagePath,mediaFilename:'ready.mp4',mediaMimeType:'video/mp4'});
  assert.equal(r.status,200,await r.clone().text());const call=h.calls.find(x=>x.url.includes('graph.facebook.com')&&x.url.endsWith('/messages'));const body=JSON.parse(call.options.body);assert.equal(body.type,'video');assert.equal(body.video.id,'wa-media-id');assert(!body.video.link);assert.equal(h.tables.bormex_messages.size,1);
});
await test('Meta permission rejection is explicit and never becomes an outgoing message',async()=>{
  const h=harness({TEST_SEND_DENIED:true});const before=h.tables.bormex_conversations.get('whatsapp_contact').lastAt;
  const r=await h.request('/api/messages','POST',{channel:'whatsapp',conversationId:'whatsapp_contact',to:'521234567890',text:'Pedido'});
  assert.equal(r.status,403);assert.match((await r.json()).error,/Meta no autorizó/);assert.equal(h.tables.bormex_messages.size,0);assert.equal(h.tables.bormex_conversations.get('whatsapp_contact').lastAt,before);
  const log=h.errorLogs.find(args=>args[0]==='whatsapp_send_rejected');assert(log);const metadata=JSON.parse(log[1]);assert.equal(metadata.code,10);assert(!JSON.stringify(log).includes('521234567890'));assert(!JSON.stringify(log).includes('wa-send'));
});
await test('An empty Meta success response cannot invent a sent message ID',async()=>{
  const h=harness({TEST_SEND_EMPTY:true});const r=await h.request('/api/messages','POST',{channel:'whatsapp',conversationId:'whatsapp_contact',to:'521234567890',text:'Pedido'});assert.equal(r.status,502);assert.equal(h.tables.bormex_messages.size,0);
});

await test('CRM sale preview detects the chat ad and saving preserves its ID and referral',async()=>{
  const h=harness();Object.assign(h.tables.bormex_conversations.get('whatsapp_contact'),{adId:'120123456789001',ad:'Imanes',ctwaClid:'click-origin',attributionSource:'whatsapp_referral'});
  const r=await h.request('/api/sales/attribution?conversationId=whatsapp_contact');assert.equal(r.status,200,await r.clone().text());assert.equal((await r.json()).attribution.adId,'120123456789001');assert.equal(h.tables.bormex_sales.size,0);assert(!h.calls.some(c=>c.url.includes('graph.facebook.com')));
  const saved=await h.request('/api/sales','POST',{id:'sale-test',phone:'521234567890',sourceConversationId:'whatsapp_contact',products:['Imán'],amount:100,date:'2026-10-28'});assert.equal(saved.status,200,await saved.clone().text());const sale=h.tables.bormex_sales.get('sale-test');assert.equal(sale.adId,'120123456789001');assert.equal(sale.ctwaClid,'click-origin');assert.equal(sale.attributionSource,'whatsapp_referral');
});
await test('Partial chat metadata cannot hide an old ad referral beyond the last 100 messages',async()=>{
  const h=harness();h.tables.bormex_conversations.get('whatsapp_contact').campaign='Click-to-WhatsApp';
  h.tables.bormex_messages.set('origin',{id:'origin',conversationId:'whatsapp_contact',adId:'120123456789002',at:'2026-01-01T00:00:00Z',attributionSource:'whatsapp_referral'});
  for(let i=0;i<120;i++)h.tables.bormex_messages.set(`later${i}`,{id:`later${i}`,conversationId:'whatsapp_contact',at:`2026-10-28T12:${String(i%60).padStart(2,'0')}:00Z`});
  h.tables.bormex_leads.set('other-ad',{id:'other-ad',phone:'521234567890',adId:'120123456789099',date:'2026-10-28'});
  const r=await h.request('/api/sales/attribution?conversationId=whatsapp_contact');assert.equal(r.status,200);assert.equal((await r.json()).attribution.adId,'120123456789002');
  assert(h.calls.some(c=>c.url.includes('/bormex_messages?')&&new URL(c.url).searchParams.get('or')?.includes('adId.neq')));
});
await test('A lead ad ID wins over partial chat information and a newer empty lead',async()=>{
  const h=harness();h.tables.bormex_conversations.get('whatsapp_contact').campaign='Parcial';h.tables.bormex_leads.set('older',{id:'older',phone:'521234567890',adId:'120123456789003',date:'2026-10-01'});h.tables.bormex_leads.set('newer',{id:'newer',phone:'521234567890',campaign:'Sin ID',date:'2026-10-28'});
  const r=await h.request('/api/sales/attribution?conversationId=whatsapp_contact');assert.equal((await r.json()).attribution.adId,'120123456789003');
});
await test('Organic chat stays without an invented ad and explicit manual IDs survive',async()=>{
  const h=harness();const preview=await h.request('/api/sales/attribution?conversationId=whatsapp_contact');assert.equal((await preview.json()).attribution,null);
  const r=await h.request('/api/sales','POST',{id:'organic',phone:'521234567890',sourceConversationId:'whatsapp_contact',amount:100,products:['Pin']});assert.equal(r.status,200);assert.equal(h.tables.bormex_sales.get('organic').adId,'');
  const manual=await h.request('/api/sales','POST',{id:'manual',phone:'521234567890',sourceConversationId:'whatsapp_contact',adId:'120123456789004',attributionSource:'manual_ad_id',amount:100});assert.equal(manual.status,200);assert.equal(h.tables.bormex_sales.get('manual').adId,'120123456789004');
});
await test('Explicit source chat excludes a different chat referral and rejects a changed phone',async()=>{
  const h=harness();h.tables.bormex_messages.set('wrong',{id:'wrong',conversationId:'messenger_contact',from:'521234567890',adId:'120123456789999'});
  const r=await h.request('/api/sales/attribution?conversationId=whatsapp_contact');assert.equal((await r.json()).attribution,null);
  const mismatch=await h.request('/api/sales','POST',{id:'wrong-phone',phone:'529876543210',sourceConversationId:'whatsapp_contact',amount:100});assert.equal(mismatch.status,400);assert.equal(h.tables.bormex_sales.size,0);
});
await test('Social ad conversation can be previewed without a WhatsApp number',async()=>{
  const h=harness();Object.assign(h.tables.bormex_conversations.get('instagram_contact'),{phone:'',adId:'120123456789005',attributionSource:'instagram_referral'});const r=await h.request('/api/sales/attribution?conversationId=instagram_contact');assert.equal(r.status,200);assert.equal((await r.json()).attribution.adId,'120123456789005');
});
await test('An explicit different ad cannot inherit another ad name or click ID',async()=>{
  const h=harness();Object.assign(h.tables.bormex_conversations.get('whatsapp_contact'),{adId:'120123456789001',ad:'Otro anuncio',ctwaClid:'other-click'});
  const r=await h.request('/api/sales','POST',{id:'manual-override',phone:'521234567890',sourceConversationId:'whatsapp_contact',adId:'120123456789777',attributionSource:'manual_ad_id',amount:100});assert.equal(r.status,200);const sale=h.tables.bormex_sales.get('manual-override');assert.equal(sale.adId,'120123456789777');assert.equal(sale.ad,'');assert.equal(sale.ctwaClid,'');
});
await test('Sale attribution preview is protected and available to the sales role',async()=>{
  const h=harness();assert.equal((await h.request('/api/sales/attribution?conversationId=whatsapp_contact','GET',undefined,false)).status,401);assert(h.c.isPathAllowed('/api/sales/attribution','GET','sales'));assert.equal((await h.request('/api/sales/attribution?conversationId=missing')).status,404);assert.equal((await h.request('/api/sales/attribution')).status,400);
});

await test('WhatsApp app subscription uses only the configured business and paired sending proof',async()=>{
  const h=harness({WHATSAPP_BUSINESS_ACCOUNT_ID:'bormex-waba',WHATSAPP_SEND_CREDENTIALS_SOURCE:'paired_media',WHATSAPP_MEDIA_ACCESS_TOKEN:'paired-token',WHATSAPP_MEDIA_APP_SECRET:'paired-secret'});
  assert.equal((await h.request('/api/meta/whatsapp/subscribe','POST',{},false)).status,401);assert(!h.c.isPathAllowed('/api/meta/whatsapp/subscribe','POST','sales'));
  const r=await h.request('/api/meta/whatsapp/subscribe','POST',{});assert.equal(r.status,200);assert.equal((await r.json()).ok,true);
  const calls=h.calls.filter(call=>call.url.includes('graph.facebook.com'));assert.equal(calls.length,1);const url=new URL(calls[0].url);assert(url.pathname.endsWith('/bormex-waba/subscribed_apps'));assert(url.searchParams.get('appsecret_proof'));assert.equal(calls[0].options.headers.authorization,'Bearer paired-token');assert(!url.searchParams.has('access_token'));
});

await test('Official provider transport uploads and sends without forwarding Meta tokens or proofs',async()=>{
  const h=harness({WHATSAPP_SEND_TRANSPORT:'dualhook',DUALHOOK_RUNTIME_API_KEY:'dh_live_runtime_test_123456789'});const media=await(await h.upload('whatsapp','video/mp4','video.mp4')).json();
  const r=await h.request('/api/messages','POST',{channel:'whatsapp',conversationId:'whatsapp_contact',to:'521234567890',mediaType:'video',mediaId:media.mediaId,mediaStoragePath:media.storagePath});assert.equal(r.status,200,await r.clone().text());assert.equal(h.tables.bormex_messages.size,1);
  const runtime=h.calls.filter(c=>c.url.includes('api.dualhook.com'));assert.equal(runtime.length,2);const body=JSON.parse(runtime[1].options.body);assert.equal(body.video.id,'123456789123456');assert(!body.phone_number_id);assert(!body.access_token);assert(!h.calls.some(c=>c.url.includes('graph.facebook.com')));
});
await test('Provider downloads keep range headers and never expose a key to Meta or a media URL',async()=>{
  const h=harness({WHATSAPP_SEND_TRANSPORT:'dualhook',DUALHOOK_RUNTIME_API_KEY:'dh_live_runtime_test_123456789'});const r=await h.c.downloadWhatsAppMedia('123456789',new Request('https://crm.test/file',{headers:{range:'bytes=0-3'}}),'video.mp4');assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),'bytes 0-3/8');assert.equal((await r.arrayBuffer()).byteLength,4);
  const calls=h.calls.filter(c=>c.url.includes('dualhook'));assert.equal(calls.length,1);assert.equal(new URL(calls[0].url).pathname,'/v25.0/123456789/content');assert.equal(calls[0].options.headers.get('range'),'bytes=0-3');assert(!h.calls.some(c=>c.url.includes('graph.facebook.com')));
  await assert.rejects(()=>h.c.downloadWhatsAppMedia('https://other.test',new Request('https://crm.test/file'),'file'),e=>e.status===400);assert.equal(h.calls.length,1);
});
await test('Missing provider key cannot fall back to a configured Meta token',async()=>{
  const h=harness({WHATSAPP_SEND_TRANSPORT:'dualhook'});const r=await h.request('/api/messages','POST',{channel:'whatsapp',conversationId:'whatsapp_contact',to:'521234567890',text:'Hola'});assert.equal(r.status,503);assert(!h.calls.some(c=>c.url.includes('graph.facebook.com')||c.url.includes('api.dualhook.com')));
});
await test('An archived upload made with the old app is sent by its private signed file URL',async()=>{
  const h=harness();const media=await(await h.upload('whatsapp','video/mp4','video.mp4')).json();h.env.WHATSAPP_SEND_TRANSPORT='dualhook';h.env.DUALHOOK_RUNTIME_API_KEY='dh_live_runtime_test_123456789';const before=h.calls.length;
  const r=await h.request('/api/messages','POST',{channel:'whatsapp',conversationId:'whatsapp_contact',to:'521234567890',mediaType:'video',mediaId:media.mediaId,mediaStoragePath:media.storagePath});assert.equal(r.status,200,await r.clone().text());const call=h.calls.slice(before).find(c=>c.url.includes('api.dualhook.com'));const body=JSON.parse(call.options.body);assert(body.video.link.startsWith('https://storage.test/'));assert(!body.video.id);assert(!h.calls.slice(before).some(c=>c.url.includes('graph.facebook.com')));
});
await test('A saved video survives a change of native sending app through its private file link',async()=>{
  const h=harness({WHATSAPP_SEND_CREDENTIALS_SOURCE:'paired_media',WHATSAPP_MEDIA_ACCESS_TOKEN:'old-token',WHATSAPP_MEDIA_APP_SECRET:'old-secret'});
  const media=await(await h.upload('whatsapp','video/mp4','video.mp4')).json();h.env.WHATSAPP_SEND_CREDENTIALS_SOURCE='send';h.env.WHATSAPP_SEND_ACCESS_TOKEN='new-token';h.env.WHATSAPP_SEND_APP_SECRET='new-secret';
  const r=await h.request('/api/messages','POST',{channel:'whatsapp',conversationId:'whatsapp_contact',to:'521234567890',mediaType:'video',mediaId:media.mediaId,mediaStoragePath:media.storagePath});assert.equal(r.status,200,await r.clone().text());
  const call=h.calls.findLast(c=>c.url.includes('graph.facebook.com')&&c.url.includes('/messages'));const body=JSON.parse(call.options.body);assert(body.video.link.startsWith('https://storage.test/'));assert(!body.video.id);assert.equal(new Headers(call.options.headers).get('authorization'),'Bearer new-token');
});
await test('An inaccessible sending phone is reported as a credential problem without blaming the recipient',()=>{
  const h=harness();const error=h.c.formatWhatsAppSendError({error:{code:100,error_subcode:33,message:'Unsupported post request'}},{to:'521234567890'});
  assert(error.includes('emisor'));assert(error.includes('credencial'));assert(!error.includes('521234567890'));assert(!error.includes('numero personal'));
});
await test('Text and media explicitly use the configured Messaging Account without caller overrides',async()=>{
  const h=harness({WHATSAPP_BUSINESS_ACCOUNT_ID:'363434497629717'});
  for(const media of [{type:'',url:''},{type:'video',url:'',id:'123456789'}]){
    await h.c.sendWhatsAppMessage('521234567890','Prueba',media);
    const call=h.calls.at(-1);assert.equal(JSON.parse(call.options.body).messaging_account_id,'363434497629717');
  }
  await h.c.postWhatsAppMessage('wa123','wa-send',{messaging_account_id:'other',type:'text'});
  assert.equal(JSON.parse(h.calls.at(-1).options.body).messaging_account_id,'363434497629717');
});
await test('Provider key is excluded from Meta diagnostics and webhook-management requests',async()=>{
  const h=harness({WHATSAPP_SEND_TRANSPORT:'dualhook',DUALHOOK_RUNTIME_API_KEY:'dh_live_runtime_test_123456789'});const d=await h.c.metaMessagingCredentialStatus();assert.equal(d.whatsapp_send.transport,'dualhook');assert.equal(d.whatsapp_send.configured,true);
  assert(!h.calls.some(c=>c.url.includes(h.env.DUALHOOK_RUNTIME_API_KEY)||[...new Headers(c.options.headers).values()].some(value=>value.includes(h.env.DUALHOOK_RUNTIME_API_KEY))));
  const before=h.calls.length;const r=await h.request('/api/meta/whatsapp/subscribe','POST',{});assert.equal(r.status,400);assert.equal(h.calls.length,before);
});

await test('WhatsApp receipts accept only the configured business phone/account and valid provider states',()=>{
  const h=harness({WHATSAPP_BUSINESS_ACCOUNT_ID:'waba-test'});
  const payload={entry:[{id:'waba-test',changes:[{field:'messages',value:{metadata:{phone_number_id:'wa123'},statuses:[
    {id:'valid',status:'delivered',timestamp:'1793290000'},
    {id:'failure',status:'failed',timestamp:'1793290001',errors:[{code:131047,message:'untrusted provider text'}]},
    {id:'bad-time',status:'read',timestamp:'not-a-time'},{id:'bad-state',status:'deleted',timestamp:'1793290000'}
  ]}}]}]};
  const receipts=h.c.extractWhatsAppReceipts(payload);assert.equal(receipts.length,2);assert.equal(receipts[0].deliveredAt,'2026-10-29T16:06:40.000Z');assert.match(receipts[1].deliveryError.message,/24 horas.*manualmente desde WhatsApp/);assert(!JSON.stringify(receipts).includes('untrusted provider text'));
  payload.entry[0].id='another-business';assert.equal(h.c.extractWhatsAppReceipts(payload).length,0);
  payload.entry[0].id='waba-test';payload.entry[0].changes[0].value.metadata.phone_number_id='another-phone';assert.equal(h.c.extractWhatsAppReceipts(payload).length,0);
});
await test('Signed delivery callbacks persist receipts without creating conversations, leads, or sending another message',async()=>{
  const h=harness({WHATSAPP_SEND_APP_SECRET:'new-app-secret'});
  const body={entry:[{changes:[{field:'messages',value:{metadata:{phone_number_id:'wa123'},statuses:[{id:'message-from-api',status:'read',timestamp:'1793290000'}]}}]}]};
  const key=await webcrypto.subtle.importKey('raw',new TextEncoder().encode('new-app-secret'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const digest=await webcrypto.subtle.sign('HMAC',key,new TextEncoder().encode(JSON.stringify(body)));const signature='sha256='+Buffer.from(digest).toString('hex');
  const unsigned=await h.request('/webhooks/whatsapp','POST',body,false);assert.equal(unsigned.status,200);assert.equal((await unsigned.json()).receipts,0);
  const r=await h.request('/webhooks/whatsapp','POST',body,false,{'x-hub-signature-256':signature});assert.equal(r.status,200,await r.clone().text());assert.equal((await r.json()).receipts,1);
  const rpc=h.calls.find(x=>x.url.endsWith('/rpc/bormex_store_whatsapp_messages'));assert(rpc);const sent=JSON.parse(rpc.options.body);assert.equal(sent.p_receipts,true);assert.equal(sent.p_messages[0].id,'message-from-api');assert.equal(sent.p_messages[0].status,'read');
  assert.equal(h.tables.bormex_conversations.size,3);assert.equal(h.tables.bormex_messages.size,0);assert.equal(h.tables.bormex_leads.size,0);assert(!h.calls.some(x=>x.url.includes('graph.facebook.com')));
});


function faqHarness(overrides={}) {
  const h=harness({WHATSAPP_BUSINESS_ACCOUNT_ID:'363434497629717',WHATSAPP_SEND_APP_SECRET:'faq-secret',...overrides});
  h.tables.bormex_settings.set('whatsappAdsFaq',{enabled:true,activatedAt:new Date(Date.now()-60000).toISOString(),phoneNumberId:'wa123',wabaId:'363434497629717'});
  h.faqPhone='525512345678';h.faqCid='whatsapp_'+h.faqPhone;
  h.faqPayload=(message={},field='messages')=>({object:'whatsapp_business_account',entry:[{id:'363434497629717',changes:[{field,value:{metadata:{phone_number_id:'wa123',display_phone_number:'522211738150'},messages:[{id:'faq-in-1',from:h.faqPhone,timestamp:String(Math.floor(Date.now()/1000)),type:'text',text:{body:'Quiero información'},referral:{source_type:'ad',source_id:'120123456789001',ctwa_clid:'real-click'},...message}]}}]}]});
  h.faqPost=async(payload,signed=true)=>{
    const raw=JSON.stringify(payload),signature='sha256='+Buffer.from(await webcrypto.subtle.sign('HMAC',await webcrypto.subtle.importKey('raw',new TextEncoder().encode('faq-secret'),{name:'HMAC',hash:'SHA-256'},false,['sign']),new TextEncoder().encode(raw))).toString('hex');
    return h.request('/webhooks/whatsapp','POST',payload,false,signed?{'x-hub-signature-256':signature}:{});
  };
  h.faqSends=()=>h.calls.filter(c=>new URL(c.url).hostname==='graph.facebook.com'&&new URL(c.url).pathname.endsWith('/messages')&&c.method==='POST');
  return h;
}
const shippingText='Para preparar tu guía de envío, completa los datos de quien recibe el paquete.';
const browserKey='a'.repeat(64), nativeKey='bmx1.'+'b'.repeat(64);
function formHarness(options={}) {
  const h=faqHarness(options);
  const chat={id:h.faqCid,channel:'whatsapp',phone:h.faqPhone,name:'Prueba',unread:0};
  h.tables.bormex_conversations.set(chat.id,chat);
  h.tables.bormex_messages.set('recent',{id:'recent',channel:'whatsapp',direction:'inbound',
    conversationId:chat.id,from:chat.phone,text:'Hola',at:new Date(Date.now()-60000).toISOString()});
  h.prepared=[];h.received=[];
  h.c.prepareShippingFlow=async (input,services)=>{
    const auth=await services.flowAuth();
    assert.equal(auth.token,'wa-send'); assert.match(auth.proof,/^[a-f0-9]{64}$/);
    assert.equal((await services.findChat(chat.id)).phone,chat.phone);
    h.prepared.push(input);
    return {flowId:'1234',flowToken:nativeKey,...(input.confirmUtility?{reference:utilityReference}:{})};
  };
  h.c.receiveShippingFlow=async input=>{h.received.push(input);return {accepted:true};};
  h.sendForm=(extra={},headers={})=>h.request('/api/messages','POST',{channel:'whatsapp',conversationId:chat.id,
    to:chat.phone, name:'Prueba',text:shippingText,shippingFlow:{token:browserKey},...extra},true,headers);
  const response_json=JSON.stringify({flow_token:nativeKey,email:'ficticio@example.test',phone:'5500000000',
    postalCode:'06000',street:'Calle de Prueba 123',name:'Nombre privado',city:'Cuauhtémoc',colony:'Centro',
    state:'Ciudad de México',reference:'Puerta roja',interior:'2',company:'',extra:'ignore'});
  h.formPayload=(message={},field='messages')=>h.faqPayload({id:'wamid.flow',from:'521'+h.faqPhone.slice(2),
    context:{id:'wamid.sent'},type:'interactive',text:undefined,interactive:{type:'nfm_reply',
      nfm_reply:{name:'flow',body:'Sent',response_json}},...message},field);
  return h;
}

const utilityName='bormex_solicitud_envio_folio_v1';
const marketingName='bormex_datos_envio_v1';
const marketingConsent={confirmMarketing:true,recipientOptIn:true};
const marketingForm={shippingFlow:{token:browserKey,...marketingConsent}};
const utilityReference='BMX-8D723A65';
const utilityText='Para generar la guía de tu solicitud de envío {{1}} de Bormex, completa la dirección de entrega y los datos de quien recibe el paquete.';
const paidForm={shippingFlow:{token:browserKey,confirmUtility:true}};
function utilityFixture(h,flowId='1234') {
  const fetch=h.c.fetch,account=h.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  const fixture={
    rows:[{name:utilityName,language:'es_MX',category:'UTILITY',status:'APPROVED',components:[
      {type:'HEADER',format:'TEXT',text:'Datos de envío'},
      {type:'BODY',text:utilityText},
      {type:'BUTTONS',buttons:[{type:'FLOW',text:'Completar datos',flow_id:flowId,flow_action:'NAVIGATE',navigate_screen:'CONTACTO'}]},
    ]}],
    health:{id:account,health_status:{entities:[{entity_type:'WABA',can_send_message:'AVAILABLE',errors:[]}]}},
    healthChecks:0,templateChecks:0,marketingChecks:0,
  };
  const marketing=structuredClone(fixture.rows[0]);
  marketing.name=marketingName;marketing.category='MARKETING';marketing.components[1].text=shippingText;
  fixture.marketing=[marketing];
  h.c.fetch=async(input,options={})=>{
    const url=new URL(input);
    const catalog=url.pathname.endsWith('/'+account+'/message_templates');
    const health=url.pathname.endsWith('/'+account) && url.searchParams.get('fields')==='health_status';
    if(!catalog&&!health)return fetch(input,options);
    assert.equal(url.hostname,'graph.facebook.com');assert.equal(options.method||'GET','GET');
    assert.equal(options.redirect,'error');assert.equal(options.headers.authorization,'Bearer wa-send');
    assert(!url.searchParams.has('access_token'));
    if(catalog){
      if(url.searchParams.get('name')===marketingName){
        fixture.marketingChecks++;
        return Response.json({data:fixture.marketing});
      }
      assert.equal(url.searchParams.get('name'),utilityName);
      fixture.templateChecks++;fixture.onCheck?.();
      if(fixture.utilityError)return Response.json({}, {status:503});
      return Response.json({data:fixture.rows});
    }
    fixture.healthChecks++;return Response.json(fixture.health);
  };
  return fixture;
}
function closedFormHarness(env={}) {
  const h=formHarness(env);
  h.tables.bormex_messages.get('recent').at=new Date(Date.now()-28*3600000).toISOString();
  h.utility=utilityFixture(h);
  return h;
}
function marketingHarness(env={}) {
  const h=closedFormHarness(env);
  h.utility.rows[0].status='PENDING';
  return h;
}
await test('Guías: marketing confirmado por separado, con autorización del cliente, remite solo el botón sin parámetros de cuerpo',async()=>{
  for(const sales of [false,true]){
    const h=marketingHarness(),device=sales?{deviceToken:'c'.repeat(64)}:{};
    const data=await accepted(await h.sendForm({shippingFlow:{...marketingForm.shippingFlow,...device}},
      sales?{authorization:'Basic '+btoa('panel:1234')}:{}));
    assert.deepEqual(structuredClone(h.prepared),[{token:browserKey,to:h.faqPhone,conversationId:h.faqCid,
      role:sales?'sales':'ads',confirmMarketing:true,...device}]);
    assert.equal(h.utility.templateChecks,1);assert.equal(h.utility.marketingChecks,1);assert.equal(h.utility.healthChecks,1);
    assert.equal(h.faqSends().length,1);
    assert.deepEqual(JSON.parse(h.faqSends()[0].options.body),{
      messaging_account_id:h.env.WHATSAPP_BUSINESS_ACCOUNT_ID,messaging_product:'whatsapp',recipient_type:'individual',to:h.faqPhone,
      type:'template',template:{name:marketingName,language:{code:'es_MX'},components:[
        {type:'button',sub_type:'flow',index:'0',parameters:[{type:'action',action:{flow_token:nativeKey}}]},
      ]},
    });
    const sent=data.messages[0];
    assert.equal(sent.text,shippingText);assert.equal(sent.shippingFlow,true);assert.equal(sent.shippingFlowMarketing,true);
    const archived=JSON.stringify([data,h.calls.filter(c=>!c.url.includes('graph.facebook.com')).map(c=>c.options.body),h.errorLogs]);
    for(const value of [nativeKey,browserKey,'c'.repeat(64),'envio.html','confirmMarketing','recipientOptIn','shippingFlowUtility']){
      assert(!archived.includes(value));
    }
  }
});

await test('Guías: el modo de marketing exige las dos confirmaciones booleanas sin mezclar plantillas',async()=>{
  const h=marketingHarness();
  for(const choice of [
    {confirmMarketing:true},{recipientOptIn:true},{confirmMarketing:'true',recipientOptIn:true},
    {confirmMarketing:true,recipientOptIn:'true'},{confirmMarketing:true,recipientOptIn:false},
    {...marketingConsent,confirmUtility:true},{...marketingConsent,confirmUtility:false},
    {...marketingConsent,deviceToken:'invalid'},{...marketingConsent,name:marketingName},{confirmUtility:true,recipientOptIn:true},
  ]){
    assert.equal((await h.sendForm({shippingFlow:{token:browserKey,...choice}})).status,400);
  }
  assert.equal((await h.sendForm(marketingForm,{authorization:'Basic '+btoa('panel:1234')})).status,403);
  assert.equal((await h.sendForm()).status,409);
  assert.equal(h.prepared.length,0);assert.equal(h.utility.marketingChecks,0);assert.equal(h.utility.healthChecks,0);
  assert.equal((await h.sendForm(paidForm)).status,409);
  assert.equal(h.utility.marketingChecks,0);assert.equal(h.faqSends().length,0);
});

await test('Guías: si se aprueba servicio al confirmar marketing, solicita actualizar y no cambia de categoría',async()=>{
  const h=marketingHarness(),services=h.c.shippingServices();
  assert.deepEqual(structuredClone(await services.flowOptions('1234')),{utilityStatus:'pending',marketingStatus:'approved'});
  assert.equal(h.utility.healthChecks,1);
  h.utility.rows[0].status='APPROVED';
  const r=await h.sendForm(marketingForm);
  assert.equal(r.status,409);assert.match((await r.json()).error,/servicio.*Actualizar/);
  assert.equal(h.utility.healthChecks,2);assert.equal(h.faqSends().length,0);
  h.utility.utilityError=true;
  assert.equal((await h.sendForm(marketingForm)).status,409);
  assert.equal(h.faqSends().length,0);
});

await test('Guías: cambios en la plantilla de marketing, su botón o la facturación detienen el envío',async()=>{
  for(const [expected,mutate] of [
    ['unavailable',r=>r.category='UTILITY'],['pending',r=>r.status='PENDING'],['unavailable',r=>r.status='PAUSED'],
    ['unavailable',r=>r.name=utilityName],['unavailable',r=>r.language='es'],
    ['unavailable',r=>r.components[0].text='Otro'],['unavailable',r=>r.components[1].text=utilityText],
    ['unavailable',r=>r.components[2].buttons.push({type:'URL'})],['unavailable',(r,b)=>b.type='URL'],
    ['unavailable',(r,b)=>b.flow_id='98765'],['unavailable',(r,b)=>b.flow_action='DATA_EXCHANGE'],
    ['unavailable',(r,b)=>b.navigate_screen='OTRA'],['unavailable',(r,b)=>b.text='Otro'],
    ['billing',(r,b,waba)=>waba.errors=[{error_code:141006}]],
  ]){
    const h=marketingHarness(),services=h.c.shippingServices(),row=h.utility.marketing[0];
    assert.equal(await services.flowMarketing('1234'),'approved');
    mutate(row,row.components[2].buttons[0],h.utility.health.health_status.entities[0]);
    assert.equal(await services.flowMarketing('1234'),expected);
    const res=await h.sendForm(marketingForm);
    assert.equal(res.status,409);assert.equal((await res.json()).uncertain,false);
    assert.equal(h.faqSends().length,0);
  }
});

await test('Guías: plazo, reintentos y rechazos al enviar con la plantilla de marketing',async()=>{
  for(const atStart of [false,true]){
    const h=marketingHarness();
    const reopen=()=>{h.tables.bormex_messages.get('recent').at=new Date().toISOString();};
    if(atStart)reopen();else h.utility.onCheck=reopen;
    const res=await h.sendForm(marketingForm);
    assert.equal(res.status,409);assert.match((await res.json()).error,/Actualizar/);
    assert.equal(h.faqSends().length,0);assert.equal(h.utility.healthChecks,atStart?0:1);
  }
  for(const flag of ['TEST_SEND_DENIED','TEST_SEND_WINDOW','TEST_SEND_EMPTY']){
    const h=marketingHarness({[flag]:true}),res=await h.sendForm(marketingForm);
    assert.equal(res.ok,false);assert.equal((await res.json()).uncertain,flag==='TEST_SEND_EMPTY');
    assert.equal(h.faqSends().length,1);assert.equal(h.tables.bormex_messages.size,1);
    assert.equal(JSON.parse(h.faqSends()[0].options.body).template.name,marketingName);
  }
});

await test('Guías: tras 28 horas puede enviarse la plantilla de servicio confirmada con el botón nativo y un solo envío',async()=>{
  for(const sales of [false,true]){
    const h=closedFormHarness(), device=sales?{deviceToken:'d'.repeat(64)}:{};
    const send=()=>h.sendForm({shippingFlow:{...paidForm.shippingFlow,...device}},
      sales?{authorization:'Basic '+btoa('panel:1234')}:{});
    const data=await accepted(await send());
    assert.deepEqual(structuredClone(h.prepared),[{token:browserKey,to:h.faqPhone,conversationId:h.faqCid,
      role:sales?'sales':'ads',confirmUtility:true,...device}]);
    assert.equal(h.utility.templateChecks,1);assert.equal(h.utility.healthChecks,1);
    assert.equal(h.faqSends().length,1);
    assert.deepEqual(JSON.parse(h.faqSends()[0].options.body),{
      messaging_account_id:h.env.WHATSAPP_BUSINESS_ACCOUNT_ID,messaging_product:'whatsapp',recipient_type:'individual',to:h.faqPhone,
      type:'template',template:{name:utilityName,language:{code:'es_MX'},components:[
        {type:'body',parameters:[{type:'text',text:utilityReference}]},
        {type:'button',sub_type:'flow',index:'0',parameters:[{type:'action',action:{flow_token:nativeKey}}]},
      ]},
    });
    const sent=data.messages[0];assert.equal(sent.text,utilityText.replace('{{1}}',utilityReference));assert.equal(sent.type,'interactive');
    assert.equal(data.conversations[0].lastMessage,sent.text);
    assert.equal(sent.shippingFlow,true);assert.equal(sent.shippingFlowUtility,true);
    const history=JSON.stringify([data,h.calls.filter(c=>!c.url.includes('graph.facebook.com')).map(c=>c.options.body),h.errorLogs]);
    for(const value of [nativeKey,browserKey,'flow_token','envio.html','d'.repeat(64)])assert(!history.includes(value));
  }
});

await test('Guías: la plantilla usa únicamente el folio de la solicitud verificado por el servidor',async()=>{
  const h=closedFormHarness();
  assert.equal((await h.sendForm({shippingFlow:{...paidForm.shippingFlow,reference:utilityReference}})).status,400);
  for(const reference of [undefined,null,'','BMX-123','BMX-123456789','BMX-abcdef11','BMX-1234567Z',[utilityReference]]){
    h.c.prepareShippingFlow=async()=>({flowId:'1234',flowToken:nativeKey,reference});
    const response=await h.sendForm(paidForm);
    assert.equal(response.status,409);
    assert.match((await response.json()).error,/folio/);
  }
  assert.equal(h.faqSends().length,0);assert.equal(h.utility.templateChecks,0);
});

await test('Guías: sin consentimiento exacto o sin sesión autorizada no hay cargo ni consulta de plantillas',async()=>{
  const h=closedFormHarness();
  const expired=await h.sendForm();
  assert.equal(expired.status,409);assert.equal((await expired.json()).code,131047);
  for(const fields of [{confirmUtility:1},{confirmUtility:'true'},{confirmUtility:false},{deviceToken:'d'.repeat(64)},
      {confirmUtility:true,deviceToken:'short'},{confirmUtility:true,flow_id:'1234'},{confirmUtility:true,name:utilityName}]){
    assert.equal((await h.sendForm({shippingFlow:{token:browserKey,...fields}})).status,400);
  }
  for(const change of [{mediaTemplate:{}},{text:'otro'},{to:'525564568890'},{replyToId:'recent'},{mediaId:'1234'},{shareLink:true}]){
    assert.equal((await h.sendForm({...paidForm,...change})).status,400);
  }
  assert.equal((await h.sendForm(paidForm,{authorization:'Basic '+btoa('panel:1234')})).status,403);
  assert.equal((await h.sendForm(paidForm,{authorization:''})).status,401);
  h.env.WHATSAPP_SEND_TRANSPORT='dualhook';
  assert.equal((await h.sendForm(paidForm)).status,403);
  assert.equal(h.faqSends().length,0);assert.equal(h.prepared.length,0);assert.equal(h.utility.templateChecks,0);
});

await test('Guías: el ID de Meta puede venir en texto o entero seguro y debe coincidir exactamente',async()=>{
  const h=closedFormHarness(),button=h.utility.rows[0].components[2].buttons[0],services=h.c.shippingServices();
  for(const id of ['7283676012345678',7283676012345678,Number.MAX_SAFE_INTEGER,'9007199254740993']){
    button.flow_id=id;
    assert.equal(await services.flowUtility(String(id)),'approved');
    assert.equal(await services.flowUtility('0'+id),'unavailable');
  }
  for(const id of [Number.MAX_SAFE_INTEGER+1,['1234'],1234.5]){
    button.flow_id=id;
    assert.equal(await services.flowUtility(String(id)),'unavailable');
  }
  button.flow_id='1234';
  assert.equal(await services.flowUtility(['1234']),'unavailable');
  assert.equal(h.faqSends().length,0);
});

await test('Guías: cambios de estado, categoría, textos, botón, facturación y flujo se vuelven a comprobar al enviar',async()=>{
  for(const [expected,mutate] of [
    ['pending',row=>row.status='PENDING'],
    ['unavailable',row=>row.category='MARKETING'],
    ['unavailable',row=>row.status='PAUSED'],
    ['unavailable',row=>row.name='otra'],
    ['unavailable',row=>row.language='es'],
    ['unavailable',row=>row.components[0].text='Otro encabezado'],
    ['unavailable',row=>row.components[0].format='IMAGE'],
    ['unavailable',row=>row.components[1].text='Texto diferente'],
    ['unavailable',row=>row.components[1].text=shippingText],
    ['unavailable',row=>row.components[1].text=utilityText.replace('{{1}}','{{2}}')],
    ['unavailable',row=>row.components.push({type:'FOOTER',text:'Extra'})],
    ['unavailable',(row,button)=>button.text='Otro texto'],
    ['unavailable',(row,button)=>button.type='URL'],
    ['unavailable',(row,button)=>button.flow_id='9876'],
    ['unavailable',(row,button)=>button.flow_action='DATA_EXCHANGE'],
    ['unavailable',(row,button)=>button.navigate_screen='DOMICILIO'],
    ['unavailable',row=>row.components[2].buttons.push({type:'URL'})],
    ['unavailable',(row,button,waba)=>waba.can_send_message='BLOCKED'],
    ['billing',(row,button,waba)=>waba.errors=[{error_code:141006,error_description:'billing-private'}]],
    ['billing',(row,button,waba)=>waba.errors=[{error_code:131042,error_description:'billing-private'}]],
  ]){
    const h=closedFormHarness(),row=h.utility.rows[0],services=h.c.shippingServices();
    assert.equal(await services.flowUtility('1234'),'approved');
    mutate(row,row.components[2].buttons[0],h.utility.health.health_status.entities[0]);
    assert.equal(await services.flowUtility('1234'),expected);
    const res=await h.sendForm(paidForm);assert.equal(res.status,409);
    const problem=await res.json();
    assert.equal(problem.uncertain,false);assert.doesNotMatch(problem.error,/billing-private|enlace|https:/i);
    assert.equal(h.utility.templateChecks,3);assert.equal(h.utility.healthChecks,3);
    assert.equal(h.faqSends().length,0);assert.equal(h.tables.bormex_messages.size,1);
  }
});

await test('Guías: una ventana abierta o desconocida, incluso si cambia durante la consulta, cancela el envío de pago',async()=>{
  for(const atStart of [true,false])for(const unknown of [true,false]){
    const h=closedFormHarness();
    const changed=()=>{
      if(unknown)h.env.TEST_WINDOW_UNAVAILABLE=true;
      else h.tables.bormex_messages.get('recent').at=new Date(Date.now()-12000).toISOString();
    };
    if(atStart)changed();else h.utility.onCheck=changed;
    const res=await h.sendForm(paidForm);
    assert.equal(res.status,409);assert.match((await res.json()).error,/Actualizar/);
    assert.equal(h.utility.templateChecks,atStart?0:1);
    assert.equal(h.faqSends().length,0);
    if(!unknown){
      await accepted(await h.sendForm());
      assert.equal(h.faqSends().length,1);
      assert.equal(JSON.parse(h.faqSends()[0].options.body).type,'interactive');
      assert.equal(h.utility.templateChecks,atStart?0:1);
    }
  }
});
await test('Guías: con plantilla rechazada o sin acuse de Meta, nunca reintentar ni mandar texto o enlace',async()=>{
  for(const flag of ['TEST_SEND_DENIED','TEST_SEND_WINDOW','TEST_SEND_EMPTY']){
    const h=closedFormHarness({[flag]:true}),res=await h.sendForm(paidForm);
    assert.equal(res.ok,false);
    const error=await res.json();
    assert.equal(error.uncertain,flag==='TEST_SEND_EMPTY');assert.doesNotMatch(error.error,/enlace|https:/i);
    assert.equal(h.faqSends().length,1);assert.equal(h.tables.bormex_messages.size,1);
    assert(!String(h.errorLogs).includes(nativeKey));
  }
});
await test('Un texto literal con apariencia de evento abre el plazo si Meta lo identifica como texto',async()=>{
  for(const text of ['[status]','[system]','[reaction]','Reaccionó 👍']){
    const h=closedFormHarness();
    const recent={id:'literal',from:h.faqPhone,direction:'inbound',conversationId:h.faqCid,channel:'whatsapp',
      text,at:new Date(Date.now()-2000).toISOString()};
    h.tables.bormex_messages.set(recent.id,recent);
    const window=async()=>accepted(await h.request('/api/conversations/'+h.faqCid+'/window'));
    assert.equal((await window()).open,false);
    recent.type='text';
    assert.equal((await window()).open,true);
    assert.equal((await h.sendForm(paidForm)).status,409);
    assert.equal(h.faqSends().length,0);
    await accepted(await h.sendForm());assert.equal(h.faqSends().length,1);
    assert.equal(JSON.parse(h.faqSends()[0].options.body).type,'interactive');
  }
});

await test('Guías: solo el servidor prepara la tarjeta nativa y los datos privados no llegan al historial',async()=>{
  for(const sales of [false,true]){
    const h=formHarness({SALES_PANEL_PASSWORD:'ventas-prueba'});
    const res=await h.sendForm({},sales?{authorization:'Basic '+btoa('panel:ventas-prueba')}:{});
    assert.equal(res.status,200);
    assert.deepEqual(structuredClone(h.prepared),[{token:browserKey,to:h.faqPhone,conversationId:h.faqCid,role:sales?'sales':'ads'}]);
    assert.equal(h.faqSends().length,1);
    const body=JSON.parse(h.faqSends()[0].options.body);
    assert.equal(body.to,h.faqPhone);assert.equal(body.type,'interactive');
    assert.equal(body.interactive.type,'flow');assert.equal(body.interactive.body.text,shippingText);
    assert.deepEqual(body.interactive.action,{name:'flow',parameters:{flow_message_version:'3',flow_id:'1234',
      flow_token:nativeKey,mode:'published',flow_cta:'Completar datos',flow_action:'navigate',flow_action_payload:{screen:'CONTACTO'}}});
    assert(!JSON.stringify(body).includes(browserKey));
    const delta=await res.json();
    assert.equal(delta.messages[0].type,'interactive');assert.equal(delta.messages[0].shippingFlow,true);
    const history=JSON.stringify([delta,h.calls.filter(call=>!call.url.includes('graph.facebook.com')),h.errorLogs]);
    for(const value of [browserKey,nativeKey,'flow_token','envio.html'])assert(!history.includes(value));
  }
});
await test('Guías: chat, ventana, formato, canal y vigencia impiden enviar tarjetas equivocadas o plantillas',async()=>{
  const h=formHarness();
  for(const changed of [{to:'525576543210'}, {conversationId:'whatsapp_525576543210'},{text:'otro'},
    {shippingFlow:{token:browserKey,flow_id:'9'}},{shippingFlow:{token:nativeKey}},{mediaId:'1234'},
    {replyToId:'recent'},{shareLink:true},{channel:'instagram'},{mediaTemplate:{}}]){
    assert.equal((await h.sendForm(changed)).status,400);
  }
  h.tables.bormex_messages.get('recent').at=new Date(Date.now()-25*3600000).toISOString();
  const closed=await h.sendForm();
  assert.equal(closed.status,409);assert.equal((await closed.json()).code,131047);
  h.tables.bormex_messages.delete('recent');
  assert.equal((await h.sendForm()).status,409);
  assert.equal(h.prepared.length,0);assert.equal(h.faqSends().length,0);
  for(const status of [409,503]){
    const denied=formHarness();
    denied.c.prepareShippingFlow=async()=>{throw Object.assign(new Error(browserKey),{status});};
    const rejection=await denied.sendForm();
    assert.equal(rejection.status,status);assert.equal(denied.faqSends().length,0);
    assert(![await rejection.text(),String(denied.errorLogs)].join('').includes(browserKey));
  }
});
await test('Guías: un envío rechazado o no confirmado no dispara reintentos, texto ni enlace alternativo',async()=>{
  for(const flag of ['TEST_SEND_DENIED','TEST_SEND_EMPTY','TEST_SEND_WINDOW']){
    const h=formHarness({[flag]:true}),res=await h.sendForm();
    assert.equal(res.ok,false);assert.equal((await res.json()).uncertain,flag==='TEST_SEND_EMPTY');
    assert.equal(h.faqSends().length,1);assert.equal(h.tables.bormex_messages.size,1);
    assert(!String(h.errorLogs).includes(nativeKey));
  }
});
await test('Guías: webhook firmado, códigos postales, privacidad, idempotencia y ninguna automatización',async()=>{
  const h=formHarness();
  for(let n=0;n<2;n++) assert.equal((await h.faqPost(h.formPayload())).status,200);
  const input=h.received[0];
  assert.equal(input.conversationId,h.faqCid);assert.equal(input.from,h.faqPhone);
  assert.equal(input.messageId,'wamid.flow');assert.equal(input.contextId,'wamid.sent');
  assert.equal(input.token,nativeKey);assert.equal(input.address.postalCode,'06000');
  assert.equal(Object.keys(input.address).length,11);assert(!('extra' in input.address));
  assert.equal(h.tables.bormex_messages.size,2);assert.equal(h.tables.bormex_conversations.get(h.faqCid).unread,1);
  assert.match(h.tables.bormex_messages.get('wamid.flow').text,/Datos de envío recibidos/);
  assert.equal(h.faqSends().length,0);assert.equal(h.faqDispatches.size,0);assert.equal(h.tables.bormex_leads.size,0);
  const saved=JSON.stringify([h.calls,h.errorLogs]);
  for(const value of [nativeKey,'Calle de Prueba','Nombre privado','ficticio@example.test','response_json'])assert(!saved.includes(value));
});
await test('Guías: sin firma, cuenta equivocada, eco, historial o respuesta ajena no actualizan domicilios',async()=>{
  for(const mode of ['unsigned','other-phone','other-waba','echo','history','other-flow','malformed','wrong-name','other-object']){
    const h=formHarness(),body=h.formPayload({},mode==='history'?'history':'messages'),entry=body.entry[0],value=entry.changes[0].value;
    const message=value.messages[0],reply=message.interactive.nfm_reply;
    if(mode==='other-phone')value.metadata.phone_number_id='other';
    if(mode==='other-waba')entry.id='other';
    if(mode==='other-object')body.object='page';
    if(mode==='echo')message.from_me=true;
    if(mode==='other-flow')reply.response_json=reply.response_json.replace(nativeKey,browserKey);
    if(mode==='malformed')reply.response_json='{'+nativeKey;
    if(mode==='wrong-name')reply.name='address_message';
    assert.equal((await h.faqPost(body,mode!=='unsigned')).status,200);
    assert.equal(h.received.length,0);assert.equal(h.faqSends().length,0);
    if(['other-flow','wrong-name','malformed'].includes(mode)){
      assert.match(h.tables.bormex_messages.get('wamid.flow').text,/Respuesta de formulario/);
    }
    assert(!JSON.stringify([h.calls,h.errorLogs]).includes(nativeKey));
  }
});
await test('Guías: fallo transitorio pide reintento sin exponer la respuesta, vencido muestra aviso al operador',async()=>{
  const h=formHarness(),receive=h.c.receiveShippingFlow;
  h.c.receiveShippingFlow=async()=>{throw new Error(nativeKey);};
  const retry=await h.faqPost(h.formPayload());
  assert.equal(retry.status,503);assert(![await retry.text(),String(h.errorLogs)].join('').includes(nativeKey));
  assert.equal(h.tables.bormex_messages.size,1);
  h.c.receiveShippingFlow=receive;
  assert.equal((await h.faqPost(h.formPayload())).status,200);
  assert.equal(h.tables.bormex_messages.size,2);
  h.c.receiveShippingFlow=async()=>({accepted:false});
  assert.equal((await h.faqPost(h.formPayload({id:'wamid.rejected'}))).status,200);
  assert.match(h.tables.bormex_messages.get('wamid.rejected').text,/No se guardaron.*Guías/);
});

await test('Guías: una revocación en el lote o anterior a la respuesta protege también el domicilio',async()=>{
  for(const sameBatch of [false,true]){
    const h=formHarness(),body=h.formPayload(),messages=body.entry[0].changes[0].value.messages;
    const remove={type:'revoke',id:'wamid.remove',from:h.faqPhone,timestamp:messages[0].timestamp,revoke:{original_message_id:'wamid.flow'}};
    if(sameBatch) messages.push(remove);
    else assert.equal((await h.faqPost(h.faqPayload(remove))).status,200);
    assert.equal((await h.faqPost(body)).status,200);
    assert.equal(h.received.length,0);assert.equal(h.faqSends().length,0);
  }
});

await test('Guías: un borrador web de una PC desactualizada no puede enviarse a WhatsApp',async()=>{
  const h=formHarness();
  const old='Completa tus datos\nhttps://bormex-edergustavo.github.io/bormex-ads-crm/envio.html#'+browserKey;
  const res=await h.sendForm({shippingFlow:undefined,text:old});
  assert.equal(res.status,409);
  assert(!JSON.stringify(await res.json()).includes(browserKey));
  assert.equal(h.faqSends().length,0);
});

for (const mode of ['directo','servicio','marketing']) await test('Guías: de la solicitud al domicilio del chat, simulando solo Graph y Postgres, '+mode,async()=>{
  const utility=mode==='servicio',marketing=mode==='marketing';
  const h=formHarness({WHATSAPP_BUSINESS_ACCOUNT_ID:utility?'432200019':marketing?'432200020':'432200018'});
  if(utility || marketing) {
    h.tables.bormex_messages.get('recent').at=new Date(Date.now()-28*3600000).toISOString();
    const templates=utilityFixture(h,7283676012345678);
    if(marketing)templates.rows[0].status='PENDING';
  }
  const original=h.c.fetch;
  h.c.prepareShippingFlow=shipping.prepareShippingFlow;
  h.c.receiveShippingFlow=shipping.receiveShippingFlow;
  let pending,latest,hash,reads=0,writes=0;
  h.c.fetch=async(input,options={})=>{
    const url=new URL(input);
    if(url.hostname==='graph.facebook.com' && url.pathname.endsWith('/flows')){
      reads++;
      assert.equal(options.headers.Authorization,'Bearer wa-send');
      assert.match(url.searchParams.get('appsecret_proof'),/^[0-9a-f]{64}$/);
      return Response.json({data:[{name:'Bormex - Datos de envio CRM v1',id:'7283676012345678',status:'PUBLISHED',
        validation_errors:[],health_status:{can_send_message:'AVAILABLE',entities:[{entity_type:'FLOW',can_send_message:'AVAILABLE'}]}}]});
    }
    if(url.hostname==='storage.test' && url.pathname.endsWith('/rpc/bormex_shipping_form')){
      const args=JSON.parse(options.body);
      if(args.p_action==='link'){
        assert.equal(args.p_chat,h.faqCid);
        hash=args.p_hash; pending={id:args.p_id,expiresAt:new Date(Date.now()+72*3600000).toISOString()};
        return Response.json({...pending,hash});
      }
      if(args.p_action==='read')return Response.json(args.p_chat===h.faqCid ? {pending,latest} : {});
      assert.equal(args.p_action,'submit');assert.equal(args.p_hash,hash);assert(pending);
      writes++;
      latest={id:pending.id,address:args.p_address};pending=null;
      return Response.json({status:'submitted'});
    }
    return original(input,options);
  };
  const query=(action,id)=>h.request('/api/shipping','POST',{action,id,conversationId:h.faqCid},true,{'content-type':'application/json'});
  const form=await accepted(await query('form-link'));
  assert(form.nativeAvailable);assert.equal(reads,1);assert.equal(h.faqSends().length,0);
  const reference='BMX-'+form.pending.id.slice(0,8).toUpperCase();
  const preview=utilityText.replace('{{1}}',reference);
  if(utility) assert.deepEqual(await accepted(await query('flow-status',form.pending.id)),{utilityStatus:'approved',utilityText:preview});
  if(marketing) assert.deepEqual(await accepted(await query('flow-status',form.pending.id)),{utilityStatus:'pending',marketingStatus:'approved'});
  const delta=await accepted(await h.sendForm({shippingFlow:{token:form.token,...(utility?{confirmUtility:true}:marketing?marketingConsent:{})}}));
  const payload=JSON.parse(h.faqSends()[0].options.body);
  const {flow_token}=utility||marketing?payload.template.components[utility?1:0].parameters[0].action:payload.interactive.action.parameters;
  if(utility)assert.deepEqual(payload.template.components[0],{type:'body',parameters:[{type:'text',text:reference}]});
  if(marketing)assert.equal(payload.template.name,marketingName);
  assert.equal(delta.messages[0].text,utility?preview:shippingText);
  assert.equal(delta.conversations[0].lastMessage,delta.messages[0].text);
  if(!utility&&!marketing)assert.equal(payload.interactive.action.parameters.flow_id,'7283676012345678');
  assert.match(flow_token,/^bmx1\.[a-f0-9]{64}$/);
  assert(!flow_token.includes(form.token));assert(!JSON.stringify(delta).includes(flow_token));
  const event=h.formPayload(),message=event.entry[0].changes[0].value.messages[0];
  event.entry[0].id=h.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  message.context.id=delta.messages[0].id;
  message.interactive.nfm_reply.response_json=message.interactive.nfm_reply.response_json.replace(nativeKey,flow_token);
  for(let n=0;n<2;n++)assert.equal((await h.faqPost(event)).status,200);
  const saved=await accepted(await query('form-info'));
  assert.equal(writes,1);assert.equal(saved.latest.address.postalCode,'06000');
  assert.equal(saved.latest.address.interior,'2');assert(!('extra' in saved.latest.address));
  assert.equal(saved.pending,null);assert.equal(h.faqSends().length,1);
  assert.equal(h.tables.bormex_conversations.get(h.faqCid).unread,1);
  assert.match(h.tables.bormex_messages.get('wamid.flow').text,/Datos de envío recibidos/);
  assert.equal((await h.sendForm({shippingFlow:{token:form.token}})).status,409);
  assert.equal(h.faqSends().length,1);
});

await test('FAQ: all 30 answers and every menu meet WhatsApp interactive limits',()=>{
  const h=faqHarness(),home=h.c.buildAdsFaqReply('home',h.faqPhone);
  const categories=home.interactive.action.sections[0].rows.filter(r=>r.id.includes('cat:'));
  const bodies=[home,...categories.map(r=>h.c.buildAdsFaqReply(r.id.replace('bormex:faq:v1:',''),h.faqPhone))];
  const questionIds=bodies.flatMap(b=>h.c.adsFaqReplyIds(b)).filter(x=>/:q:\d{2}$/.test(x));
  assert.equal(new Set(questionIds).size,30);
  for(const id of new Set(questionIds))bodies.push(h.c.buildAdsFaqReply(id.replace('bormex:faq:v1:',''),h.faqPhone));
  for(const body of bodies){
    assert(body.interactive.body.text.length<=1024);
    if(body.interactive.type==='list'){
      assert(body.interactive.action.button.length<=20);
      const rows=body.interactive.action.sections.flatMap(s=>s.rows);assert(rows.length<=10);
      for(const row of rows){assert(row.title.length<=24,row.title);assert((row.description||'').length<=72);}
    }else for(const b of body.interactive.action.buttons)assert(b.reply.title.length<=20);
  }
  assert.equal(h.c.buildAdsFaqReply('q:99',h.faqPhone),null);
});
await test('FAQ: verified fresh ad receives one native menu and preserves unread attention',async()=>{
  const h=faqHarness();const r=await h.faqPost(h.faqPayload());assert.equal(r.status,200,await r.clone().text());
  assert.equal(h.faqSends().length,1);const body=JSON.parse(h.faqSends()[0].options.body);
  assert.equal(body.type,'interactive');assert.equal(body.interactive.type,'list');assert.equal(body.to,h.faqPhone);
  assert.equal(h.tables.bormex_conversations.get(h.faqCid).unread,1);
  const sent=[...h.tables.bormex_messages.values()].find(m=>m.direction==='outbound');
  assert.equal(sent.automation.type,'ads_faq');assert.equal(sent.interactive.type,'list');
});
await test('FAQ: unsigned, organic, post and saved ad labels never start the menu',async()=>{
  for(const mode of ['unsigned','organic','post','saved']){
    const h=faqHarness();if(mode==='saved')h.tables.bormex_conversations.set(h.faqCid,{id:h.faqCid,channel:'whatsapp',phone:h.faqPhone,adId:'120123456789001',tags:['Anuncio']});
    const changes=mode==='organic'||mode==='saved'?{referral:undefined,text:{body:'Vi su anuncio en Facebook'}}:mode==='post'?{referral:{source_type:'post',source_id:'120123456789001'}}:{};
    await h.faqPost(h.faqPayload(changes),mode!=='unsigned');assert.equal(h.faqSends().length,0,mode);
  }
});
await test('FAQ: wrong WABA/phone, echoes, history and old timestamps cannot trigger sends',async()=>{
  for(const mode of ['waba','phone','echo','history','old','bad-ad','future']){
    const h=faqHarness(),payload=h.faqPayload();
    if(mode==='waba')payload.entry[0].id='personal-account';
    if(mode==='phone')payload.entry[0].changes[0].value.metadata.phone_number_id='another-phone';
    if(mode==='echo')payload.entry[0].changes[0].value.messages[0].from_me=true;
    if(mode==='history')payload.entry[0].changes[0].field='history';
    if(mode==='old')payload.entry[0].changes[0].value.messages[0].timestamp=String(Math.floor(Date.now()/1000)-86400);
    if(mode==='future')payload.entry[0].changes[0].value.messages[0].timestamp=String(Math.floor(Date.now()/1000)+3600);
    if(mode==='bad-ad')payload.entry[0].changes[0].value.messages[0].referral.source_id=h.faqPhone;
    await h.faqPost(payload);assert.equal(h.faqSends().length,0,mode);
  }
});
await test('FAQ: duplicate callbacks and a repeated ad entry do not repeat the welcome',async()=>{
  const h=faqHarness();await Promise.all([h.faqPost(h.faqPayload()),h.faqPost(h.faqPayload())]);
  await h.faqPost(h.faqPayload({id:'second-ad-entry'}));
  assert.equal(h.faqSends().length,1);
});
await test('FAQ: a real category selection and question return the correct short answer',async()=>{
  const h=faqHarness();await h.faqPost(h.faqPayload());
  const welcome=[...h.faqDispatches.values()][0];
  await h.faqPost(h.faqPayload({id:'category',referral:undefined,type:'interactive',text:undefined,context:{id:welcome.providerId},interactive:{list_reply:{id:'bormex:faq:v1:cat:pagos',title:'Pedidos y pagos'}}}));
  const category=h.faqDispatches.get('category');assert(category);
  await h.faqPost(h.faqPayload({id:'question',referral:undefined,type:'interactive',text:undefined,context:{id:category.providerId},interactive:{list_reply:{id:'bormex:faq:v1:q:19',title:'Anticipo para empezar'}}}));
  assert.equal(h.faqSends().length,3);
  const answer=JSON.parse(h.faqSends().at(-1).options.body);assert.match(answer.interactive.body.text,/50%/);assert.equal(answer.interactive.action.buttons.length,2);
  await h.faqPost(h.faqPayload({id:'question',referral:undefined,type:'interactive',text:undefined,context:{id:category.providerId},interactive:{list_reply:{id:'bormex:faq:v1:q:19'}}}));assert.equal(h.faqSends().length,3);
});
await test('FAQ: another chat, unissued answer and forged context are not accepted',async()=>{
  const h=faqHarness();await h.faqPost(h.faqPayload());const welcome=[...h.faqDispatches.values()][0];
  for(const [n,context,id,from]of [['fake','not-issued','bormex:faq:v1:q:19',h.faqPhone],['unissued',welcome.providerId,'bormex:faq:v1:q:19',h.faqPhone],['other',welcome.providerId,'bormex:faq:v1:cat:pagos','525599999999']]){
    await h.faqPost(h.faqPayload({id:n,from,referral:undefined,type:'interactive',text:undefined,context:{id:context},interactive:{list_reply:{id}}}));
  }assert.equal(h.faqSends().length,1);
});
await test('FAQ: human handoff acknowledges once and stops further automatic replies',async()=>{
  const h=faqHarness();await h.faqPost(h.faqPayload());const welcome=[...h.faqDispatches.values()][0];
  await h.faqPost(h.faqPayload({id:'handoff',referral:undefined,type:'interactive',text:undefined,context:{id:welcome.providerId},interactive:{list_reply:{id:'bormex:faq:v1:human'}}}));
  assert.equal(h.faqSends().length,2);assert.equal(h.faqSessions.get(h.faqCid).status,'human');
  await h.faqPost(h.faqPayload({id:'after-human',referral:undefined,text:{body:'menu'}}));assert.equal(h.faqSends().length,2);
});
await test('FAQ: a typed question hands over without producing an unrelated answer',async()=>{
  const h=faqHarness();await h.faqPost(h.faqPayload());
  await h.faqPost(h.faqPayload({id:'real-question',referral:undefined,text:{body:'Quiero cotizar 300 llaveros de mi restaurante'}}));
  assert.equal(h.faqSends().length,1);assert.equal(h.faqSessions.get(h.faqCid).status,'human');
});
await test('FAQ: a manual CRM reply pauses the menu before sending',async()=>{
  const h=faqHarness();await h.faqPost(h.faqPayload());
  const r=await h.request('/api/messages','POST',{channel:'whatsapp',conversationId:h.faqCid,to:h.faqPhone,text:'Con gusto revisamos tu pedido'});assert.equal(r.status,200,await r.clone().text());
  assert.equal(h.faqSessions.get(h.faqCid).status,'human');
  const sendIndex=h.calls.findIndex(c=>c.url.includes('graph.facebook.com')&&c.options.body?.includes('Con gusto revisamos'));
  assert(h.calls.slice(0,sendIndex).some(c=>c.url.endsWith('/rpc/bormex_pause_ads_faq')));
});
await test('FAQ: Meta denial or uncertain acceptance stays reserved and is not retried',async()=>{
  for(const flags of [{TEST_SEND_DENIED:true},{TEST_SEND_EMPTY:true}]){
    const h=faqHarness(flags);await h.faqPost(h.faqPayload());await h.faqPost(h.faqPayload());
    assert.equal(h.faqSends().length,1);const d=[...h.faqDispatches.values()][0];assert(['failed','uncertain'].includes(d.status));assert.equal(h.faqSessions.get(h.faqCid).status,'human');
  }
});
await test('FAQ: disabled menu never sends and the admin endpoint requires the ads role',async()=>{
  const h=faqHarness();h.tables.bormex_settings.get('whatsappAdsFaq').enabled=false;
  await h.faqPost(h.faqPayload());assert.equal(h.faqSends().length,0);
  assert.equal((await h.request('/api/whatsapp/faq','GET',undefined,false)).status,401);
  assert(!h.c.isPathAllowed('/api/whatsapp/faq','POST','sales'));
  const preview=await h.request('/api/whatsapp/faq');assert.equal(preview.status,200);assert.equal((await preview.json()).questions.length,30);
  assert.equal((await h.request('/api/whatsapp/faq','POST',{enabled:'yes'})).status,400);
});


await test('FAQ: WhatsApp international country codes stay intact in the inbox and menu',()=>{const h=faqHarness();const payload=h.faqPayload({from:'14155552671'});assert.equal(h.c.extractAdsFaqInputs(payload)[0].phone,'14155552671');assert.equal(h.c.extractWhatsAppEvents(payload).messages[0].conversationId,'whatsapp_14155552671');});


await test('FAQ editor: saves sections, questions and messages without changing ad-only activation',async()=>{
  const h=faqHarness(),before=structuredClone(h.tables.bormex_settings.get('whatsappAdsFaq'));
  const initial=await(await h.request('/api/whatsapp/faq')).json(),draft=initial.content;
  assert.equal(draft.questions.length,30);assert.equal(draft.categories.length,6);assert.equal(draft.revision,0);
  draft.messages.welcome='Bienvenido al menú editado';
  draft.categories.reverse();draft.categories[0].title='Ayuda y referencias';
  draft.questions[0].answer='Respuesta modificada desde el CRM';
  draft.questions[0].categoryId=draft.categories[0].id;
  draft.categories.push({id:'extras',title:'Más información',description:'Una sección nueva',enabled:true});
  draft.questions.push({id:'nueva',categoryId:'extras',title:'Pregunta nueva',question:'¿Cómo funciona este cambio?',answer:'Esta respuesta se guardó en el CRM.',description:'Descripción nueva',enabled:true});
  const r=await h.request('/api/whatsapp/faq','POST',{content:draft,expectedRevision:0});
  assert.equal(r.status,200,await r.clone().text());const saved=await r.json();
  assert.equal(saved.content.revision,1);assert.equal(saved.content.messages.welcome,draft.messages.welcome);assert.equal(saved.content.questions[0].answer,draft.questions[0].answer);
  assert.equal(saved.content.questions.at(-1).id,'nueva');assert.equal(saved.content.categories[0].id,'confianza');
  assert.deepEqual(h.tables.bormex_settings.get('whatsappAdsFaq'),before);assert.equal(h.faqSends().length,0);
  const read=await(await h.request('/api/whatsapp/faq')).json();assert.deepEqual(read.content,saved.content);
});
await test('FAQ editor: a stale save returns 409 and preserves the current menu and backup',async()=>{
  const h=faqHarness(),content=h.c.defaultAdsFaqContent();
  assert.equal((await h.request('/api/whatsapp/faq','POST',{content,expectedRevision:0})).status,200);
  content.messages.welcome='Versión dos';
  assert.equal((await h.request('/api/whatsapp/faq','POST',{content,expectedRevision:1})).status,200);
  content.messages.welcome='No debe sobrescribir';
  assert.equal((await h.request('/api/whatsapp/faq','POST',{content,expectedRevision:1})).status,409);
  const read=await(await h.request('/api/whatsapp/faq')).json();
  assert.equal(read.content.messages.welcome,'Versión dos');assert.equal(read.content.revision,2);
  assert.notEqual(read.previousContent.messages.welcome,'Versión dos');assert.equal(read.previousContent.revision,1);
});
await test('FAQ editor: invalid labels, answers, IDs and orphan questions are rejected before persistence',async()=>{
  for(const mutate of [
    c=>c.categories.push({...c.categories[0]}),c=>c.questions.push({...c.questions[0]}),
    c=>c.questions[0].categoryId='missing',c=>c.questions[0].answer='',
    c=>c.questions[0].answer='a'.repeat(901),c=>c.categories[0].title='a'.repeat(25),
    c=>c.messages.rootButton='a'.repeat(21),c=>c.questions[0].id='bad:id',
    c=>c.questions[0].enabled='false',c=>c.categories[0].enabled='yes',
  ]){
    const h=faqHarness(),content=h.c.defaultAdsFaqContent();mutate(content);
    assert.equal((await h.request('/api/whatsapp/faq','POST',{content,expectedRevision:0})).status,400);
    assert(!h.calls.some(c=>c.url.endsWith('/rpc/bormex_save_ads_faq_content')));
  }
});
await test('FAQ editor: large menus paginate within ten rows and retain all enabled content',()=>{
  const h=faqHarness(),content=h.c.defaultAdsFaqContent();
  content.categories=Array.from({length:20},(_,i)=>({id:'c'+i,title:'Sección '+i,description:'',enabled:true}));
  content.questions=Array.from({length:150},(_,i)=>({id:'q'+i,categoryId:i<120?'c0':'c'+(1+(i%19)),title:'Pregunta '+i,question:'Pregunta '+i,answer:'Respuesta '+i,description:'',enabled:true}));
  const valid=h.c.normalizeAdsFaqContent(content),pending=['home'],seen=new Set(),questionIds=new Set(),categories=new Set();
  while(pending.length){
    const action=pending.shift();if(seen.has(action))continue;seen.add(action);
    const body=h.c.buildAdsFaqReply(action,'525512345678',valid);assert(body);assert(body.interactive.body.text.length<=1024);
    if(body.interactive.type!=='list')continue;
    const rows=body.interactive.action.sections.flatMap(s=>s.rows);assert(rows.length<=10,action);
    for(const row of rows){assert(row.title.length<=24);const next=row.id.replace('bormex:faq:v1:','');if(next.startsWith('q:'))questionIds.add(next);else if(next.startsWith('cat:')){categories.add(next.split(':')[1]);pending.push(next);}else if(next.startsWith('home:'))pending.push(next);}
  }
  assert.equal(questionIds.size,150);assert.equal(categories.size,20);
});
await test('FAQ editor: future automatic replies use persisted edits and keep stable question IDs',async()=>{
  const h=faqHarness(),content=h.c.defaultAdsFaqContent();content.messages.welcome='Bienvenida guardada';content.questions.find(q=>q.id==='19').answer='Anticipo actualizado para este ejemplo local';
  h.tables.bormex_settings.set('whatsappAdsFaqContent',{...content,revision:1});
  await h.faqPost(h.faqPayload());assert.equal(JSON.parse(h.faqSends()[0].options.body).interactive.body.text,'Bienvenida guardada');
  const welcome=[...h.faqDispatches.values()][0];
  await h.faqPost(h.faqPayload({id:'editor-category',referral:undefined,type:'interactive',text:undefined,context:{id:welcome.providerId},interactive:{list_reply:{id:'bormex:faq:v1:cat:pagos'}}}));
  const category=h.faqDispatches.get('editor-category');
  await h.faqPost(h.faqPayload({id:'editor-answer',referral:undefined,type:'interactive',text:undefined,context:{id:category.providerId},interactive:{list_reply:{id:'bormex:faq:v1:q:19'}}}));
  assert.match(JSON.parse(h.faqSends().at(-1).options.body).interactive.body.text,/Anticipo actualizado/);
});
await test('FAQ editor: hidden sections disappear and deleted old options lead to the refreshed menu',async()=>{
  const h=faqHarness(),content=h.c.defaultAdsFaqContent();
  content.categories.find(c=>c.id==='envios').enabled=false;
  const home=h.c.buildAdsFaqReply('home',h.faqPhone,content);
  assert(!h.c.adsFaqReplyIds(home).includes('bormex:faq:v1:cat:envios'));
  assert.equal(h.c.buildAdsFaqReply('q:24',h.faqPhone,content),null);
  await h.faqPost(h.faqPayload());const welcome=[...h.faqDispatches.values()][0];
  await h.faqPost(h.faqPayload({id:'old-cat',referral:undefined,type:'interactive',text:undefined,context:{id:welcome.providerId},interactive:{list_reply:{id:'bormex:faq:v1:cat:pagos'}}}));
  const category=h.faqDispatches.get('old-cat');content.questions=content.questions.filter(q=>q.id!=='19');
  h.tables.bormex_settings.set('whatsappAdsFaqContent',{...content,revision:1});
  await h.faqPost(h.faqPayload({id:'old-question',referral:undefined,type:'interactive',text:undefined,context:{id:category.providerId},interactive:{list_reply:{id:'bormex:faq:v1:q:19'}}}));
  assert.equal(JSON.parse(h.faqSends().at(-1).options.body).interactive.body.text,content.messages.updatedMenu);
});


async function faqUpload(h,qid='19',mime='image/png',size=20) {
  const form=new FormData();form.set('questionId',qid);form.set('file',new File([new Uint8Array(size)],mime.startsWith('video')?'ejemplo.mp4':'ejemplo.png',{type:mime}));
  const r=await h.request('/api/whatsapp/faq/media','POST',form);assert.equal(r.status,200,await r.clone().text());return r.json();
}
async function faqChoose(h) {
  await h.faqPost(h.faqPayload());
  const welcome=h.faqDispatches.get('faq-in-1');
  await h.faqPost(h.faqPayload({id:'category',referral:undefined,type:'interactive',text:undefined,context:{id:welcome.providerId},interactive:{list_reply:{id:'bormex:faq:v1:cat:pagos'}}}));
  const payload=h.faqPayload({id:'question',referral:undefined,type:'interactive',text:undefined,context:{id:h.faqDispatches.get('category').providerId},interactive:{list_reply:{id:'bormex:faq:v1:q:19'}}});
  await h.faqPost(payload);return payload;
}
await test('FAQ media: uploads stay private and do not send or call Meta; only owner role can access',async()=>{
  const h=faqHarness(),m=await faqUpload(h);
  assert.equal(m.purpose,'ads_faq');assert.equal(m.questionId,'19');
  assert(!h.calls.some(c=>c.url.includes('graph.facebook.com')));
  const file=await h.request('/api/whatsapp/faq/media/file/'+encodeURIComponent(m.storagePath));
  assert.equal(file.status,200);assert.equal((await file.arrayBuffer()).byteLength,20);
  for(const path of ['/api/whatsapp/faq/media','/api/whatsapp/faq/media/session','/api/whatsapp/faq/media/file/'+encodeURIComponent(m.storagePath)]){
    assert(!h.c.isPathAllowed(path,path.includes('/file/')?'GET':'POST','sales'));
    assert.equal((await h.request(path,'GET',undefined,false)).status,401);
  }
});
await test('FAQ media: only files owned by that question persist and server metadata defeats tampering',async()=>{
  const h=faqHarness(),m=await faqUpload(h),c=h.c.defaultAdsFaqContent(),q=c.questions.find(q=>q.id==='19');
  q.media=[{...m,type:'document',filename:'forged',size:1,caption:'Mira este ejemplo'}];
  let r=await h.request('/api/whatsapp/faq','POST',{content:c,expectedRevision:0});assert.equal(r.status,200,await r.clone().text());
  const saved=(await r.json()).content.questions.find(q=>q.id==='19').media[0];assert.equal(saved.type,'image');assert.equal(saved.filename,m.filename);assert.equal(saved.size,m.size);
  c.questions.find(q=>q.id==='20').media=[m];r=await h.request('/api/whatsapp/faq','POST',{content:c,expectedRevision:1});assert.equal(r.status,400);
  q.media=Array(11).fill(m);assert.equal((await h.request('/api/whatsapp/faq','POST',{content:c,expectedRevision:1})).status,400);
  const form=new FormData();form.set('questionId','19');form.set('file',new File(['x'],'x.pdf',{type:'application/pdf'}));assert.equal((await h.request('/api/whatsapp/faq/media','POST',form)).status,400);
});
await test('FAQ media: chunk upload keeps bytes and cannot be accessed through generic chat routes',async()=>{
  const h=faqHarness(),size=1024*1024+7,session=await(await h.request('/api/whatsapp/faq/media/session','POST',{questionId:'19',filename:'full.mp4',mimeType:'video/mp4',size})).json();
  assert.equal((await h.request('/api/media/upload/finish','POST',{uploadId:session.uploadId})).status,403);
  for(let i=0;i<2;i++){const f=new FormData();f.set('uploadId',session.uploadId);f.set('index',String(i));f.set('file',new File([new Uint8Array(i?7:1024*1024).fill(i+1)],'part'));assert.equal((await h.request('/api/whatsapp/faq/media/part','POST',f)).status,200);}
  const r=await h.request('/api/whatsapp/faq/media/finish','POST',{uploadId:session.uploadId});assert.equal(r.status,200,await r.clone().text());const m=await r.json();
  const again=await(await h.request('/api/whatsapp/faq/media/finish','POST',{uploadId:session.uploadId})).json();assert.equal(m.storagePath,again.storagePath);assert.equal(m.questionId,'19');
  const bytes=new Uint8Array(await h.storedObjects.get('bormex-crm-media/'+m.storagePath).arrayBuffer());assert.equal(bytes.length,size);assert.equal(bytes.at(-1),2);
  assert(!h.calls.some(c=>c.url.includes('graph.facebook.com')));
});
await test('FAQ media: answer precedes ordered attachments, provider payload is clean and duplicates send nothing',async()=>{
  const h=faqHarness(),c=h.c.defaultAdsFaqContent(),image=await faqUpload(h),video=await faqUpload(h,'19','video/mp4');
  c.questions.find(q=>q.id==='19').media=[{...video,caption:'Primero video'},{...image,caption:'Después foto'}];
  assert.equal((await h.request('/api/whatsapp/faq','POST',{content:c,expectedRevision:0})).status,200);
  const payload=await faqChoose(h),sent=h.faqSends().map(c=>JSON.parse(c.options.body));
  assert.deepEqual(sent.map(s=>s.type),['interactive','interactive','interactive','video','image']);assert(!sent[2].faqMedia);
  assert.equal(sent[3].video.caption,'Primero video');assert.equal(sent[4].image.caption,'Después foto');assert(sent[3].video.link.startsWith('https://storage.test/'));
  assert.equal([...h.tables.bormex_messages.values()].filter(m=>m.automation?.type==='ads_faq_media').length,2);
  await h.faqPost(payload);assert.equal(h.faqSends().length,5);
});
await test('FAQ media: global pause, human pause and uncertain send stop remaining attachments without retry',async()=>{
  for(const mode of ['global','human','uncertain']){
    const h=faqHarness(),m=await faqUpload(h),parent={conversationId:h.faqCid,status:'sent',kind:'reply',payload:{faqMedia:[m,m]},replyIds:[]};
    h.faqDispatches.set('parent',parent);h.faqSessions.set(h.faqCid,{status:mode==='human'?'human':'active'});
    if(mode==='global')h.tables.bormex_settings.get('whatsappAdsFaq').enabled=false;
    if(mode==='uncertain')h.env.TEST_SEND_EMPTY=true;
    await h.c.sendAdsFaqAttachments({id:'parent',phone:h.faqPhone,conversationId:h.faqCid,phoneNumberId:'wa123'},'wa-send',[]);
    assert.equal(h.faqSends().length,mode==='uncertain'?1:0);
    await h.c.sendAdsFaqAttachments({id:'parent',phone:h.faqPhone,conversationId:h.faqCid,phoneNumberId:'wa123'},'wa-send',[]);
    assert.equal(h.faqSends().length,mode==='uncertain'?1:0);
  }
});

await test("The stage board and history stay behind CRM authentication", async()=>{
  const h = harness();
  for(const [path,verb] of [["/api/stages","GET"],["/api/stages","POST"],["/api/stages/chats","GET"]]){
    assert.equal((await h.request(path,verb,undefined,false)).status,401);
    assert(h.c.isPathAllowed(path,verb,"sales"));
    assert(!h.c.isPathAllowed(path,verb,"guest"));
  }
  const stage = {id:"new",name:"  Revisión   de   pedido  ",color:"#123aBc"};
  const params = h.c.stageChange({revision:3,stages:[stage]});
  assert.equal(params.p_stages[0].name,"Revisión de pedido");
  for(const stages of [[],[stage,{...stage,id:"dup",name:"Revision DE pedido"}],[{...stage,id:"__proto__"}],
      [{...stage,name:"Todos"}],[{...stage,color:"red;display:none"}],new Array(31).fill(stage)]){
    assert.equal((await h.request("/api/stages","POST",{revision:2,stages})).status,400);
  }
  const args = h.c.stageChange({revision:1,conversationId:"whatsapp_contact",stageId:"",previousStageId:"order"});
  assert.equal(args.p_previous,"order");
  assert.equal(args.p_target,"");
  assert.equal(args.p_stages,null);
  assert.equal(h.calls.length,0);
});
await test("Voice notes use Ogg Opus with voice:true, audio attachments remain regular audio", async()=>{
  for(const voice of [true,false]){
    const h=harness();
    const media = await (await h.upload("whatsapp","audio/ogg; codecs=opus","voz.ogg")).json();
    const r=await h.request("/api/messages","POST",{channel:"whatsapp",conversationId:"whatsapp_contact",to:"521234567890",
      voice,mediaStoragePath:media.storagePath,mediaId:media.mediaId});
    assert.equal(r.status,200,await r.clone().text());
    const payload=JSON.parse(h.calls.find(x=>x.url.endsWith("/messages")).options.body);
    assert.equal(payload.type,"audio");assert.equal(payload.audio.id,media.mediaId);
    assert.equal(payload.audio.voice,voice?true:undefined);assert(!("caption" in payload.audio));
    assert.equal(Boolean((await r.json()).messages[0].attachments[0].voice),voice);
    assert.equal(h.c.extractMessageAttachments({audio:{id:"1",voice:true}})[0].voice,true);
  }
  const h=harness();
  const payload={channel:"whatsapp",conversationId:"whatsapp_contact",to:"521234567890",mediaId:"1",mediaMimeType:"audio/mp4"};
  for(const extra of [{voice:true},{text:"No perder este texto"},{mediaMimeType:"image/png",text:"x".repeat(1025)}]){
    assert.equal((await h.request("/api/messages","POST",{...payload,...extra})).status,400);
  }
  assert.equal(h.calls.length,0);
});
await test("Sending an unlisted document by link requires two explicit choices and a matching chat", async()=>{
  const h=harness();
  const form=new FormData();
  const base={conversationId:"whatsapp_contact",channel:"whatsapp"};
  form.set("file",new File(["abc"],"prueba.emb",{type:"application/octet-stream"}));
  form.set("conversationId",base.conversationId);form.set("channel",base.channel);form.set("shareLink","true");
  const upload=await (await h.request("/api/media/upload","POST",form)).json();
  assert(upload.storagePath);assert(!upload.mediaId);
  assert(!h.calls.some(x=>x.url.includes("graph.facebook.com")||x.url.includes("/object/sign/")));
  const message={...base,mediaStoragePath:upload.storagePath,to:"521234567890",text:"Mi pedido",shareLink:true};
  for(const extra of [{shareLink:false},{to:"521100000000"},{conversationId:"whatsapp_other"},{mediaId:"another-id"}]){
    assert.equal((await h.request("/api/messages","POST",{...message,...extra})).status,400);
  }
  assert(!h.calls.some(x=>x.url.includes("graph.facebook.com")||x.url.includes("/object/sign/")));
  const sent=await h.request("/api/messages","POST",message);
  assert.equal(sent.status,200,await sent.clone().text());
  const meta=h.calls.filter(x=>x.url.includes("graph.facebook.com"));
  assert.equal(meta.length,1);
  const graph=JSON.parse(meta[0].options.body);assert.equal(graph.type,"text");assert.equal(graph.text.preview_url,false);
  assert.match(graph.text.body,/Mi pedido\nprueba.emb.+7 días\nhttps:.+download=prueba.emb/);
  assert.equal(JSON.parse(h.calls.find(x=>x.url.includes("/object/sign/")).options.body).expiresIn,604800);
  const result=await sent.json();assert(!JSON.stringify(result).includes("token=temporary"));
  assert.equal(result.messages[0].attachments[0].shareLink,true);
});
await test("An archive error after Meta acceptance preserves the receipt and prevents a retry",async()=>{
  const h=harness({TEST_ARCHIVE_ERROR:true});
  const r=await h.request("/api/messages","POST",{channel:"whatsapp",conversationId:"whatsapp_contact",to:"521234567890",text:"comprobar"});
  assert.equal(r.status,200);
  const result=await r.json();assert(result.messages[0].id);assert.match(result.historyError,/No lo reenvíes/);
  assert.equal(h.calls.filter(c=>c.url.endsWith("/messages")).length,1);
});

await test('Inbox search and context reject missing sessions and invalid input before querying any chat',async()=>{
  const h=harness();
  const before='2026-10-27T12:00:00Z';
  for(const [path,body,invalid] of [
    ['/api/inbox/search',{query:'pedido'},[
      {query:null},{query:'  '},{query:'é'},{query:'📦'},{query:'x'.repeat(161)},{query:'guía\0'},
      {channel:'otro'},{read:'pending'},{before},{beforeId:'id'},{before:'ayer',beforeId:'id'},
      {before,beforeId:'id inválido'},
    ]],
    ['/api/inbox/context',{conversationId:'whatsapp_contact',messageId:'wamid.2'},[
      {conversationId:''},{conversationId:{}},{messageId:null},{messageId:'a b'},{messageId:'x'.repeat(513)},
    ]],
  ]){
    assert(h.c.isPathAllowed(path,'POST','sales'));
    assert(!h.c.isPathAllowed(path,'GET','sales'));
    assert(!h.c.isPathAllowed(path,'POST','guest'));
    assert.equal((await h.request(path,'POST',body,false)).status,401);
    for(const patch of invalid)assert.equal((await h.request(path,'POST',{...body,...patch})).status,400);
  }
  assert.equal(h.calls.length,0);
});

await test('Sales can search all stages privately, with normalized text, filters and a stable page cursor',async()=>{
  const path='/api/inbox/search', before='2026-10-27T12:00:00Z';
  const match={conversationId:'instagram_contact',conversation:{id:'instagram_contact',channel:'instagram'},
    id:'msg.1',direction:'outbound',at:before,text:'¡Ya llegó la guía!'};
  const page={matches:[match],hasMore:true};
  const h=harness({SALES_PANEL_PASSWORD:'test-sales',TEST_SEARCH_PAGE:page});
  const query='  LLEGÓ la GuÍa  ';
  const result=await h.request(path,'POST',{query},true,{authorization:'Basic '+btoa('sales:test-sales')});
  assert.equal(result.status,200);
  assert.match(result.headers.get('cache-control'),/no-store/);
  assert.deepEqual(await result.json(),page);
  h.env.TEST_SEARCH_PAGE={matches:[],hasMore:false};
  const next=await h.request(path,'POST',{query,channel:'instagram',read:'unread',before,beforeId:'msg.1'});
  assert.equal(next.status,200);
  assert.deepEqual(await next.json(),h.env.TEST_SEARCH_PAGE);
  assert.deepEqual(h.calls.map(c=>JSON.parse(c.options.body)),[
    {p_query:'llego la guia',p_channel:'all',p_read:'all',p_before:'',p_before_id:''},
    {p_query:'llego la guia',p_channel:'instagram',p_read:'unread',p_before:before,p_before_id:'msg.1'},
  ]);
  assert(h.calls.every(c=>c.url==='https://storage.test/rest/v1/rpc/bormex_search_messages'));
});

await test('Opening a hit as Sales returns its private context, quotes, reactions and media without marking or sending',async()=>{
  const conversationId='whatsapp_contact', at='2026-10-27T12:00:00Z';
  const original={id:'wamid.1',conversationId,channel:'whatsapp',direction:'inbound',text:'Pedido',at};
  const hit={...original,id:'wamid.2',direction:'outbound',text:'Guía',replyToId:original.id,attachments:[{type:'image',id:'123'}]};
  const page={conversationId,messages:[original,hit],hasMore:true,hasNewer:true,nextBefore:at,nextBeforeId:original.id};
  const h=harness({SALES_PANEL_PASSWORD:'test-sales',TEST_CONTEXT_PAGE:page});
  h.reactionEvents.set('r1',{conversationId,targetId:hit.id,actor:'inbound',emoji:'👍',at,version:1});
  const result=await h.request('/api/inbox/context','POST',{conversationId,messageId:hit.id},
    true,{authorization:'Basic '+btoa('sales:test-sales')});
  assert.equal(result.status,200);
  assert.match(result.headers.get('cache-control'),/no-store/);
  const data=await result.json();
  assert.equal(data.conversationId,conversationId);
  assert.deepEqual(data.messages.map(m=>m.id),[original.id,hit.id]);
  assert(data.hasMore && data.hasNewer);
  assert.equal(data.nextBeforeId,original.id);
  assert.equal(data.messages[1].replyTo.text,original.text);
  assert.equal(data.messages[1].reactions.inbound,'👍');
  assert(data.messages[1].attachments[0].ticket);
  assert.equal(h.tables.bormex_conversations.get(conversationId).unread,3);
  assert.deepEqual(h.calls.map(c=>[c.url,JSON.parse(c.options.body)]),[
    ['https://storage.test/rest/v1/rpc/bormex_message_context',{p_chat:conversationId,p_id:hit.id}],
    ['https://storage.test/rest/v1/rpc/bormex_chat_reactions',{p_chat:conversationId}],
  ]);
});

await test('Search and context withhold mixed chats, missing messages and pages without the selected hit',async()=>{
  const conversationId='whatsapp_contact', other='messenger_contact';
  const hit={id:'msg.2',conversationId,text:'texto de prueba'};
  const h=harness({TEST_SEARCH_PAGE:{matches:[{...hit,conversation:{id:other}}]}});
  const result=await h.request('/api/inbox/search','POST',{query:'prueba'});
  assert.equal(result.status,502);
  assert.doesNotMatch(await result.text(),/texto de prueba|messenger_contact/);
  for(const [status,page] of [
    [404,{missing:true}],
    [502,{conversationId:other,messages:[hit]}],
    [502,{conversationId,messages:[hit,{...hit,id:'msg.3',conversationId:other}]}],
    [502,{conversationId,messages:[{...hit,id:'msg.1'}]}],
  ]){
    h.env.TEST_CONTEXT_PAGE=page;
    const response=await h.request('/api/inbox/context','POST',{conversationId,messageId:hit.id});
    assert.equal(response.status,status);
    assert.doesNotMatch(await response.text(),/texto de prueba|messenger_contact/);
  }
  assert.equal(h.calls.length,5);
  assert(h.calls.every(c=>c.url.endsWith('/rpc/bormex_search_messages')||c.url.endsWith('/rpc/bormex_message_context')));
});

await test('Manual read is a single CRM-only call for staff and never sends a reply or receipt',async()=>{
  const h=harness(), path='/api/inbox/mark-read';
  const body={conversationId:'whatsapp_contact',lastAt:'2026-10-27T12:00:00Z',unread:3,messageIds:['wamid.1','wamid.2','wamid.3']};
  assert(h.c.isPathAllowed(path,'POST','sales'));
  assert(!h.c.isPathAllowed(path,'POST','guest'));
  assert.equal((await h.request(path,'POST',body,false)).status,401);
  for(const patch of [{conversationId:''},{unread:-1},{messageIds:null},{messageIds:['']},{messageIds:Array(201).fill('id')}]){
    assert.equal((await h.request(path,'POST',{...body,...patch})).status,400);
  }
  assert.equal(h.calls.length,0);
  for(const channel of ['whatsapp','instagram','messenger']){
    const conversationId=channel+'_contact';
    const result=await h.request(path,'POST',{...body,conversationId});
    assert.equal(result.status,200);
    const delta=await result.json();
    assert(delta.partial && delta.markedRead && !delta.messages);
    assert.equal(delta.conversations[0].id,conversationId);
    assert.equal(delta.conversations[0].unread,0);
    assert.equal(delta.conversations[0].unansweredCount,0);
    assert.deepEqual(JSON.parse(h.calls.at(-1).options.body),{
      p_id:conversationId,p_last_at:body.lastAt,p_unread:3,p_message_ids:body.messageIds,
    });
  }
  assert.equal((await h.request(path,'POST',{...body,unread:2})).status,409);
  assert.equal((await h.request(path,'POST',{...body,conversationId:'missing'})).status,404);
  assert.equal(h.calls.length,5);
  assert(h.calls.every(c=>c.url.endsWith('/rpc/bormex_mark_chat_read')));
});

await test('Live inbox reads only the active thread, hydrates quotes and signs media without loading the rest of the CRM',async()=>{
  const h=harness();
  const path='/api/inbox/changes', chat='whatsapp_contact', body={conversationId:chat,since:new Date().toISOString()};
  const original={conversationId:chat,id:'wamid.1',channel:'whatsapp',direction:'inbound',text:'pedido'};
  h.tables.bormex_messages.set(original.id, original);
  h.tables.bormex_messages.set('wamid.2',{...original,id:'wamid.2',replyToId:original.id,attachments:[{type:'image',id:'123'}]});
  h.tables.bormex_messages.set('wamid.3',{...original,id:'wamid.3',conversationId:'another'});
  assert.equal((await h.request(path,'POST',body,false)).status,401);
  assert.equal((await h.request(path,'POST',{...body,since:'x'})).status,400);
  assert.equal((await h.request(path,'POST',{...body,conversationId:{}})).status,400);
  assert(h.c.isPathAllowed(path,'POST','sales'));
  assert(!h.c.isPathAllowed(path,'POST','guest'));
  assert.equal(h.calls.length,0);
  const data=await (await h.request(path,'POST',body)).json();
  assert.equal(data.messages.length,2);
  assert.equal(data.messages[1].replyTo.text,'pedido');
  assert(data.messages[1].attachments[0].ticket);
  assert.equal(h.calls.length,1);
  assert(h.calls[0].url.endsWith('/rpc/bormex_inbox_changes'));
  assert.equal((await h.request(path,'OPTIONS',null,false)).headers.get('access-control-max-age'),'600');
});
await test('One durable commit after acceptance returns early delivery without rereading the thread',async()=>{
  const h=harness({TEST_EARLY_RECEIPT:true});
  const response=await h.request('/api/messages','POST',{channel:'whatsapp',conversationId:'whatsapp_contact',to:'521234567890',text:'dos'});
  const delta=await response.json();
  assert.equal(delta.messages[0].status,'delivered');
  assert.equal(delta.conversations[0].tags[0],'keep');
  const urls=h.calls.map(c=>new URL(c.url).pathname.split('/').at(-1));
  assert.deepEqual(urls,['bormex_messages','bormex_pause_ads_faq','messages','bormex_commit_sent_message']);
  assert.equal(new URL(h.calls[0].url).searchParams.get('data->>conversationId'),'eq.whatsapp_contact');
  assert.match(new URL(h.calls[0].url).searchParams.get('or'),/131047/);
});

await test('A signed webhook retries the same lost commit response without duplicating its message or unread count',async()=>{
  const h=faqHarness(),normal=h.c.fetch,counts=[];
  const payload=h.faqPayload({id:'wamid.retry',referral:undefined,text:{body:'Prueba de recepción'}});
  h.c.fetch=async(input,options)=>{
    const result=await normal(input,options);
    if(new URL(input).pathname.endsWith('/rpc/bormex_receive_whatsapp')){
      counts.push(await result.clone().json());
      if(counts.length===1)throw new TypeError('Connection lost after commit');
    }
    return result;
  };
  assert.equal((await h.faqPost(payload)).status,200);
  assert.deepEqual(counts,[1,0]);
  const writes=h.calls.filter(call=>call.url.endsWith('/rpc/bormex_receive_whatsapp'));
  assert.equal(writes[0].options.body,writes[1].options.body);
  assert.equal((await h.faqPost(payload)).status,200);
  assert.deepEqual(counts,[1,0,0]);
  assert.equal(h.tables.bormex_messages.size,1);
  assert.equal(h.tables.bormex_messages.get('wamid.retry').conversationId,h.faqCid);
  const chat=h.tables.bormex_conversations.get(h.faqCid);
  assert.equal(chat.lastMessage,'Prueba de recepción');
  assert.equal(chat.unread,1);
  assert.equal(h.faqSends().length,0);
});

await test('Failed signed inbox writes never acknowledge a webhook or dispatch its automated answer',async()=>{
  for(const [status,code,expected] of [[400,'23514',1],[503,'PGRST003',3]]){
    const h=faqHarness(),normal=h.c.fetch;
    let attempts=0;
    h.c.fetch=async(input,options)=>{
      if(!new URL(input).pathname.endsWith('/rpc/bormex_receive_whatsapp'))return normal(input,options);
      attempts++;
      return Response.json({code,message:'private fixture failure'},{status});
    };
    const result=await h.faqPost(h.faqPayload({id:'wamid.refused'}));
    assert.equal(result.status,503);
    assert.equal(attempts,expected);
    assert.doesNotMatch(await result.text(),/private fixture failure/);
    assert.equal(h.tables.bormex_messages.size,0);
    assert(!h.tables.bormex_conversations.has(h.faqCid));
    assert.equal(h.tables.bormex_leads.size,0);
    assert.equal(h.faqSends().length,0);
  }
});

await test('A 503 storing an accepted WhatsApp message retries only the internal commit',async()=>{
  const h=harness({TEST_ARCHIVE_ERROR:true}),normal=h.c.fetch,statuses=[];
  h.c.fetch=async(input,options)=>{
    const result=await normal(input,options);
    if(new URL(input).pathname.endsWith('/rpc/bormex_commit_sent_message')){
      statuses.push(result.status);
      h.env.TEST_ARCHIVE_ERROR=false;
    }
    return result;
  };
  const result=await h.request('/api/messages','POST',{channel:'whatsapp',conversationId:'whatsapp_contact',
    to:'521234567890',text:'Prueba de envío'});
  assert.equal(result.status,200);
  const data=await result.json();
  assert.deepEqual(statuses,[503,200]);
  assert(!data.historyError);
  const commits=h.calls.filter(call=>call.url.endsWith('/rpc/bormex_commit_sent_message'));
  assert.equal(commits[0].options.body,commits[1].options.body);
  assert.equal(h.calls.filter(call=>call.method==='POST'&&call.url.endsWith('/messages')).length,1);
  assert.equal(h.tables.bormex_messages.size,1);
  assert.equal(h.tables.bormex_messages.get(data.messages[0].id).text,'Prueba de envío');
});

const reactionPath = '/api/messages/reaction';
const ago = minutes => new Date(Date.now()-minutes*60000).toISOString();

function actionHarness(channel='whatsapp', env={}) {
  const h=harness(env);
  const conversationId=channel+'_contact';
  const chat=h.tables.bormex_conversations.get(conversationId);
  const to=channel==='whatsapp'?chat.phone:chat.contactId;
  if(channel==='whatsapp')chat.contactId=to;
  const original={
    id:channel==='whatsapp'?'wamid.original':'mid.original',conversationId,channel,
    from:to,to:channel==='whatsapp'?'wa123':channel==='messenger'?'page123':'ig123',
    at:ago(3),direction:'inbound',status:'received',text:'¿Tienen azul?',attachments:[],
  };
  h.tables.bormex_messages.set(original.id,original);
  const send=extra=>h.request('/api/messages','POST',{conversationId,channel,to,text:'Sí',replyToId:original.id,...extra});
  const react=(emoji,previousEmoji='',extra={})=>h.request(reactionPath,'POST',{conversationId,messageId:original.id,emoji,previousEmoji,...extra});
  const history=limit=>h.request('/api/conversations/'+conversationId+'/messages?limit='+limit);
  const sends=()=>h.calls.filter(call=>call.method==='POST'&&new URL(call.url).pathname.endsWith('/messages'));
  return {...h,chat,original,send,react,history,sends};
}

async function accepted(result) {
  assert.equal(result.status,200,await result.clone().text());
  return result.json();
}

const catalogPath='/api/whatsapp/media-templates';
function templateHarness(type='image',env={}) {
  const h=actionHarness('whatsapp',{WHATSAPP_BUSINESS_ACCOUNT_ID:'12345',WHATSAPP_ACCESS_TOKEN:'wa-manage',...env});
  h.original.at=ago(70*60);
  const option={type,status:'APPROVED',category:'UTILITY',name:'test_'+type,language:'es_MX',text:'Te compartimos el archivo solicitado.'};
  if(type==='text')Object.assign(option,{name:'bormex_atencion_consulta_v1',text:'¿Podemos continuar con tu consulta?'});
  const {text,...fields}=option;
  const row={...fields,components:[{type:'HEADER',format:type.toUpperCase(),example:{header_handle:['private-url']}},{type:'BODY',text}]};
  if(type==='text')row.components.shift();
  const rows=[row],lookups=[];
  const health={id:'12345',health_status:{can_send_message:'LIMITED',entities:[
    {entity_type:'BUSINESS',can_send_message:'LIMITED',errors:[{error_code:141010}]},
    {entity_type:'WABA',can_send_message:'AVAILABLE',errors:[]},
  ]}};
  const normal=h.c.fetch;
  h.c.fetch=async(input,options={})=>{
    const url=new URL(input);
    if(url.pathname.endsWith('/12345')&&url.searchParams.get('fields')==='health_status'){
      assert.equal(url.hostname,'graph.facebook.com');
      assert.equal(options.method||'GET','GET');
      assert(!url.searchParams.has('access_token'));
      assert.match(options.headers.authorization,/^Bearer wa-/);
      assert.equal(options.redirect,'error');
      return Response.json(health);
    }
    if(!url.pathname.endsWith('/message_templates'))return normal(input,options);
    assert.match(url.pathname,/\/12345\/message_templates$/);
    assert(!url.searchParams.has('access_token'));
    assert.match(options.headers.authorization,/^Bearer wa-/);
    lookups.push(url.searchParams.get('name'));
    return Response.json({data:rows});
  };
  const prepare=async()=>{
    if(type==='text'){
      const {name,language,category,text}=option;
      return {text:'',replyToId:undefined,mediaTemplate:{name,language,category,text,confirmed:true,recipientOptIn:true}};
    }
    const file=await accepted(await (type==='video'?h.upload('whatsapp','video/mp4','test.mp4'):h.upload('whatsapp')));
    return {text:'',replyToId:undefined,mediaStoragePath:file.storagePath,mediaId:file.mediaId,mediaType:file.type,
      mediaMimeType:file.mimeType,mediaFilename:file.filename,mediaTemplate:{...option,confirmed:true}};
  };
  return {...h,option,rows,row,lookups,prepare,health};
}

await test('WhatsApp support catalog only exposes the two approved fixed es_MX bodies and safe pending types',async()=>{
  const h=templateHarness('text');
  const design={...h.row,name:'bormex_revision_diseno_v1',category:'MARKETING',status:'PENDING'};
  h.rows.push(design,null,{...h.row,name:'hello_world'},{...h.row,language:'es'},
    {...h.row,category:'AUTHENTICATION'},{...h.row,status:'PAUSED'},
    {...h.row,components:[{type:'BODY',text:'Hola {{1}}'}]},
    {...h.row,components:[{type:'BODY',text:' '}]},{...h.row,components:[null]},
    {...h.row,components:[{type:'HEADER',format:'IMAGE'},...h.row.components]},
    {...h.row,components:[...h.row.components,{type:'BUTTONS'}]});
  assert.deepEqual(await accepted(await h.request(catalogPath)),{
    allowed:true,templates:[h.option],pending:['text'],billing:{blocked:false,code:null},
  });
  design.status='APPROVED';
  const result=await accepted(await h.request(catalogPath));
  assert.deepEqual(result.templates,[h.option,{...h.option,name:design.name,category:'MARKETING'}]);
  assert.deepEqual(result.pending,[]);
  assert.equal(h.sends().length,0);
});

await test('A support template sends a single approved message without body parameters and stores the reviewed text',async()=>{
  for(const marketing of [false,true]){
    const h=templateHarness('text');
    if(marketing){
      h.option.name=h.row.name='bormex_revision_diseno_v1';
      h.option.category=h.row.category='MARKETING';
    }
    const draft=await h.prepare();
    if(!marketing)delete draft.mediaTemplate.recipientOptIn;
    const result=await accepted(await h.send(draft));
    assert.deepEqual(h.lookups,[h.option.name]);
    assert.equal(h.sends().length,1);
    assert.deepEqual(JSON.parse(h.sends()[0].options.body),{
      messaging_account_id:'12345',messaging_product:'whatsapp',recipient_type:'individual',to:h.chat.phone,
      type:'template',template:{name:h.option.name,language:{code:'es_MX'}},
    });
    assert.equal(h.calls.filter(c=>c.url.endsWith('/rpc/bormex_pause_ads_faq')).length,1);
    assert.equal(h.calls.filter(c=>c.url.endsWith('/rpc/bormex_commit_sent_message')).length,1);
    const [sent]=result.messages;
    assert.equal(sent.type,'text');
    assert.equal(sent.text,h.option.text);
    assert.deepEqual(sent.attachments,[]);
    assert.deepEqual(sent.mediaTemplate,{name:h.option.name,language:'es_MX',category:h.option.category});
    assert.equal(result.conversations[0].lastMessage,h.option.text);
    assert.equal(h.tables.bormex_messages.size,2);
  }
});

await test('Support messages cannot combine free text, quotes, files, Flows, other channels or a different recipient',async()=>{
  const h=templateHarness('text'), draft=await h.prepare();
  for(const extra of [{text:'texto libre'},{replyToId:h.original.id},{mediaId:'123'},{mediaType:'image'},
    {mediaStoragePath:'photo'},{mediaUrl:'https://example.test/'},{media:{id:'123'}},{attachments:[{}]},
    {voice:true},{shareLink:true},{shippingFlow:{token:browserKey}},{to:'525500002222'},
    {conversationId:'whatsapp_other'},{channel:'instagram'},{channel:'messenger'},{messengerAgent:true}]){
    assert.equal((await h.send({...draft,...extra})).status,400);
  }
  for(const confirmed of [false,'true',1,undefined]){
    assert.equal((await h.send({...draft,mediaTemplate:{...draft.mediaTemplate,confirmed}})).status,400);
  }
  assert.deepEqual(h.lookups,[]);
  assert.equal(h.sends().length,0);
});

await test('Support rechecks approval, exact content, language, category, recipient opt-in and billing before sending',async()=>{
  const h=templateHarness('text'), draft=await h.prepare();
  for(const change of [{text:'otro'},{language:'en_US'},{type:'image'},{category:'MARKETING'}]){
    assert.equal((await h.send({...draft,mediaTemplate:{...draft.mediaTemplate,...change}})).status,409);
  }
  for(const row of [{...h.row,status:'PENDING'},{...h.row,status:'PAUSED'},{...h.row,status:'REJECTED'},
    {...h.row,name:'otra_plantilla'},{...h.row,components:[{type:'BODY',text:'Cambiado'}]},
    {...h.row,components:[{type:'BODY',text:'Cambiado {{1}}'}]},{...h.row,category:'MARKETING'}]){
    h.rows[0]=row;
    assert.equal((await h.send(draft)).status,409);
  }
  h.rows[0]=h.row;
  h.rows.push(h.row);
  assert.equal((await h.send(draft)).status,409);
  h.rows.pop();
  h.row.category=draft.mediaTemplate.category='MARKETING';
  for(const recipientOptIn of [undefined,false,'true',1]){
    const r=await h.send({...draft,mediaTemplate:{...draft.mediaTemplate,recipientOptIn}});
    assert.equal(r.status,400);
    assert.equal((await r.json()).uncertain,false);
  }
  h.health.health_status.entities[0].errors=[{error_code:131042}];
  const blocked=await h.send(draft);
  assert.equal(blocked.status,409);
  assert.equal((await blocked.json()).code,131042);
  h.health.health_status.entities[0].errors=[];
  h.health.health_status.entities[1].can_send_message='BLOCKED';
  assert.equal((await h.send(draft)).status,503);
  assert.equal(h.sends().length,0);
});

await test('A new customer message during the live template check or missing history prevents all paid sends',async()=>{
  for(const type of ['text','image','video']){
    const h=templateHarness(type), draft=await h.prepare(), previous=h.c.fetch;
    h.c.fetch=async(input,options)=>{
      const res=await previous(input,options);
      if(new URL(input).pathname.endsWith('/message_templates'))h.original.at=ago(1);
      return res;
    };
    const reopened=await h.send(draft);
    assert.equal(reopened.status,409);
    assert.match((await reopened.json()).error,/sin plantilla/);
    h.env.TEST_WINDOW_UNAVAILABLE=true;
    const missing=await h.send(draft);
    assert.equal(missing.status,409);
    assert.equal((await missing.json()).uncertain,false);
    assert.equal(h.sends().length,0);
    }
});

await test('Only an explicitly approved browser unlocks templates for fallback Sales, with a fresh check on each send',async()=>{
  const h=templateHarness('text'), draft=await h.prepare(), previous=h.c.fetch;
  const sales={authorization:'Basic '+btoa('panel:1234')}, token='f'.repeat(64);
  const expectedHash=Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
  const deviceChecks=[];
  let approved=false, offline=false;
  h.c.fetch=async(input,options={})=>{
    if(!new URL(input).pathname.endsWith('/rpc/bormex_shipping_device'))return previous(input,options);
    deviceChecks.push({method:options.method,params:JSON.parse(options.body)});
    return Response.json({approved,canBuy:false},{status:offline?503:200});
  };
  const catalog=deviceToken=>h.request(catalogPath,'POST',{deviceToken},false,sales);
  const send=deviceToken=>h.request('/api/messages','POST',{channel:'whatsapp',conversationId:h.chat.id,
    to:h.chat.phone,...draft,mediaTemplate:{...draft.mediaTemplate,deviceToken}},false,sales);
  assert.equal((await h.request(catalogPath,'POST',{deviceToken:token},false)).status,401);
  assert.equal((await accepted(await h.request(catalogPath,'GET',null,false,sales))).allowed,false);
  assert.equal((await h.request(catalogPath,'POST',{deviceToken:token,action:'request'},false,sales)).status,400);
  for(const invalid of [undefined,'12345678','X'.repeat(64)]){
    assert.equal((await accepted(await catalog(invalid))).allowed,false);
    assert.equal((await send(invalid)).status,403);
  }
  assert.equal(deviceChecks.length,0);
  assert.equal((await accepted(await catalog(token))).allowed,false);
  assert.equal((await send(token)).status,403);
  assert.equal(h.lookups.length,0);
  approved=true;
  const current=await catalog(token);
  assert.match(current.headers.get('cache-control'),/no-store/);
  assert.deepEqual((await accepted(current)).templates,[h.option]);
  approved=false;
  assert.equal((await send(token)).status,403);
  approved=true;offline=true;
  assert.equal((await send(token)).status,503);
  assert.equal(h.sends().length,0);
  offline=false;
  const result=await accepted(await send(token));
  assert.equal(result.role,'sales');
  assert.equal(h.sends().length,1);
  assert.equal(deviceChecks.length,6);
  for(const check of deviceChecks)assert.deepEqual(check,{method:'POST',params:{p_action:'check',p_hash:expectedHash,p_id:null}});
  assert(!JSON.stringify([result,h.calls,h.errorLogs]).includes(token));
});

await test('A configured Sales password retains template access without additional device RPCs',async()=>{
  const h=templateHarness('text',{SALES_PANEL_PASSWORD:'own-sales-password'}), draft=await h.prepare();
  const sales={authorization:'Basic '+btoa('panel:own-sales-password')};
  assert.equal((await accepted(await h.request(catalogPath,'POST',{},false,sales))).allowed,true);
  const result=await accepted(await h.request('/api/messages','POST',{channel:'whatsapp',conversationId:h.chat.id,
    to:h.chat.phone,...draft},false,sales));
  assert.equal(result.role,'sales');
  assert.equal(h.sends().length,1);
  assert(!h.calls.some(c=>c.url.endsWith('/rpc/bormex_shipping_device')));
});

await test('A paid POST preserves the Meta billing or template rejection code and never falls back to a normal message',async()=>{
  for(const code of [131042,141006,132001,132015,132016]){
    const h=templateHarness('text'), previous=h.c.fetch;
    h.c.fetch=async(input,options)=>{
      const res=await previous(input,options);
      return new URL(input).pathname.endsWith('/messages')
        ? Response.json({error:{code,message:'private-provider-data'}},{status:400}) : res;
    };
    const res=await h.send(await h.prepare()), result=await res.json();
    assert.equal(res.status,502);
    assert.equal(result.code,code);
    assert.equal(result.uncertain,false);
    assert.match(result.error,[131042,141006].includes(code)?/pago/:/plantilla/);
    assert(!JSON.stringify([result,h.errorLogs]).includes('private-provider-data'));
    assert.equal(h.sends().length,1);
    assert.equal(h.tables.bormex_messages.size,1);
  }
});

await test('Support sends never retry on unknown status, never echo network details or convert an archive error into a rejection',async()=>{
  for(const mode of ['timeout','missing','invalid','server','archive']){
    const h=templateHarness('text',{TEST_SEND_EMPTY:mode==='missing',TEST_ARCHIVE_ERROR:mode==='archive'});
    const previous=h.c.fetch;
    h.c.fetch=async(input,options)=>{
      const res=await previous(input,options);
      if(!new URL(input).pathname.endsWith('/messages'))return res;
      if(mode==='timeout')throw new Error('provider-private');
      if(mode==='invalid')return new Response('provider-private');
      if(mode==='server')return Response.json({error:{message:'provider-private',code:141006}},{status:500});
      return res;
    };
    const res=await h.send(await h.prepare()), result=await res.json();
    assert.equal(h.sends().length,1);
    assert(!JSON.stringify([result,h.errorLogs]).includes('provider-private'));
    if(mode==='archive'){
      assert.equal(res.status,200);
      assert(result.messages[0].id);
      assert.match(result.historyError,/No lo reenvíes/);
    }else{
      assert.equal(res.status,502);
      assert.equal(result.uncertain,true);
      if(mode==='server')assert.equal(result.code,141006);
    }
  }
});

await test('Template catalog is private, omits examples, variable bodies, buttons and unapproved content',async()=>{
  const h=templateHarness('image',{SALES_PANEL_PASSWORD:'test-sales'});
  h.rows.push({...h.row,status:'PENDING',components:[{type:'HEADER',format:'VIDEO'},h.row.components[1]]},
    {...h.row,status:'REJECTED'}, {...h.row,components:[...h.row.components,{type:'BUTTONS'}]},
    {...h.row,components:[h.row.components[0],{type:'BODY',text:'Hola {{1}}'}]});
  assert.equal((await h.request(catalogPath,'GET',null,false)).status,401);
  assert.equal(h.lookups.length,0);
  assert.equal(templateHarness().c.mediaTemplateAccess('sales'),false);
  const res=await h.request(catalogPath,'GET',null,true,{authorization:'Basic '+btoa('sales:test-sales')});
  assert.match(res.headers.get('cache-control'),/no-store/);
  assert.deepEqual(await accepted(res),{allowed:true,templates:[h.option],pending:['video'],billing:{blocked:false,code:null}});
  assert.deepEqual(h.lookups,[null]);
  assert.equal(h.sends().length,0);
});

await test('Billing rejection 141006 blocks only paid templates and never leaks Graph details or causes an automatic retry',async()=>{
  const h=templateHarness();
  const waba=h.health.health_status.entities[1];
  waba.can_send_message='BLOCKED';
  waba.errors=[{error_code:141006,error_description:'sensitive-provider-detail'}];
  const catalog=await accepted(await h.request(catalogPath));
  assert.deepEqual(catalog.billing,{blocked:true,code:141006});
  assert.equal(catalog.templates.length,1);
  assert(!JSON.stringify(catalog).includes('sensitive-provider-detail'));
  const draft=await h.prepare();
  const r=await h.send(draft);
  assert.equal(r.status,409);
  const e=await r.json();
  assert.equal(e.uncertain,false);
  assert.equal(e.code,141006);
  assert.equal(h.sends().length,0);
  assert.equal(h.tables.bormex_messages.size,1);
  h.original.at=ago(3);
  await accepted(await h.send({text:'Respuesta normal'}));
  assert.equal(h.sends().length,1);
  assert.equal(JSON.parse(h.sends()[0].options.body).type,'text');
});

await test('Fresh billing checks handle a change after opening the dialog and unblock video after resolution',async()=>{
  const h=templateHarness('video');
  assert.equal((await accepted(await h.request(catalogPath))).billing.blocked,false);
  const draft=await h.prepare();
  const waba=h.health.health_status.entities[1];
  waba.errors=[{error_code:'131042'}];
  assert.equal((await h.send(draft)).status,409);
  assert.equal(h.sends().length,0);
  waba.errors=[];
  assert.equal((await accepted(await h.request(catalogPath))).billing.blocked,false);
  assert.equal(h.sends().length,0);
  await accepted(await h.send(draft));
  assert.equal(h.sends().length,1);
});

await test('Unknown or mismatched WhatsApp health never claims payment success or starts a paid send',async()=>{
  const h=templateHarness();
  const draft=await h.prepare();
  h.health.id='different';
  assert.equal((await h.request(catalogPath)).status,503);
  h.health.id='12345';
  h.health.health_status.entities=[];
  const r=await h.send(draft);
  assert.equal(r.status,503);
  assert.equal((await r.json()).uncertain,false);
  assert.equal(h.sends().length,0);
});

for(const type of ['image','video'])await test('A reviewed '+type+' header outside 24h uses one official template send and stores its fixed text',async()=>{
  const h=templateHarness(type);
  const draft=await h.prepare();
  const result=await accepted(await h.send(draft));
  assert.deepEqual(h.lookups,[h.option.name]);
  assert.equal(h.sends().length,1);
  const payload=JSON.parse(h.sends()[0].options.body);
  assert.deepEqual(payload,{messaging_account_id:'12345',messaging_product:'whatsapp',recipient_type:'individual',to:h.chat.phone,type:'template',
    template:{name:h.option.name,language:{code:h.option.language},components:[{type:'header',parameters:[{type,[type]:{id:draft.mediaId}}]}]}});
  assert.equal(result.messages[0].text,h.option.text);
  assert.equal(result.messages[0].mediaTemplate.name,h.option.name);
  assert.equal(result.messages[0].attachments[0].type,type);
});

await test('Chargeable template binds the exact file, recipient and choice, requires confirmation and a closed window',async()=>{
  const h=templateHarness(), draft=await h.prepare();
  for(const edit of [{text:'adicional'},{replyToId:h.original.id},{mediaId:'another-id'},{to:'525500000345'},
      {mediaTemplate:{...draft.mediaTemplate,confirmed:false}}]){
    assert.equal((await h.send({...draft,...edit})).status,400);
  }
  for(const edit of [{category:'MARKETING'},{text:'otro'},{language:'en_US'}]){
    assert.equal((await h.send({...draft,mediaTemplate:{...draft.mediaTemplate,...edit}})).status,409);
  }
  for(const status of ['PENDING','PAUSED','REJECTED']){
    h.row.status=status;
    assert.equal((await h.send(draft)).status,409);
  }
  h.row.status='APPROVED';
  h.row.components[0].format='VIDEO';
  assert.equal((await h.send(draft)).status,409);
  h.row.components[0].format='IMAGE';
  h.original.at=ago(2);
  assert.equal((await h.send(draft)).status,409);
  assert.equal(h.sends().length,0);
  assert.equal(h.tables.bormex_messages.size,1);
});

await test('No automatic retry on uncertain template response and no freeform fallback on catalog error',async()=>{
  const h=templateHarness('video',{TEST_SEND_EMPTY:true});
  const draft=await h.prepare();
  const r=await h.send(draft);
  assert.equal(r.status,502);
  assert.equal((await r.json()).uncertain,true);
  assert.equal(h.sends().length,1);
  assert.equal(h.tables.bormex_messages.size,1);
  h.env.WHATSAPP_BUSINESS_ACCOUNT_ID='';
  assert.equal((await h.send(draft)).status,503);
  assert.equal(h.sends().length,1);
});

const messengerWindowPath='/api/conversations/messenger_contact/window?channel=messenger';
const dayMinutes=24*60;
const humanReply={messengerAgent:true,replyToId:undefined};

await test('Messenger window is private, read-only and scoped to the contact and business page',async()=>{
  const h=actionHarness('messenger',{SALES_PANEL_PASSWORD:'test-sales'});
  const path=messengerWindowPath;
  assert.equal((await h.request(path,'GET',null,false)).status,401);
  assert.equal((await h.request(path+'&media_token='+btoa('panel:test-password'),'GET',null,false)).status,401);
  for(const id of ['whatsapp_contact','instagram_contact']){
    assert.equal((await h.request(path.replace(h.chat.id,id))).status,400);
  }
  const result=await h.request(path,'GET',null,true,{authorization:'Basic '+btoa('sales:test-sales')});
  const info=await accepted(result);
  assert.match(result.headers.get('cache-control'),/no-store/);
  assert.equal(info.pageId,h.env.MESSENGER_PAGE_ID);
  assert.equal(info.lastInboundAt,h.original.at);
  assert(Math.abs(Date.now()-Date.parse(info.serverTime))<10000);
  assert.equal(info.agentEligible,false);
  h.original.at=ago(dayMinutes);
  const older=await accepted(await h.request(path));
  assert.equal(older.agentEligible,true);
  assert.equal(Date.parse(older.agentUntil),Date.parse(h.original.at)+7*86400000);
  assert(h.calls.every(c=>c.method==='GET'&&new URL(c.url).hostname==='storage.test'));
});

await test('Messenger keeps ordinary replies as RESPONSE, even after 24h, using the contact ID instead of the phone',async()=>{
  const h=actionHarness('messenger');
  for(const minutes of [2,2*dayMinutes]){
    h.original.at=ago(minutes);
    const res=await accepted(await h.send({replyToId:undefined,to:undefined,contactId:h.chat.contactId,phone:h.chat.phone}));
    const payload=JSON.parse(h.sends().at(-1).options.body);
    assert.equal(payload.messaging_type,'RESPONSE');
    assert(!('tag' in payload));
    assert.equal(payload.recipient.id,h.chat.contactId);
    assert.equal(res.messages[0].to,h.chat.contactId);
    assert(!res.messages[0].messengerAgent);
  }
  assert.equal(h.sends().length,2);
});

await test('Explicit Messenger human replies support quoted text and a quoted private image with one POST each',async()=>{
  const h=actionHarness('messenger');
  h.original.at=ago(7*dayMinutes-2);
  const image=await accepted(await h.upload('messenger'));
  for(const content of [{text:'Sí'},{text:'',mediaStoragePath:image.storagePath,mediaType:'image'}]){
    const res=await accepted(await h.send({...content,messengerAgent:true}));
    const call=h.sends().at(-1);
    assert.match(new URL(call.url).pathname,/\/page123\/messages$/);
    const payload=JSON.parse(call.options.body);
    assert.equal(payload.messaging_type,'MESSAGE_TAG');
    assert.equal(payload.tag,'HUMAN_AGENT');
    assert.deepEqual(payload.recipient,{id:h.chat.contactId});
    assert.deepEqual(payload.reply_to,{mid:h.original.id});
    assert.equal(res.messages[0].messengerAgent,true);
    assert.equal(res.messages[0].replyToId,h.original.id);
    assert.equal(res.messages[0].replyTo.text,h.original.text);
    if(content.text)assert.deepEqual(payload.message,{text:content.text});
    else{
      assert.equal(payload.message.attachment.type,'image');
      assert.match(payload.message.attachment.payload.url,/^https:\/\/storage\.test\/storage\/v1\/object\/sign\//);
      assert.equal(res.messages[0].attachments[0].storagePath,image.storagePath);
      assert(!JSON.stringify(res).includes('token=temporary'));
    }
  }
  assert.equal(h.sends().length,2);
});

await test('Messenger agent status is rechecked before POST and never extends from outgoing messages, reactions or echoes',async()=>{
  const h=actionHarness('messenger');
  const history=h.tables.bormex_messages;
  const window=()=>h.request(messengerWindowPath).then(accepted);
  const checkClosed=async()=>{
    assert.equal((await window()).agentEligible,false);
    const r=await h.send(humanReply);
    assert.equal(r.status,409);
    assert.equal((await r.json()).uncertain,false);
    assert.equal(h.sends().length,0);
  };
  h.original.at=ago(2*dayMinutes);
  assert.equal((await window()).agentEligible,true);
  const add=(id,extra)=>history.set(id,{...h.original,id,at:ago(2*dayMinutes),...extra});
  h.original.at=ago(7*dayMinutes);
  add('sent',{direction:'outbound',status:'sent',from:'page123',to:'contact'});
  add('echo',{is_echo:true});
  add('reaction',{type:'reaction'});
  add('otherContact',{from:'different-contact'});
  add('otherPage',{to:'different-page'});
  add('otherChat',{conversationId:'messenger_another'});
  add('otherChannel',{channel:'instagram'});
  assert.equal((await window()).lastInboundAt,h.original.at);
  await checkClosed();
  history.clear();
  assert.equal((await window()).lastInboundAt,null);
  await checkClosed();
  history.set(h.original.id,h.original);
  h.original.at=ago(2*dayMinutes);
  assert.equal((await window()).agentEligible,true);
  add('customerReply',{at:ago(2)});
  await checkClosed();
  assert.equal(h.chat.unread,3);
});

await test('Only a boolean opt-in on Messenger can request HUMAN_AGENT',async()=>{
  for(const channel of ['whatsapp','instagram','messenger']){
    const h=actionHarness(channel);
    h.original.at=ago(2*dayMinutes);
    for(const value of channel==='messenger'?['true',1]:[true,'true']){
      const r=await h.send({...humanReply,messengerAgent:value});
      assert.equal(r.status,400);
    }
    assert.equal(h.sends().length,0);
    assert.equal(h.tables.bormex_messages.size,1);
  }
});

await test('Messenger refuses mismatched recipients, chats or pages, an ID without a file, and two sends in a single request',async()=>{
  const h=actionHarness('messenger');
  const image=await accepted(await h.upload('messenger'));
  for(const extra of [{to:'other'},{contactId:'other'},{conversationId:'instagram_contact'},{conversationId:'messenger_missing'},
      {text:'',mediaId:'wa-media-id',mediaType:'image'},{text:'hola',mediaStoragePath:image.storagePath,mediaType:'image'}]){
    const r=await h.send({replyToId:undefined,...extra});
    assert(r.status>=400&&r.status<500,'expected rejection for '+JSON.stringify(extra));
  }
  h.chat.businessAccountId='different-page';
  const r=await h.send({replyToId:undefined});
  assert(r.status>=400&&r.status<500);
  assert.equal(h.sends().length,0);
  assert.equal(h.tables.bormex_messages.size,1);
});

await test('Explicit Messenger rejections keep the draft editable, while ambiguous results never trigger an automatic retry',async()=>{
  for(const [kind,status,error,uncertain] of [
    ['window',400,{code:10,error_subcode:2018278,message:'Outside allowed window'},false],
    ['permission',403,{code:10,message:'Permission denied'},false],
    ['server',503,{code:2,message:'Temporary failure'},true],
    ['missing ID',200,null,true],
    ['timeout',0,null,true],
  ]){
    const h=actionHarness('messenger');
    const normal=h.c.fetch;
    let attempts=0;
    h.c.fetch=async(input,options={})=>{
      if(!new URL(input).pathname.endsWith('/messages')||options.method!=='POST')return normal(input,options);
      attempts++;
      if(!status)throw new DOMException('Timed out','TimeoutError');
      return Response.json(error?{error}:{},{status});
    };
    const r=await h.send({replyToId:undefined});
    assert(r.status>=400,kind);
    const result=await r.json();
    assert.equal(result.uncertain,uncertain,kind);
    if(kind==='window'){
      assert.equal(result.code,2018278);
      assert.match(result.error,/24 h|plazo|ventana/i);
    }
    if(kind==='permission')assert.match(result.error,/permiso|autoriz/i);
    assert.equal(attempts,1,kind);
    assert.equal(h.tables.bormex_messages.size,1,kind);
    assert.equal(h.chat.unread,3,kind);
  }
});

await test("The WhatsApp window is private, scoped to the selected CRM chat and read-only", async()=>{
  const h=harness({SALES_PANEL_PASSWORD:'test-sales'});
  const path='/api/conversations/whatsapp_contact/window';
  assert.equal((await h.request(path,'GET',null,false)).status,401);
  assert.equal((await h.request(path+'?media_token='+btoa('panel:test-password'),'GET',null,false)).status,401);
  assert(!h.c.isPathAllowed(path,'GET','guest'));
  assert.equal((await h.request('/api/conversations/missing/window')).status,404);
  assert.equal((await h.request('/api/conversations/messenger_contact/window')).status,400);
  assert.equal((await h.request('/api/conversations/instagram_contact/window')).status,400);
  const r=await h.request(path,'GET',null,true,{authorization:'Basic '+btoa('sales:test-sales')});
  assert.equal(r.status,200);
  assert.match(r.headers.get('cache-control'),/no-store/);
  const {serverTime,...data}=await r.json();
  assert(Math.abs(Date.now()-Date.parse(serverTime))<10000);
  assert.deepEqual(data,{lastInboundAt:null,expiresAt:null,open:null});
  const phone='525500000111',id='whatsapp_'+phone,at=ago(5);
  h.tables.bormex_conversations.set(id,{id,channel:'whatsapp',phone});
  h.tables.bormex_messages.set('msg',{conversationId:id,direction:'inbound',from:'5215500000111',at});
  const result=await accepted(await h.request('/api/conversations/'+id+'/window'));
  assert.equal(result.open,true);
  assert.equal(result.lastInboundAt,at);
  assert(!h.calls.some(c=>c.method!=='GET'));
});

await test("70h since the last customer message blocks media and text before Meta without changing unread, history or FAQ", async()=>{
  const h=actionHarness();
  const {original,chat}=h;
  const path='/api/conversations/'+chat.id+'/window';
  original.at=ago(70*60);
  original.sourceField='history';
  chat.lastAt=ago(1);
  const add=(id,fields)=>h.tables.bormex_messages.set(id,{...original,at:ago(2),id,...fields});
  for(let i=0;i<220;i++)add('out'+i,{direction:'outbound',from:'business',to:chat.phone,status:'sent'});
  for(let i=0;i<10;i++)add('system'+i,{text:'[system]'});
  add('reaction',{type:'reaction'});
  add('revoke',{type:'revoke',text:''});
  add('oldReaction',{text:'Reaccionó 👍'});
  add('echo',{sourceField:'smb_message_echoes'});
  add('fromMe',{fromMe:true});
  add('status',{type:'status'});
  add('service',{type:'system'});
  add('otherChat',{conversationId:'whatsapp_other'});
  add('wrongChannel',{channel:'instagram'});
  add('wrongSender',{from:'14155550000'});
  const data=await accepted(await h.request(path));
  assert.equal(data.lastInboundAt,original.at);
  assert.equal(data.open,false);
  assert.equal(Date.parse(data.expiresAt),Date.parse(original.at)+86400000);
  const count=h.tables.bormex_messages.size;
  const before=structuredClone(chat);
  for(const extra of [{text:'seguimiento'},{text:'',mediaType:'image',mediaId:'fake'},{text:'',mediaType:'audio',mediaId:'fake',mediaMimeType:'audio/ogg',voice:true}]){
    const r=await h.send(extra), problem=await r.json();
    assert.equal(r.status,409);
    assert.equal(problem.uncertain,false);
    assert.equal(problem.code,131047);
    assert.match(problem.error,/24 horas.*manualmente desde WhatsApp/i);
    assert.match(problem.error,/plantillas disponibles/i);
  }
  assert.deepEqual(h.tables.bormex_conversations.get(chat.id),before);
  assert.equal(h.tables.bormex_messages.size,count);
  assert(!h.calls.some(c=>c.method==='POST'));
  assert.equal(h.sends().length,0);
});

await test("131047 closes only the affected window until a newer customer message, including legacy history",async()=>{
  const h=actionHarness(),path='/api/conversations/'+h.chat.id+'/window';
  const failure={id:'failed',conversationId:h.chat.id,to:h.chat.phone,channel:'whatsapp',status:'failed',
    direction:'outbound',deliveryError:{code:131047},at:ago(2),failedAt:ago(0)};
  h.tables.bormex_messages.set(failure.id,failure);
  const get=async()=>accepted(await h.request(path));
  assert.equal((await get()).open,false);
  assert.equal((await h.send()).status,409);
  h.tables.bormex_messages.delete(h.original.id);
  const rejected=await get();
  assert.equal(rejected.lastInboundAt,null);
  assert.equal(rejected.open,false);
  const fresh={id:'history',conversationId:h.chat.id,direction:'in',sourceField:'history',at:ago(1),text:'[image]'};
  h.tables.bormex_messages.set(fresh.id,fresh);
  assert.equal((await get()).open,true);
  failure.at=ago(0);failure.deliveryError.code=131053;
  assert.equal((await get()).open,true);
  await accepted(await h.send({replyToId:undefined}));
  assert.equal(h.sends().length,1);
  const now=Date.now(), day=86400000;
  assert.equal(h.c.whatsappWindowState(now-day,0,now).open,false);
  assert.equal(h.c.whatsappWindowState(now-day+1,0,now).open,true);
});

await test("Inconclusive WhatsApp history stays unknown and Meta still decides, including a synchronous 131047",async()=>{
  const h=actionHarness(),path='/api/conversations/'+h.chat.id+'/window';
  h.original.at='unknown';
  assert.equal((await accepted(await h.request(path))).open,null);
  h.env.TEST_WINDOW_UNAVAILABLE=true;
  h.original.at=ago(70*60);
  assert.equal((await accepted(await h.request(path))).open,null);
  await accepted(await h.send({replyToId:undefined}));
  assert.equal(h.sends().length,1);
  const denied=actionHarness('whatsapp',{TEST_SEND_WINDOW:true});
  const r=await denied.send({text:'',mediaId:'asset',mediaType:'image'}),problem=await r.json();
  assert.equal(r.status,409);
  assert.equal(problem.uncertain,false);
  assert.equal(problem.code,131047);
  assert.match(problem.error,/24 horas.*manualmente desde WhatsApp/);
  assert.match(problem.error,/plantillas disponibles/i);
  assert(!problem.error.includes('untrusted'));
  assert.equal(denied.sends().length,1);
  assert.equal(denied.tables.bormex_messages.size,1);
  assert.equal(denied.chat.unread,3);
});

await test('A WhatsApp text or uploaded photo quotes the exact original with server-resolved context',async()=>{
  const h=actionHarness();
  const photo=await accepted(await h.upload('whatsapp'));
  for(const [type,media] of [['text',{}],['image',{mediaId:photo.mediaId,mediaStoragePath:photo.storagePath}]]){
    const result=await accepted(await h.send({...media,replyTo:{text:'Reemplazo del cliente'}}));
    const payload=JSON.parse(h.sends().at(-1).options.body);
    assert.equal(payload.type,type);
    assert.deepEqual(payload.context,{message_id:h.original.id});
    assert.equal(payload.to,h.chat.phone);
    if(type==='image'){assert.equal(payload.image.id,photo.mediaId);assert.equal(payload.image.caption,'Sí');}
    else assert.equal(payload.text.body,'Sí');
    const [sent]=result.messages;
    assert.equal(sent.replyToId,h.original.id);
    assert.deepEqual(sent.replyTo,{id:h.original.id,direction:'inbound',text:h.original.text,type:''});
    assert.equal(h.tables.bormex_messages.get(sent.id).replyToId,h.original.id);
    assert(!JSON.stringify(sent).includes('Reemplazo del cliente'));
  }
  assert.equal(h.sends().length,2);
});

await test('Replies and reactions reject mismatched chats, channels and recipients before dispatch',async()=>{
  const h=actionHarness();
  const other={...h.chat,id:'whatsapp_other',phone:'529999999999',contactId:'529999999999'};
  h.tables.bormex_conversations.set(other.id,other);
  const rejected=async result=>assert.equal(result.status,400,await result.clone().text());
  await rejected(await h.send({to:other.phone}));
  await rejected(await h.send({conversationId:other.id,to:other.phone}));
  await rejected(await h.send({channel:'messenger',to:'contact'}));
  await rejected(await h.send({replyToId:'wamid.missing'}));
  await rejected(await h.react('👍','',{conversationId:other.id}));
  h.original.from=other.phone;
  await rejected(await h.send());
  await rejected(await h.react('👍'));
  h.original.from=h.chat.phone;
  h.original.channel='instagram';
  await rejected(await h.send());
  await rejected(await h.react('👍'));
  assert.equal(h.sends().length,0);
  assert.equal(h.reactionEvents.size,0);
  assert.equal(h.tables.bormex_messages.size,1);
});

await test('WhatsApp reactions set, change, reject stale edits and clear without creating messages',async()=>{
  const h=actionHarness(),before=structuredClone(h.chat);
  const steps=[['👍🏾',''],['❤️','👍🏾'],['','❤️']];
  for(const [emoji,previous] of steps){
    const delta=await accepted(await h.react(emoji,previous));
    assert.equal(delta.partial,true);
    assert.equal(delta.messages.length,1);
    const [row]=delta.messages;
    assert.equal(row.id,h.original.id);
    assert.equal(row.text,h.original.text);
    assert.deepEqual(row.reactions,emoji?{outbound:emoji}:{});
    const payload=JSON.parse(h.sends().at(-1).options.body);
    assert.equal(payload.to,h.chat.phone);
    assert.equal(payload.type,'reaction');
    assert.deepEqual(payload.reaction,{message_id:h.original.id,emoji});
    assert(!payload.text && !payload.context);
    const data=await accepted(await h.history(10));
    assert.deepEqual(data.reactionsByMessage[h.original.id].reactions,row.reactions);
    if(!previous){
      assert.equal((await h.react('🎉','')).status,409);
      await accepted(await h.react(emoji,emoji)); // An identical desired state needs no additional provider call.
    }
  }
  assert.equal(h.sends().length,steps.length);
  assert.deepEqual([...h.reactionEvents.values()].map(e=>[e.actor,e.targetId,e.emoji]),steps.map(([emoji])=>['outbound',h.original.id,emoji]));
  assert.deepEqual(h.tables.bormex_conversations.get(h.chat.id),before);
  assert.equal(h.tables.bormex_messages.size,1);
  assert.equal(h.tables.bormex_leads.size,0);
});

await test('Reactions require CRM access, one emoji and a recent incoming WhatsApp message',async()=>{
  const h=actionHarness();
  assert.equal((await h.request(reactionPath,'POST',{},false)).status,401);
  assert(h.c.isPathAllowed(reactionPath,'POST','sales'));
  assert(!h.c.isPathAllowed(reactionPath,'POST','guest'));
  for(const value of ['sí','<b>','👍👍','👍 ok','5',undefined,null]){
    assert.equal((await h.react(value)).status,400,value);
  }
  h.original.at=ago(30*24*60+1);
  assert.equal((await h.react('👍')).status,400);
  h.original.at=ago(20);h.original.direction='outbound';h.original.to=h.chat.phone;
  assert.equal((await h.react('👍')).status,400);
  assert.equal(h.sends().length,0);
  assert.equal(h.reactionEvents.size,0);
  h.original.direction='inbound';h.original.at=ago(30*24*60-1);
  await accepted(await h.react('👩‍💻'));
});

await test('A missing WhatsApp response ID never becomes a confirmed reaction',async()=>{
  const h=actionHarness('whatsapp',{TEST_SEND_EMPTY:true});
  assert.equal((await h.react('✅')).status,502);
  assert.equal(h.sends().length,1);
  assert.equal(h.reactionEvents.size,0);
  assert.equal(h.tables.bormex_messages.size,1);
});

await test('Older quotes hydrate from their own chat and expose only the preview fields',async()=>{
  const h=actionHarness();
  const fromOldPage={...h.original,id:'wamid.photo',text:'[image]',direction:'outbound',at:ago(50),
    attachments:[{type:'image',url:'https://private.test/image',storagePath:'internal/private'}]};
  const fromOtherChat={...h.original,id:'wamid.other',text:'Solo del otro chat',conversationId:'whatsapp_other'};
  const fromOtherChannel={...h.original,id:'mid.other',text:'Solo de Messenger',channel:'messenger'};
  const replies=[fromOldPage,fromOtherChat,fromOtherChannel].map((row,i)=>({
    ...h.original,id:'wamid.response'+i,replyToId:row.id,at:ago(2-i),text:'Gracias',
  }));
  for(const row of [fromOldPage,fromOtherChat,fromOtherChannel,...replies])h.tables.bormex_messages.set(row.id,row);
  const data=await accepted(await h.history(3));
  assert(data.hasMore);
  assert.deepEqual(data.messages.map(m=>m.id),replies.map(m=>m.id));
  assert.deepEqual(data.messages[0].replyTo,{id:fromOldPage.id,direction:'outbound',text:'[image]',type:'image'});
  for(const row of data.messages.slice(1))assert(!row.replyTo);
  assert(!/private\.test|internal\/private|Solo del otro chat|Solo de Messenger/.test(JSON.stringify(data)));
});

for(const [channel,host,endpoint,emoji,providerEmoji] of [
  ['messenger','graph.facebook.com','page123','🎉','🎉'],
  ['instagram','graph.facebook.com','page123','❤️','love'],
  ['instagram','graph.instagram.com','ig123','👍🏾','👍🏾'],
]){
  await test(channel+' via '+host+': native quote, reaction and removal use the correct account and recipient',async()=>{
    const h=actionHarness(channel,host==='graph.instagram.com'?{INSTAGRAM_LOGIN_MODE:'instagram'}:{});
    const quote=await accepted(await h.send());
    assert.equal(quote.messages[0].replyToId,h.original.id);
    if(providerEmoji==='love')assert.equal((await h.react('🎉')).status,400);
    const added=await accepted(await h.react(emoji));
    assert.deepEqual(added.messages[0].reactions,{outbound:emoji});
    const cleared=await accepted(await h.react('',emoji));
    assert.deepEqual(cleared.messages[0].reactions,{});
    const sends=h.sends();
    assert.equal(sends.length,3);
    for(const call of sends){
      const url=new URL(call.url);
      assert.equal(url.hostname,host);
      assert(url.pathname.endsWith('/'+endpoint+'/messages'));
    }
    const [message,add,clear]=sends.map(x=>JSON.parse(x.options.body));
    const recipient={id:h.chat.contactId};
    assert.deepEqual(message.recipient,recipient);
    assert.deepEqual(message.message,{text:'Sí'});
    assert.deepEqual(message.reply_to,{mid:h.original.id});
    if(channel==='messenger')assert.equal(message.messaging_type,'RESPONSE');
    assert.deepEqual(add,{recipient,sender_action:'react',payload:{message_id:h.original.id,reaction:providerEmoji}});
    assert.deepEqual(clear,{recipient,sender_action:'unreact',payload:{message_id:h.original.id}});
  });
}

await test('A signed WhatsApp response keeps context.id so an earlier message can be quoted',async()=>{
  const h=faqHarness();
  const original={id:'wamid.older',conversationId:h.faqCid,channel:'whatsapp',direction:'outbound',text:'El azul está listo',at:ago(10)};
  h.tables.bormex_messages.set(original.id,original);
  const body=h.faqPayload({id:'wamid.answer',referral:undefined,context:{id:original.id},text:{body:'Perfecto'}});
  await accepted(await h.faqPost(body));
  assert.equal(h.tables.bormex_messages.get('wamid.answer')?.replyToId,original.id);
  const data=await accepted(await h.request('/api/conversations/'+h.faqCid+'/messages?limit=1'));
  assert.deepEqual(data.messages[0].replyTo,{id:original.id,direction:'outbound',text:original.text,type:''});
});

await test('WhatsApp revokes with no verified target never create messages, reset unread, trigger automation or remove an inferred original',async()=>{
  const h=faqHarness();
  const chat={id:h.faqCid,channel:'whatsapp',phone:h.faqPhone,lastAt:ago(1500),lastMessage:'Hola',unread:2};
  const original={id:'wamid.original',conversationId:chat.id,channel:'whatsapp',direction:'inbound',from:h.faqPhone,text:'Hola',at:chat.lastAt};
  h.tables.bormex_conversations.set(chat.id,{...chat});
  h.tables.bormex_messages.set(original.id,{...original});
  const event={id:'wamid.drop',type:'revoke',text:undefined,context:{id:original.id}};
  const withTarget={...event,revoke:{original_message_id:original.id}};
  const wrongPhone=h.faqPayload(withTarget),wrongBusiness=h.faqPayload(withTarget);
  wrongPhone.entry[0].changes[0].value.metadata.phone_number_id='other';
  wrongBusiness.entry[0].id='other';
  for(const [body,signed] of [[h.faqPayload(withTarget),false],[wrongPhone,true],[wrongBusiness,true],
      [h.faqPayload(event),true],[h.faqPayload({...withTarget,timestamp:'invalid'}),true],[h.faqPayload({...withTarget,from:'123'}),true],
      [h.faqPayload({...event,revoke:{original_message_id:'invalid id'}}),true],
      [h.faqPayload({...event,from:'522211738150',to:h.faqPhone},'smb_message_echoes'),true]]){
    const response=await accepted(await h.faqPost(body,signed));
    assert.equal(response.messages,0);
    assert.equal(response.leads,0);
    assert.equal(response.metaCapi.events,0);
  }
  assert.equal(h.calls.some(c=>c.url.endsWith('/rpc/bormex_revoke_messages')),false);
  assert.equal(h.calls.some(c=>c.url.endsWith('/rpc/bormex_revoked_ids')),false);
  assert.equal(h.tables.bormex_messages.size,1);
  assert.deepEqual(h.tables.bormex_messages.get(original.id),original);
  assert.deepEqual(h.tables.bormex_conversations.get(chat.id),chat);
  assert.equal(h.faqDispatches.size,0);
  assert.equal(h.faqSends().length,0);
  const window=await accepted(await h.request('/api/conversations/'+chat.id+'/window'));
  assert.equal(window.open,false);
  assert.equal(window.lastInboundAt,original.at);
});

await test('Signed WhatsApp revokes batch both actors once, retain deleted targets, and use safe quotes even across pages',async()=>{
  const h=faqHarness(),phone=h.faqPhone,conversationId=h.faqCid;
  const stamp=Math.floor(Date.now()/1000);
  const original={id:'wamid.original',channel:'whatsapp',conversationId,direction:'inbound',from:phone,at:ago(10),text:'Privado',attachments:[{type:'image',id:'private'}]};
  const echo={...original,id:'wamid.echo',direction:'outbound',from:'522211738150',to:phone,at:ago(9)};
  const reply={...original,id:'wamid.answer',text:'Ok',attachments:[],replyToId:echo.id,at:ago(8)};
  for(const row of [original,echo,reply])h.tables.bormex_messages.set(row.id,{...row});
  const event=(row)=>({id:row.id+'.drop',timestamp:stamp,type:'revoke',text:undefined,from:row.from,to:row.to,revoke:{original_message_id:row.id}});
  const body=h.faqPayload(event(original)),other=h.faqPayload(event(echo),'smb_message_echoes').entry[0].changes[0];
  other.value.message_echoes=other.value.messages;
  delete other.value.messages;
  body.entry[0].changes.push(other);
  for(let i=0;i<2;i++){
    const response=await accepted(await h.faqPost(body));
    assert.equal(response.messages,0);
    assert.equal(response.leads,0);
    assert.equal(response.metaCapi.events,0);
    const calls=h.calls.filter(c=>c.url.endsWith('/rpc/bormex_revoke_messages'));
    assert.equal(calls.length,i+1);
    assert.deepEqual(JSON.parse(calls.at(-1).options.body),{p_events:[original,echo].map(row=>({
      eventId:row.id+'.drop',targetId:row.id,conversationId,actor:row.direction,at:new Date(stamp*1000).toISOString()
    }))});
  }
  const history=limit=>h.request('/api/conversations/'+conversationId+'/messages?limit='+limit).then(accepted);
  const data=await history(10);
  assert.equal(data.messages.length,3);
  assert(data.messages.slice(0,2).every(m=>m.deleted&&m.text===''&&m.attachments.length===0));
  assert.deepEqual((await history(1)).messages[0].replyTo,{id:echo.id,direction:'outbound',deleted:true,type:'deleted',status:'deleted',text:''});
  assert.equal(h.faqDispatches.size,0);
  assert.equal(h.faqSends().length,0);
});

await test('Revoke and customer message in one batch skip FAQ, CAPI and reactions for the deleted target only',async()=>{
  const h=faqHarness(),id='wamid.current',body=h.faqPayload({id});
  const messages=body.entry[0].changes[0].value.messages;
  messages.unshift({...messages[0],id:'wamid.undo',type:'revoke',text:undefined,revoke:{original_message_id:id}});
  messages.push({...messages[1],id:'wamid.clap',type:'reaction',text:undefined,reaction:{message_id:id,emoji:'👏'}});
  const response=await accepted(await h.faqPost(body));
  assert.equal(response.messages,1);
  assert.equal(response.metaCapi.events,0);
  assert.equal(h.tables.bormex_messages.get(id).deleted,true);
  assert.equal(h.reactionEvents.size,0);
  assert.equal(h.faqDispatches.size,0);
  assert.equal(h.faqSends().length,0);
});

await test('A delayed WhatsApp original cannot restore a deleted preview, create a lead, copy a photo or dispatch an FAQ',async()=>{
  const h=faqHarness(),id='wamid.delayed';
  const chat={id:h.faqCid,channel:'whatsapp',phone:h.faqPhone,lastAt:ago(10),lastMessage:'Hola',unread:1};
  h.tables.bormex_conversations.set(chat.id,{...chat});
  const drop=h.faqPayload({id:'wamid.drop',type:'revoke',text:undefined,revoke:{original_message_id:id}});
  await accepted(await h.faqPost(drop));
  await accepted(await h.faqPost(h.faqPayload({id:'wamid.other',from:'525512345670',type:'revoke',text:undefined,revoke:{original_message_id:id}})));
  const late=h.faqPayload({id,text:undefined,type:'image',image:{id:'11223344',caption:'Foto retirada'}});
  const response=await accepted(await h.faqPost(late));
  assert.equal(response.messages,0);
  assert.equal(response.leads,0);
  assert.equal(response.metaCapi.events,0);
  assert.deepEqual(h.tables.bormex_conversations.get(chat.id),chat);
  assert.equal(h.tables.bormex_messages.size,0);
  assert.equal(h.faqDispatches.size,0);
  assert.equal(h.calls.some(call=>call.url.includes('graph.facebook.com')||call.url.includes('/storage/v1/')),false);
  const batch=h.faqPayload({id:'wamid.kept',referral:undefined,text:{body:'Sí llegó'}});
  batch.entry[0].changes[0].value.messages.push(...late.entry[0].changes[0].value.messages);
  const next=await accepted(await h.faqPost(batch));
  assert.equal(next.messages,1);
  assert.equal(next.metaCapi.events,1);
  assert.equal(h.tables.bormex_conversations.get(chat.id).lastMessage,'Sí llegó');
  assert.equal(h.tables.bormex_conversations.get(chat.id).unread,2);
  const lookups=h.calls.filter(call=>call.url.endsWith('/rpc/bormex_revoked_ids'));
  assert.deepEqual(lookups.map(call=>JSON.parse(call.options.body).p_ids),[[id],['wamid.kept',id]]);
});

await test('A WhatsApp revoke must match the original chat, sender side and message ID',async()=>{
  for(const different of [{from:'525512345670'},{from:'522211738150',to:'525512345678'},{id:'wamid.other'}]){
    const h=faqHarness(),id='wamid.kept';
    const drop=h.faqPayload({id:'wamid.drop',type:'revoke',text:undefined,revoke:{original_message_id:id}});
    await accepted(await h.faqPost(drop));
    const response=await accepted(await h.faqPost(h.faqPayload({id,referral:undefined,...different})));
    assert.equal(response.messages,1);
    assert.equal(response.metaCapi.events,different.to?0:1);
  }
});

await test('A failed revoke RPC returns a retryable webhook failure without dispatching anything',async()=>{
  const h=faqHarness({TEST_REVOKE_ERROR:true});
  const body=h.faqPayload({id:'wamid.drop',type:'revoke',text:undefined,revoke:{original_message_id:'wamid.original'}});
  assert.equal((await h.faqPost(body)).status,503);
  assert.equal(h.tables.bormex_messages.size,0);
  assert.equal(h.faqSends().length,0);
  const unavailable=faqHarness({TEST_REVOKE_READ_ERROR:true});
  assert.equal((await unavailable.faqPost(unavailable.faqPayload())).status,503);
  assert.equal(unavailable.tables.bormex_messages.size,0);
  assert.equal(unavailable.faqSends().length,0);
});

function localWhatsAppParser() {
  const local=fs.readFileSync(new URL('../server.mjs',import.meta.url),'utf8');
  return vm.runInNewContext(['extractWhatsAppEvents','getWhatsAppMessageItems','collectNestedWhatsAppMessages',
    'isWhatsAppSystemEvent','looksLikeWhatsAppMessage','isWhatsAppEcho','normalizePhone','extractMessageText','extractMessageAttachments','timestampToIso']
    .map(name=>fn(local,name)).join('\n')+'\nextractWhatsAppEvents',{process:{env:{}}});
}

await test('WhatsApp: los eventos de cuenta no crean chats, avisos, consultas, conversiones ni ventas',async()=>{
  const local=localWhatsAppParser();
  for(const type of ['system','status','SYSTEM']){
    const h=faqHarness();
    const payload=h.faqPayload({id:'wamid.system-only',type,text:undefined,
      system:{type:'user_changed_number',body:'Cambio de cuenta',wa_id:'525555000000',
        embedded:{type:'text',from:h.faqPhone,id:'wamid.nested',text:{body:'Omitir'}}}});
    const initial=JSON.stringify([...h.tables.bormex_conversations]);
    for(const body of [payload,structuredClone(payload)]){
      if(body!==payload){
        const change=body.entry[0].changes[0];
        change.field='history';
        change.value.history=[{threads:[{messages:change.value.messages}]}];
        delete change.value.messages;
      }
      for(const parsed of [h.c.extractWhatsAppEvents(body,true),local(body)]){
        assert.equal(parsed.conversations.length,0);assert.equal(parsed.messages.length,0);assert.equal(parsed.leads.length,0);
      }
      for(const signed of [true,true,false]){
        const r=await accepted(await h.faqPost(body,signed));
        assert.equal(r.messages,0);assert.equal(r.leads,0);assert.equal(r.metaCapi.events,0);
      }
    }
    assert.equal(JSON.stringify([...h.tables.bormex_conversations]),initial);
    assert.equal(h.tables.bormex_messages.size,0);
    assert.equal(h.tables.bormex_leads.size,0);
    assert.equal(h.faqDispatches.size,0);assert.equal(h.faqSends().length,0);
    assert.equal(h.calls.filter(c=>c.url.endsWith('/rpc/bormex_receive_whatsapp')).length,0);
  }
});

await test('WhatsApp: un evento técnico en el lote conserva el texto literal, el adjunto y el acuse de entrega',async()=>{
  const local=localWhatsAppParser();
  for(const reverse of [true,false]){
    const h=faqHarness();
    h.tables.bormex_settings.set('whatsappAdsFaq',{enabled:false});
    const payload=h.faqPayload({id:'wamid.literal',type:'text',text:{body:'[system]'},referral:undefined});
    const v=payload.entry[0].changes[0].value;
    const original=v.messages[0];
    const notice={...original,id:'wamid.system',type:'system',text:undefined,system:{type:'user_changed_user_id'}};
    v.messages.push(notice,{...original,id:'wamid.photo',type:'image',text:undefined,image:{id:'554433'}});
    if(reverse)v.messages.reverse();
    v.statuses=[{id:'wamid.delivery',status:'read',timestamp:original.timestamp}];
    for(const parsed of [h.c.extractWhatsAppEvents(payload,true),local(payload)]){
      assert.equal(parsed.messages.length,2);assert.equal(parsed.conversations.length,2);
      assert.equal(parsed.messages.find(x=>x.id===original.id).text,'[system]');
      assert.equal(parsed.messages.find(x=>x.id==='wamid.photo').attachments[0].id,'554433');
    }
    const r=await accepted(await h.faqPost(payload));
    assert.equal(r.messages,2);assert.equal(r.receipts,1);assert.equal(r.metaCapi.events,2);
    assert.equal(h.tables.bormex_messages.size,2);
    assert.equal(h.tables.bormex_messages.has(notice.id),false);
    assert.equal(h.faqSends().length,0);
  }
});

await test('Nested WhatsApp history skips revoke payloads while literal [revoke] text survives both edge and local parsers',async()=>{
  const h=faqHarness();
  const body=h.faqPayload({id:'wamid.literal',text:{body:'[revoke]'},referral:undefined});
  const history=structuredClone(body),change=history.entry[0].changes[0],literal=change.value.messages[0];
  change.field='history';
  delete change.value.messages;
  change.value.history=[{threads:[{messages:[literal,{...literal,id:'wamid.drop',type:'revoke',text:undefined,
    revoke:{original_message_id:literal.id,content:{...literal,id:'wamid.nested'}}}]}]}];
  const parser=localWhatsAppParser();
  for(const parsed of [h.c.extractWhatsAppEvents(history,true),parser(history)]){
    assert.equal(parsed.messages.length,1);
    assert.equal(parsed.messages[0].text,'[revoke]');
    assert.equal(parsed.messages[0].type,'text');
    assert.equal(parsed.conversations.length,1);
    assert.equal(parsed.conversations[0].lastMessage,'[revoke]');
  }
  assert.equal(h.c.extractWhatsAppEvents(history,true).revokeEvents[0].targetId,literal.id);
  const response=await accepted(await h.faqPost(body));
  assert.equal(response.messages,1);
  assert.equal(response.metaCapi.events,1);
  assert.equal((await accepted(await h.request('/api/conversations/'+h.faqCid+'/window'))).open,true);
  const stored=h.tables.bormex_messages.get(literal.id);
  const event={...stored,id:'wamid.old',type:'revoke',text:''};
  h.tables.bormex_messages.set(event.id,event);
  const replies=[stored,event].map(row=>({...stored,id:row.id+'.reply',replyToId:row.id,text:'Hola'}));
  await h.c.hydrateQuotes(replies,h.faqCid);
  assert.equal(replies[0].replyTo.type,'text');
  assert.equal(replies[0].replyTo.text,'[revoke]');
  assert(!replies[1].replyToId&&!replies[1].replyTo);
});

await test('WhatsApp removes actions on deleted messages and revoke events without contacting the provider',async()=>{
  for(const fields of [{type:'deleted',status:'deleted',deleted:true},{type:'revoke'}]){
    const h=actionHarness();
    Object.assign(h.original,fields);
    assert.equal((await h.react('💯')).status,400);
    assert.equal((await h.send()).status,400);
    assert.equal(h.sends().length,0);
  }
});

await test('Only verified WhatsApp reactions update history, without leads, FAQ sends or unread messages',async()=>{
  const h=faqHarness();
  const chat={id:h.faqCid,channel:'whatsapp',contactId:h.faqPhone,phone:h.faqPhone,lastAt:ago(3),lastMessage:'Buen día',unread:1};
  h.tables.bormex_conversations.set(chat.id,{...chat});
  const original={id:'wamid.greeting',conversationId:chat.id,channel:'whatsapp',direction:'outbound',text:chat.lastMessage,at:chat.lastAt};
  h.tables.bormex_messages.set(original.id,original);
  const event=(id,emoji)=>h.faqPayload({id,type:'reaction',text:undefined,reaction:{message_id:original.id,emoji}});
  const body=event('wamid.customer','😊');
  await h.faqPost(body,false);
  const wrongPhone=structuredClone(body);
  wrongPhone.entry[0].changes[0].value.metadata.phone_number_id='unknown';
  await h.faqPost(wrongPhone);
  const wrongAccount=structuredClone(body);
  wrongAccount.entry[0].id='unknown';
  await h.faqPost(wrongAccount);
  assert.equal(h.reactionEvents.size,0);
  for(const item of [body,body,event('wamid.undo','')]){
    const response=await accepted(await h.faqPost(item));
    assert.equal(response.messages,0);
    assert.equal(response.leads,0);
    assert.equal(response.metaCapi.events,0);
    const data=await accepted(await h.request('/api/conversations/'+chat.id+'/messages?limit=10'));
    const expected=item===body?{inbound:'😊'}:{};
    assert.deepEqual(data.reactionsByMessage[original.id].reactions,expected);
    assert.deepEqual(data.messages[0].reactions,expected);
  }
  assert.equal(h.reactionEvents.size,2);
  assert.equal(h.tables.bormex_leads.size,0);
  assert.equal(h.tables.bormex_messages.size,1);
  assert.deepEqual(h.tables.bormex_conversations.get(chat.id),chat);
  assert.equal(h.faqDispatches.size,0);
  assert.equal(h.faqSends().length,0);
});

async function signedActionWebhook(h,path,body,secret){
  const key=await webcrypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const bytes=await webcrypto.subtle.sign('HMAC',key,new TextEncoder().encode(JSON.stringify(body)));
  return h.request(path,'POST',body,false,{'x-hub-signature-256':'sha256='+Buffer.from(bytes).toString('hex')});
}

await test('A verified failed WhatsApp delivery restores the prior reaction without retrying or touching the target text',async()=>{
  const h=actionHarness('whatsapp',{WHATSAPP_SEND_APP_SECRET:'actions-test',WHATSAPP_BUSINESS_ACCOUNT_ID:'123456789012345'});
  await accepted(await h.react('👍'));
  const changed=await accepted(await h.react('❤️','👍'));
  const id=[...h.reactionEvents.values()].at(-1).eventId;
  const body={object:'whatsapp_business_account',entry:[{id:h.env.WHATSAPP_BUSINESS_ACCOUNT_ID,changes:[{field:'messages',value:{
    metadata:{phone_number_id:'wa123'},statuses:[{id,status:'failed',timestamp:String(Math.floor(Date.now()/1000)),errors:[{code:131047}]}],
  }}]}]};
  await accepted(await h.request('/webhooks/whatsapp','POST',body,false));
  assert.equal((await accepted(await h.history(1))).messages[0].reactions.outbound,'❤️');
  await accepted(await signedActionWebhook(h,'/webhooks/whatsapp',body,h.env.WHATSAPP_SEND_APP_SECRET));
  const data=await accepted(await h.history(1));
  assert.equal(data.messages[0].text,h.original.text);
  assert.equal(data.messages[0].reactions.outbound,'👍');
  assert(data.messages[0].reactionVersion>changed.messages[0].reactionVersion);
  assert.match(data.messages[0].reactionError,/no entregó/);
  assert.equal(h.sends().length,2);
  assert.equal(h.tables.bormex_messages.size,1);
});

await test('Signed social reactions use the account secret, keep both actors separate and never create chat messages',async()=>{
  for(const [channel,account,object] of [['messenger','page123','page'],['instagram','ig123','instagram']]){
    const h=actionHarness(channel,{MESSENGER_APP_SECRET:'page-secret',INSTAGRAM_APP_SECRET:'ig-secret'});
    const secret=channel==='messenger'?h.env.MESSENGER_APP_SECRET:h.env.INSTAGRAM_APP_SECRET;
    const original=h.original.id;
    const inbound={sender:{id:'contact'},recipient:{id:account},timestamp:Date.now()-5000};
    const wrap=(...messaging)=>({object,entry:[{id:account,messaging}]});
    const event=wrap({...inbound,reaction:{mid:original,action:'react',reaction:'love'}});
    const signed=body=>signedActionWebhook(h,'/webhooks/meta',body,secret);
    await signedActionWebhook(h,'/webhooks/meta',event,'unrelated-secret');
    assert.equal(h.reactionEvents.size,0);
    await accepted(await signed(event));
    await accepted(await signed(event));
    assert.equal(h.reactionEvents.size,1);
    const echo={sender:inbound.recipient,recipient:inbound.sender,timestamp:Date.now()-1000,reaction:{mid:original,action:'react',emoji:'👍'}};
    await accepted(await signed(wrap(echo)));
    assert.deepEqual((await accepted(await h.history(1))).messages[0].reactions,{inbound:'❤️',outbound:'👍'});
    await accepted(await signed(wrap({...inbound,timestamp:Date.now(),reaction:{mid:original,action:'unreact'}})));
    assert.deepEqual((await accepted(await h.history(1))).messages[0].reactions,{outbound:'👍'});
    assert.equal(h.tables.bormex_messages.size,1);
    assert.equal(h.sends().length,0);
    const response=h.c.extractMetaMessagingEvents(wrap({...inbound,message:{mid:'mid.reply',text:'Perfecto',reply_to:{mid:original}}}));
    assert.equal(response.messages[0].replyToId,original);
  }
});

await test("Saving a contact name changes only the selected chat via an atomic, authorized edit",async()=>{
  const h=harness(),path='/api/conversations/whatsapp_contact',sent=[];
  h.c.fetch=async(input,options)=>{
    assert.equal(new URL(input).pathname,'/rest/v1/rpc/bormex_set_contact_name');
    const args=JSON.parse(options.body);
    sent.push(args);
    return Response.json(args.p_previous==='stale'?{conflict:true}:args.p_previous==='missing'?{missing:true}:
      {id:args.p_id,name:args.p_name,customName:args.p_name,customNameUpdatedAt:'2026-12-18T18:00:00Z'});
  };
  const body={customName:'  Tienda  ',previousName:'',unread:0,id:'other'};
  assert.equal((await h.request(path,'POST',body,false)).status,401);
  for(const customName of [' ', 'a'.repeat(121), 'a\nb', 1])
    assert.equal((await h.request(path,'POST',{...body,customName})).status,400);
  const result=await h.request(path,'POST',body);
  assert.equal((await result.json()).conversations[0].customName,'Tienda');
  assert.deepEqual(sent,[{p_id:'whatsapp_contact',p_name:'Tienda',p_previous:''}]);
  assert.equal((await h.request(path,'POST',{...body,previousName:'stale'})).status,409);
  assert.equal((await h.request(path,'POST',{...body,previousName:'missing'})).status,404);
});

await test("El pie sigue en el chat y queda fuera de la ruta y el nombre de la foto",()=>{
  const app=fs.readFileSync(new URL("../app.js",import.meta.url),"utf8");
  const names=["renderMessageBody","getAttachmentLabel","getAttachmentType","mediaUrlFilename","mediaTicketQuery","authenticatedMediaUrl","renderMessageAttachments"];
  const browser=vm.createContext({API_BASE:"",renderMessageText:t=>t,escapeHtml:String});
  vm.runInContext(names.map(name=>fn(app,name)).join("\n"),browser);
  const caption="Muestra “río” 🌴 con texto, área #1";
  const file={id:"123",type:"image",mimeType:"image/jpeg",caption};
  const msg={channel:"whatsapp",direction:"inbound",text:"[image]",attachments:[file]};
  const html=browser.renderMessageAttachments(msg.attachments,msg);
  assert.equal(browser.renderMessageBody(msg),"<p>"+caption+"</p>");
  assert(!html.includes(caption));
  assert(html.includes('data-media-label="Foto"'));
  assert.equal(browser.authenticatedMediaUrl("123",browser.getAttachmentLabel(file),"image"),"/api/media/whatsapp/123/Foto.jpg");
  for(const name of ["Modelo Ñ 🌴.jpg","x".repeat(119)+"🌴.jpg","a\ud800b.jpg"]){
    const label=browser.getAttachmentLabel({...file,filename:name});
    assert.equal(label,name);
    const url=browser.authenticatedMediaUrl("123",label,"image");
    assert(decodeURIComponent(url).endsWith(".jpg"));
  }
});

await test("Las rutas anteriores con comillas, acentos y emoji funcionan con Meta, Range y la copia privada",async()=>{
  const h=harness({WHATSAPP_SEND_APP_SECRET:"active"});
  const bytes=Uint8Array.of(255,216,255,0,255,217);
  const normal=h.c.fetch;
  h.c.fetch=async(input,options)=>{
    if(new URL(input).hostname==="storage.test")return normal(input,options);
    if(new URL(input).hostname==="graph.facebook.com")return Response.json({url:"https://lookaside.fbsbx.com/file",mime_type:"image/jpeg"});
    const partial=options.headers.has("range");
    return new Response(partial?bytes.slice(0,2):bytes,{status:partial?206:200,headers:{"content-type":"image/jpeg"}});
  };
  const ticket=await h.c.mediaTicket(JSON.stringify(["whatsapp","123"]));
  const name="Café “muestra” 🌴 O'Connor (1)*.jpg";
  const url="/api/media/whatsapp/123/"+encodeURIComponent(name)+"?photo=1&ticket="+ticket;
  const verify=async(partial,privatePhoto)=>{
    const r=await h.request(url,"GET",null,false,partial?{range:"bytes=0-1"}:{});
    assert.equal(r.status,partial?206:200);
    assert.equal(r.headers.get("x-crm-photo"),privatePhoto?"private":null);
    const d=r.headers.get("content-disposition");
    assert.match(d,/^inline; filename="[a-zA-Z0-9._ -]+\.jpg"; filename\*=UTF-8''[a-zA-Z0-9._%-]+$/);
    assert.equal(decodeURIComponent(d.split("UTF-8''")[1]),name);
    assert.deepEqual(new Uint8Array(await r.arrayBuffer()),partial?bytes.slice(0,2):bytes);
  };
  await verify(true,false);
  assert.equal(h.storedObjects.size,0);
  await verify(false,false);
  h.c.fetch=normal;
  await verify(false,true);
  assert.equal(h.storedObjects.size,1);
  assert.equal(h.c.mediaDisposition("Foto.jpg","image/jpeg"),'inline; filename="Foto.jpg"');
  for(const path of ["x".repeat(119)+"🌴.jpg",'a"\r\nb\u0000.jpg',"c\ud800d.jpg"]){
    assert.match(h.c.mediaDisposition(path,"image/jpeg"),/^[\x20-\x7e]+$/);
  }
  const alt=harness({WHATSAPP_SEND_TRANSPORT:"dualhook",DUALHOOK_RUNTIME_API_KEY:"dh_live_runtime_test_123456789"});
  const video=await alt.c.downloadWhatsAppMedia("123456789",new Request("https://crm.test/file",{headers:{range:"bytes=0-3"}}),"Video “río” 🌴.mp4");
  assert.equal(video.status,206);
  assert.match(video.headers.get("content-disposition"),/filename\*=UTF-8''/);
  assert.equal(video.headers.get("content-range"),"bytes 0-3/8");
});

await test("Only signed incoming images for this business queue a private copy, with integrity and duplicate checks",async()=>{
  const h=harness({WHATSAPP_BUSINESS_ACCOUNT_ID:'business',WHATSAPP_SEND_APP_SECRET:'active'});
  const bytes=Uint8Array.of(255,216,255,0,255,217);
  const sha256=Buffer.from(await webcrypto.subtle.digest('SHA-256',bytes)).toString('base64');
  const image={id:'123',mime_type:'image/jpeg',sha256};
  const message={type:'image',id:'wamid.img',from:'521234567890',timestamp:'1797600000',image};
  const event=(id='business',phone='wa123',field='messages')=>({object:'whatsapp_business_account',entry:[{id,
    changes:[{field,value:{metadata:{phone_number_id:phone},messages:[message,message]}}]}]});
  for(const [e,signed] of [[event(),false],[event('other'),true],[event('business','other'),true],
      [event('business','wa123','smb_message_echoes'),true]])
    assert(!h.c.extractWhatsAppEvents(e,signed).incomingPhotos.length);
  const photos=h.c.extractWhatsAppEvents(event(),true).incomingPhotos;
  assert.equal(photos[0].sha256,sha256);
  const normal=h.c.fetch;
  let meta=0;
  h.c.fetch=async(input,options)=>{
    if(new URL(input).hostname==='storage.test')return normal(input,options);
    meta++;
    if(new URL(input).hostname==='graph.facebook.com')return Response.json({url:'https://lookaside.fbsbx.com/file',mime_type:'image/jpeg'});
    return new Response(bytes,{headers:{'content-type':'image/jpeg'}});
  };
  await h.c.archiveIncomingPhotos(photos);
  assert.equal(meta,2);
  assert.equal(h.storedObjects.size,1);
  assert.match([...h.storedObjects.keys()][0],/^bormex-crm-media\/received\/v1\/[a-f0-9]{64}$/);
  const url='/api/media/whatsapp/123/foto.jpg?photo=1';
  assert.equal((await h.request(url,'GET',null,false)).status,401);
  const ticket=await h.c.mediaTicket(JSON.stringify(['whatsapp','123']));
  assert.equal((await h.request(url.replace('123','124')+'&ticket='+ticket,'GET',null,false)).status,401);
  const read=await h.request(url+'&ticket='+ticket,'GET',null,false);
  assert.equal(read.headers.get('x-crm-photo'),'private');assert.equal(read.headers.get('content-type'),'image/jpeg');
  assert.deepEqual(new Uint8Array(await read.arrayBuffer()),bytes);assert.equal(meta,2);
  await h.c.archiveIncomingPhotos([{id:'124',sha256:'bad-checksum'}]);
  assert.equal(h.storedObjects.size,1);
  for(const body of [bytes.slice(0,4),new Uint8Array(5*1024*1024+1)]) {
    await h.c.saveReceivedPhoto('invalid',new Response(body,{headers:{'content-type':'image/jpeg'}}));
  }
  assert.equal(h.storedObjects.size,1);
  assert.deepEqual(h.errorLogs,[['whatsapp_inbound_photo_unavailable']]);
});

await test("An older available WhatsApp photo survives expiry, partial media never become originals",async()=>{
  const h=harness({WHATSAPP_SEND_APP_SECRET:'active'});
  const normal=h.c.fetch, bytes=Uint8Array.of(255,216,255,0,255,217);
  h.c.fetch=async(input,options)=>{
    if(new URL(input).hostname==='storage.test')return normal(input,options);
    if(new URL(input).hostname==='graph.facebook.com')return Response.json({url:'https://lookaside.fbsbx.com/file',mime_type:'image/jpeg'});
    const range=options.headers.get('range');
    return new Response(range?bytes.slice(0,2):bytes,{status:range?206:200,headers:{'content-type':'image/jpeg'}});
  };
  const url='/api/media/whatsapp/234/image.jpg?photo=1';
  assert.equal((await h.request(url,'GET',null,true,{range:'bytes=0-1'})).status,206);
  assert.equal(h.storedObjects.size,0);
  assert.equal((await h.request(url)).status,200);
  assert.equal(h.storedObjects.size,1);
  h.c.fetch=normal;
  const archive=await h.request(url);
  assert.equal(archive.status,200);assert.equal(archive.headers.get('x-crm-photo'),'private');
  assert.deepEqual(new Uint8Array(await archive.arrayBuffer()),bytes);
});
await test("Confirmaciones reads only attachment rows, preserving album indices and timestamp ties without minting media tickets",async()=>{
  const h=harness(), normal=h.c.fetch;
  const chat="whatsapp_contact", at="2026-12-18T10:00:00.000Z";
  const path="/api/conversations/"+chat+"/messages?limit=1&attachmentsOnly=1";
  const photos=["b","a"].map(id=>({data:{conversationId:chat,id,at,direction:"inbound",channel:"whatsapp",
    attachments:[{type:"document",id:"123"},{type:"image",id:"124"}]}}));
  let pages=0;
  h.c.fetch=async(input,opt)=>{
    const url=new URL(input),p=url.searchParams;
    if (!url.pathname.endsWith("/bormex_messages")) return normal(input,opt);
    assert.equal(p.get("data->>conversationId"),"eq."+chat);
    assert.equal(p.get("data->attachments->0"),"not.is.null");
    assert.equal(p.get("limit"),"2");
    assert.equal(p.get("order"),"data->>at.desc,id.desc");
    if (pages++) assert.match(p.get("or"),/id\.lt\."b"/);
    return Response.json(photos.slice(pages-1));
  };
  const response=await h.request(path);
  assert.equal(response.status,200);
  assert.match(response.headers.get("cache-control"),/no-store/);
  const first=await response.json();
  assert.equal(first.nextBeforeId,"b");
  assert.deepEqual(first.messages[0].attachments,photos[0].data.attachments);
  const second=await (await h.request(path+"&before="+encodeURIComponent(at)+"&beforeId=b")).json();
  assert.equal(second.hasMore,false);
  assert.equal(second.messages[0].id,"a");
  assert.equal(pages,2);
  assert.equal(h.tables.bormex_conversations.get(chat).unread,3);
});

await test("A burst of photos in the same second stays complete when history spans pages",async()=>{
  const h=harness(),normal=h.c.fetch;
  const at="2026-10-25T17:10:16.000Z",path="/api/conversations/whatsapp_contact/messages?limit=2";
  let rows=['e','d','c','b','a'].map(id=>({data:{id,at,conversationId:'whatsapp_contact'}}));
  h.c.fetch=async(input,opt)=>{
    const url=new URL(input),p=url.searchParams;
    if(!url.pathname.endsWith('/bormex_messages'))return normal(input,opt);
    assert.equal(p.get('data->>conversationId'),'eq.whatsapp_contact');
    assert.equal(p.get('order'),'data->>at.desc,id.desc');
    let page=rows;
    if(p.has('or')){
      const id=rows.length===5? 'd':'b';
      assert.equal(p.get('or'),'(data->>at.lt."'+at+'",and(data->>at.eq."'+at+'",id.lt."'+id+'"))');
      rows=rows.filter(x=>x.data.id<id);
      page=rows;
    }
    return Response.json(page.slice(0,Number(p.get('limit'))));
  };
  const ids=[];
  let url=path;
  for(let i=0;i<3;i++){
    const res=await h.request(url);
    assert.equal(res.status,200);
    const page=await res.json();
    ids.unshift(...page.messages.map(x=>x.id));
    assert.equal(page.hasMore,i!==2);
    url=path+'&before='+encodeURIComponent(page.nextBefore)+'&beforeId='+encodeURIComponent(page.nextBeforeId);
  }
  assert.deepEqual(ids,['a','b','c','d','e']);
  assert.equal((await h.request(path+'&beforeId=missing-time')).status,400);
});

function teamFixture() {
  const h = harness({SALES_PANEL_PASSWORD:'test-sales'});
  const rpc = [];
  const baseFetch = h.c.fetch;
  const itemId = webcrypto.randomUUID(), storageId = webcrypto.randomUUID();
  const detail = {item:{id:itemId},entries:[],conversation:null};
  const mock = {list:{items:[],hasMore:false,counts:{preview:0,purchase:0},cleanup:false},detail,write:detail,cleanup:[]};
  h.c.fetch = async (input, options) => {
    const path = new URL(input).pathname;
    if (path === '/storage/v1/bucket/bormex-crm-media') return Response.json({public:false});
    if (!path.startsWith('/rest/v1/rpc/bormex_team_')) return baseFetch(input,options);
    const action = path.split('_').at(-1);
    const params = JSON.parse(options.body);
    rpc.push({action,params});
    if (action === 'write' && params.p_input.file && !params.p_upload) return Response.json({upload:storageId});
    return Response.json(mock[action]);
  };
  function form(fields){
    const f = new FormData();
    for (const [k,v] of Object.entries({author:'Diseño',requestId:webcrypto.randomUUID(),...fields})) f.set(k,v);
    return f;
  }
  return {...h,mock,rpc,itemId,storageId,form};
}

await test('Team threads need explicit panel access and reject public links and media credentials',async()=>{
  const h=teamFixture();
  const url='/api/team?kind=purchase&closed=1&limit=10&offset=30';
  assert.equal((await h.request(url,'GET',null,false)).status,401);
  assert.equal((await h.request('/api/team/files/'+h.itemId+'?media_token='+btoa('panel:test-password'),'GET',null,false)).status,401);
  assert.equal((await h.request('/api/team','DELETE')).status,403);
  assert.equal((await h.request('/api/team?limit=110')).status,400);
  assert.equal((await h.request('/api/team?kind=other')).status,400);
  assert.equal(h.rpc.length,0);
  const sales={authorization:'Basic '+btoa('panel:test-sales')};
  const page=await h.request(url,'GET',null,false,sales);
  assert.equal(page.status,200);
  assert.match(page.headers.get('cache-control'),/no-store/);
  assert.deepEqual(h.rpc[0],{action:'list',params:{p_kind:'purchase',p_closed:true,p_limit:10,p_offset:30}});
  const config=await (await h.request('/api/config')).json();
  assert.equal(config.teamEnabled,true);
  assert.equal(config.teamRequiresKey,false);
  h.env.SALES_PANEL_PASSWORD='';
  assert.equal((await h.request(url,'GET',null,false,sales)).status,401);
  h.env.PANEL_PASSWORD='';
  assert.equal((await h.request(url)).status,401);
});

await test('Team requests link the selected contact without writing to the inbox, sending messages or processing payments',async()=>{
  const h=teamFixture();
  const create={action:'create',kind:'preview',title:'Diseño',conversationId:'whatsapp_contact',body:' Boceto '};
  const f=h.form(create);
  assert.equal((await h.request('/api/team','POST',f)).status,200);
  assert.deepEqual(h.rpc[0].params,{p_input:{...create,body:'Boceto',author:'Diseño'},p_request:f.get('requestId'),p_upload:null});
  assert.equal((await h.request('/api/team','POST',h.form({...create,stageId:'client'}))).status,400);
  assert.equal((await h.request('/api/team','POST',h.form({action:'comment',itemId:h.itemId,body:' '}))).status,400);
  h.mock.write={conflict:true};
  const paid=h.form({action:'status',itemId:h.itemId,status:'paid',previousStatus:'working'});
  assert.equal((await h.request('/api/team','POST',paid)).status,409);
  assert.equal(h.rpc.length,2);
  assert.equal(h.rpc[1].params.p_input.status,'paid');
  assert.equal((await h.request('/api/team/'+h.itemId)).status,200);
  h.mock.detail=null;
  assert.equal((await h.request('/api/team/'+h.itemId)).status,404);
  assert.equal(h.calls.length,0);
});

await test('Team receipts use private objects, validate bytes and size, never return a storage path',async()=>{
  const h=teamFixture();
  const post=(data,type='application/pdf')=>h.request('/api/team','POST',h.form({action:'comment',itemId:h.itemId,file:new File([data],'nota.pdf',{type})}));
  assert.equal((await post('<html>')).status,415);
  assert.equal((await post(new Uint8Array(8*1024*1024+1))).status,413);
  const bytes='%PDF-1.4\n%%EOF';
  assert.equal((await post(bytes,'image/png')).status,415);
  assert.equal(h.rpc.length,0);
  const saved=await post(bytes);
  assert.equal(saved.status,200);
  assert(!(await saved.text()).includes(h.storageId));
  assert.equal(h.rpc[1].params.p_upload,h.storageId);
  assert.equal(h.rpc[0].params.p_request,h.rpc[1].params.p_request);
  assert.equal(h.rpc[0].params.p_input.file.digest.length,64);
  h.mock.file={name:'nota.pdf',size:bytes.length,type:'application/pdf',id:h.storageId};
  const file=await h.request('/api/team/files/'+h.itemId);
  assert.equal(await file.text(),bytes);
  assert.match(file.headers.get('content-disposition'),/^attachment/);
  assert.match(file.headers.get('cache-control'),/no-store/);
  assert(h.calls.every(x=>new URL(x.url).pathname.startsWith('/storage/v1/')));
});

await test('Staff can sign requests with only a name after CRM login. No extra key can be issued or used for login',async()=>{
  const h=teamFixture();
  for (const path of ['/api/team/access','/api/team/members']){
    assert.equal((await h.request(path)).status,404);
    assert.equal((await h.request(path,'POST',{action:'create',name:'Firma'})).status,403);
  }
  const headers={'x-team-key':'x'.repeat(32)};
  assert.equal((await h.request('/api/team','GET',null,false,headers)).status,401);
  assert.equal(h.rpc.length,0);
  const signed={authorization:'Basic '+btoa('panel:test-sales')};
  for(const auth of [signed,{}]){
    for (const kind of ['preview','purchase']){
      const body=h.form({action:'create',kind,author:'  José Pérez  ',title:'Nueva solicitud',body:'Solo interno'});
      assert.equal((await h.request('/api/team','POST',body,true,auth)).status,200);
      assert.equal(h.rpc.at(-1).params.p_input.author,'José Pérez');
      assert.equal(h.rpc.at(-1).params.p_input.kind,kind);
    }
  }
  assert(h.rpc.every(r=>r.action==='write'));
  assert.equal(h.calls.length,0);
});

await test('Sales using the existing general login can read both queues and sign actions. Reject missing or malformed names',async()=>{
  const h=teamFixture();
  h.env.SALES_PANEL_PASSWORD='';
  assert.equal(h.c.configPayload('sales').teamEnabled,true);
  assert.equal(h.c.configPayload('sales').teamRequiresKey,false);
  assert.equal(h.c.configPayload('guest').teamEnabled,false);
  const call=(path,body)=>h.c.teamRoute(new Request('https://crm.test'+path,{
    method:body?'POST':'GET',body}),new URL('https://crm.test'+path),path.split('?')[0]);
  for (const kind of ['preview','purchase']){
    assert.equal((await call('/api/team?kind='+kind)).status,200);
    assert.equal(h.rpc.at(-1).params.p_kind,kind);
  }
  const comment=author=>h.form({action:'comment',author,itemId:h.itemId,body:'Lista'});
  for(const name of ['   ','a'.repeat(61),'A\x00B']){
    assert.equal((await call('/api/team',comment(name))).status,400);
  }
  for (const name of ['Ana','Daniel']){
    assert.equal((await call('/api/team',comment(name))).status,200);
    assert.equal(h.rpc.at(-1).params.p_input.author,name);
  }
  const paid=h.form({action:'status',author:'Erika',itemId:h.itemId,status:'paid',previousStatus:'working'});
  assert.equal((await call('/api/team',paid)).status,200);
  assert.equal(h.rpc.at(-1).params.p_input.author,'Erika');
  assert(h.rpc.every(r=>['list','write'].includes(r.action)));
  assert.equal(h.calls.length,0);
});

for(const check of checks)console.log(check.pass?'PASS':'FAIL',check.name,check.error||'');
if(checks.some(c=>!c.pass))process.exitCode=1;

export { faqHarness };
