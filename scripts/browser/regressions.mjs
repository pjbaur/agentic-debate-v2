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
 // a vote gave the last speeches away; the poster and the verdict told two stories; Space undid a mark; a 320 px phone cut the controls off
 async({page,sleep})=>{ await page.view('desktop'); await page.goto(U,600);
  const it=await page.eval(`(async()=>{const i=(await (await fetch('/api/library')).json()).items[0], t=i.timelines.find(x=>x.challenge&&x.challenge.who==='b'), d=await (await fetch('/api/debates/'+t.id)).json(); return {base:i.id,id:t.id,last:d.turns.filter(x=>x.beat==='last_word').map(x=>x.text)}})()`);
  const at=async(step,log={},more={})=>{ await page.eval(`localStorage.setItem('${K}',${JSON.stringify(JSON.stringify({at:{base:it.base,id:it.id,step,pos:0},log:{[it.base]:{side:'a',...log}},whole:false,...more}))})`); await page.goto(U,900); };
  await at('sway'); ok('a place saved at the old halfway vote still opens',await page.eval(`!!document.getElementById('mine')`));
  await at('five'); const five=(await text(page)).replace(/[‘’]/g,"'"); ok('nothing is said before it is given',!it.last.some(l=>l.split(/(?<=[.!?]) /).some(x=>five.includes(x.replace(/[‘’]/g,"'")))),five);
  await at('verdict',{vote:{[it.id]:'b'},ended:{[it.id]:1}}); ok('the poster and the verdict tell one story',/You are leaving with/.test(await text(page))&&/I left with/.test(await page.eval(`document.querySelector('canvas').getAttribute('aria-label')`)));
  await at('rest'); await page.click('.foot .mark .btn'); await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{key:' ',bubbles:true}))`); await sleep(100);
  ok('space leaves a mark alone',(await page.eval(`JSON.parse(localStorage.getItem('${K}')).log['${it.base}'].marks.length`))===1&&!(await page.eval(`!!document.activeElement.closest('.foot')`)));
  await page.send('Emulation.setDeviceMetricsOverride',{width:320,height:700,deviceScaleFactor:1,mobile:true}); await sleep(200);
  for(const step of ['open','floor','bet','reckon','rest','five','ballot','verdict']){ await at(step,{vote:{[it.id]:'a'},five:{[it.id]:'Read it and say so'}}); const w=await page.eval('document.documentElement.scrollWidth'); ok(`fits 320 px: ${step}`,w<=320,w); }
  await at('open',{},{whole:true}); await page.eval(`document.querySelector('.skip').focus()`); await page.eval(`document.activeElement.click()`); ok('one step past the lines',(await page.eval('document.activeElement.innerText'))==='Next'); },
 // a phone on its side: the line being spoken stays clear of the controls, all the way through
 async({page})=>{ await page.send('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:1,mobile:true}); await page.goto(U,600);
  const it=await page.eval(`fetch('/api/library').then(r=>r.json()).then(j=>({base:j.items[0].id,id:j.items[0].timelines.find(t=>t.challenge).id}))`);
  for(const step of ['open','held','rest']){ await page.eval(`localStorage.setItem('${K}',${JSON.stringify(JSON.stringify({at:{base:it.base,id:it.id,step,pos:0},log:{[it.base]:{side:'a',mid:{[it.id]:'a'}}},whole:false}))})`); await page.goto(U,700);
   const r=await page.eval(`(async()=>{let worst=-999,text='',n=0; for(let i=0;i<90&&document.getElementById('now');i++){const a=document.getElementById('now'),f=document.querySelector('.foot'); if(a.innerText.trim()){n++; const o=Math.round(a.getBoundingClientRect().bottom-f.getBoundingClientRect().top); if(o>worst){worst=o;text=a.innerText;}} [...document.querySelectorAll('.moves button')].find(b=>b.innerText==='Next').click(); await new Promise(r=>setTimeout(r,25));} return {worst,text,n}})()`);
   ok(`sideways, no line is covered: ${step} (${r.n})`,r.n>0&&r.worst<=0,JSON.stringify(r)); } },
 // every answer in the library: the way on is in sight without scrolling, and nothing moves after it has appeared
 ...[[[1440,900],[1280,800]],[[390,844],[390,664]]].map(sizes=>async({page,sleep})=>{ await page.view('desktop'); await page.goto(U,600);
  for(const [w,h] of sizes){ await page.send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:w<700}); await sleep(100);
   const r=await page.eval(`(async()=>{ const wait=f=>new Promise((y,n)=>{const t=Date.now(),k=()=>f()?y():Date.now()-t>5000?n(new Error('no answer screen')):setTimeout(k,5);k();}), bad=[]; let tall=0, seen={};
     const m=()=>{const p=document.querySelector('.pair').getBoundingClientRect(),c=document.querySelector('.claim').getBoundingClientRect();return {page:document.documentElement.scrollHeight,claim:Math.round(c.height),end:Math.round(p.bottom),wide:document.documentElement.scrollWidth}};
     for(const i of lib) for(const t of i.timelines.filter(t=>t.challenge)){ log(i.id).side='a'; log(i.id).bet[t.id]='stand'; document.querySelector('.reckon')?.remove(); S.at={base:i.id,id:t.id,step:'reckon',pos:0}; show(); await wait(()=>document.querySelector('.reckon .pair')); const a=m(); tall=Math.max(tall,a.page);
       if(a.end>innerHeight+1||a.wide>${w}||(${h}>=800&&a.page>${h})) bad.push([t.id.slice(0,8),t.stance,a]); if(!seen[t.stance]){ seen[t.stance]=1; await new Promise(r=>setTimeout(r,1300)); const b=m(); if(b.page!==a.page||b.claim!==a.claim) bad.push(['moved',t.id,a,b]); } }
     return {bad,tall}})()`);
   ok(`every answer fits ${w}x${h} (tallest ${r.tall})`,!r.bad.length,JSON.stringify(r.bad)); } }),
];
