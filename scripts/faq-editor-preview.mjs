
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {faqHarness} from '../tests/inbox-media.test.mjs';
const h=faqHarness(),root=path.resolve('docs');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm'};
createServer(async(req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1:8899');
  try{
    if(url.pathname.startsWith('/api/')){
      if(req.method==='POST'&&!url.pathname.startsWith('/api/whatsapp/faq')){res.writeHead(405);res.end();return;}
      const chunks=[];for await(const piece of req)chunks.push(piece);
      const raw=Buffer.concat(chunks),ct=req.headers['content-type']||'';
      const body=!raw.length?undefined:ct.startsWith('multipart/')?await new Request('http://local',{method:'POST',headers:{'content-type':ct},body:raw}).formData():JSON.parse(raw.toString());
      const result=await h.request(url.pathname+url.search,req.method,body);
      res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));return;
    }
    const name=url.pathname==='/'?'index.html':url.pathname.slice(1);
    const file=path.resolve(root,name);if(!file.startsWith(root+path.sep)){res.writeHead(404);res.end();return;}
    let data=await readFile(file);
    if(name==='index.html')data=Buffer.from(data.toString().replaceAll('https://tnajelbyzkrifukfgnxv.functions.supabase.co/bormex-crm','http://127.0.0.1:8899'));
    res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream'});res.end(data);
  }catch(e){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:e.message}));}
}).listen(8899,'127.0.0.1',()=>console.log('FAQ_EDITOR_PREVIEW http://127.0.0.1:8899'));

