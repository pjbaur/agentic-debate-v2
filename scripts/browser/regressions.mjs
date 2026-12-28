const U=process.env.APP_URL+'?speed=20', K='last-word.v2';
const ok=(n,c,x='')=>{console.log(c?'PASS':'FAIL',n,c?'':x); if(!c) process.exitCode=1;};
const stub=over=>`(()=>{const real=window.fetch; window.posts=[]; const over=${over}; window.fetch=async(u,o={})=>{ if(o.method==='POST') window.posts.push([u,JSON.parse(o.body)]); const x=await over(String(u),o,real); if(x===undefined) return real(u,o); if(x==='abort') throw new TypeError('network'); return new Response(JSON.stringify(x),{status:200,headers:{'Content-Type':'application/json'}}); };})()`;
const text=p=>p.eval('document.getElementById("app").innerText');
// Things that once went wrong: broken storage, a reload that spent money, a debate created twice.
export const regressions = [
 async({page,sleep})=>{ await page.view('desktop'); await page.goto(U,600);
  for(const bad of ['{"log":null}','{"log":{"x":null},"at":{"base":3}}','[]','null','{"at":"x","log":[]}','{"log":{"x":{"marks":{},"heard":null}}}','nonsense']){ await page.eval(`localStorage.setItem('${K}',${JSON.stringify(bad)})`); await page.goto(U,500); ok('opens with '+bad,/I.m with/.test(await text(page)),(await text(page)).slice(0,30)); }
  // same words, two speakers
  const r=await page.eval(`(async()=>{const lib=(await (await fetch('/api/library')).json()).items; for(const i of lib) for(const t of i.timelines){const d=await (await fetch('/api/debates/'+t.id)).json(); const s=w=>new Set(d.turns.filter(x=>x.who===w).flatMap(x=>x.text.split(/(?<=[.!?]) /))); const b=s('b'); const both=[...s('a')].find(x=>b.has(x)); if(both) return {base:i.id,id:t.id,text:both};} return null})()`);
  if(r){ await page.eval(`localStorage.setItem('${K}',${JSON.stringify(JSON.stringify({at:{base:r.base,id:r.id,step:'ballot',pos:0},log:{[r.base]:{side:'a',marks:[{who:'a',text:r.text}]}},whole:false}))})`); await page.goto(U,700); const c=(await text(page)).split(r.text).length-1; ok('a line belongs to one speaker',c===1,c); }
  ok('no page errors',!page.logs.length,page.logs.join('|')); },
 async({page,sleep})=>{ await page.view('desktop'); await page.goto(U,600);
  const base=await page.eval(`fetch('/api/library').then(r=>r.json()).then(r=>r.items[0].id)`);
  const {identifier}=await (async()=>{ const src=stub(`async(u,o,real)=>{ if(u.endsWith('/api/library')){const j=await (await real(u)).json(); j.live=true; j.items[0].status='awaiting_move'; j.items[0].timelines=[]; return j;} if(u.includes('/api/debates/${base}')&&o.method!=='POST'){const d=await (await real(u)).json(); return {...d,status:'awaiting_move',floor:[],turns:d.turns.slice(0,2),finals:null,verdict:null};} if(o.method==='POST') return {id:'${base}'}; }`); return {identifier:src}; })();
  await page.send('Page.addScriptToEvaluateOnNewDocument',{source:identifier});
  await page.eval(`localStorage.setItem('${K}',${JSON.stringify(JSON.stringify({at:{base,id:base,step:'floor',pos:0},log:{[base]:{side:'a'}},whole:false}))})`);
  await page.goto(U,900); await page.goto(U,900); ok('empty floor waits for a button',(await page.eval('posts.length'))===0&&/slipped the hook/.test(await text(page)),(await text(page)).slice(0,60));
  await page.click('.btn'); await sleep(400); ok('the button goes on, once',(await page.eval('posts.length'))===1); },
 async({page,sleep})=>{ await page.view('desktop'); await page.goto(U,600);
  await page.send('Page.addScriptToEvaluateOnNewDocument',{source:stub(`async(u,o,real)=>{ window.n??=0; window.created??=false; if(o.method==='POST'){ if(!window.failed){window.failed=true; return 'abort';} window.created=true; return {id:'new-debate-1'}; } if(u.endsWith('/api/library')){ if(window.created&&window.n++<1) return 'abort'; const j=await (await real(u)).json(); j.live=true; return j; } }`)});
  await page.eval(`localStorage.clear()`); await page.goto(U,900);
  await page.eval(`(()=>{const m=document.getElementById('motion'); m.value='Pineapple belongs on pizza'; const l=document.querySelectorAll('.make .half input'); l[0].value='It does.'; l[1].value='It does not.';})()`);
  await page.click('.make .half.a .btn'); await sleep(500); ok('a lost reply keeps the form',/still here/.test(await text(page)));
  await page.click('.make .half.a .btn'); await sleep(900); const p=await page.eval('posts'); ok('the retry carries the same request id',p.length===2&&p[0][1].requestId&&p[0][1].requestId===p[1][1].requestId,JSON.stringify(p.map(x=>x[1].requestId)));
  ok('a failed refresh does not offer to create again',!/couldn.t be started/.test(await text(page)),(await text(page)).slice(0,60)); },
];
