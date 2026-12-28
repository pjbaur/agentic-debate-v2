// The whole evening by keyboard or mouse, in the real page, twice: a first visit and a return.
const U=(process.env.APP_URL)+'?speed=30';
const T=p=>p.eval('document.getElementById("app").innerText'); let bad=0; const ok=(n,c,x='')=>{ if(!c){bad++;process.exitCode=1;} console.log(c?'PASS':'FAIL',n,c?'':x); };
const run=(v,kb)=>async({page,shot,sleep})=>{ await page.view(v); await page.goto(U,900); await page.eval('localStorage.clear()'); await page.goto(U,900);
 const press=async sel=>{ await page.until(`!!document.querySelector(${JSON.stringify(sel)})`,20000); if(kb){ await page.eval(`document.querySelector(${JSON.stringify(sel)}).focus()`); await page.key('Enter','Enter',13); } else await page.click(sel); };
 const t0=Date.now(); await press('.half.a'); await page.until(`/Your move/.test(document.getElementById('app').innerText)`,40000); ok(v+' floor',true);
 await press('.opt.shown .card, .opt .card'); await page.until(`/Your bet/.test(document.getElementById('app').innerText)`); ok(v+' form shown',/Form/.test(await T(page)));
 await press('.card.bet'); await page.until(`!!document.querySelector('.reckon')`,30000); ok(v+' reckoning',/called it|lost the bet/.test(await T(page)));
 await press('.reckon .full.ink'); const shapes=new Set(); const t1=Date.now(); while(Date.now()-t1<40000){ const c=await page.eval(`document.getElementById('room')?.className||(/Who has you now/.test(document.getElementById('app').innerText)?'SWAY':'')`); shapes.add(c.replace(/^[ab] /,'')); if(c==='SWAY') break; await sleep(40); }
 ok(v+' halfway check',shapes.has('SWAY')&&shapes.has('rally'),[...shapes].join(',')); await press('.half.b.sway');
 await page.until(`!!document.querySelector('#room.close')`,20000); ok(v+' last words alone',true); await page.until(`!!document.getElementById('mine')`,40000);
 await page.eval(`document.getElementById('mine').focus()`); await page.type('Tell me the truth please'); await press('.five .btn'); await page.until(`/So who won/.test(document.getElementById('app').innerText)`,20000); await press('.reveal .full.ink');
 await page.until(`!!document.querySelector('.door .half .kept')`); await press('.half.a'); await page.until(`!!document.querySelector('.verdict canvas')`); const t=await T(page);
 ok(v+' journey told',/went over to .* halfway, and came back/.test(t)); ok(v+' poster',(await page.eval(`document.querySelector('canvas').getAttribute('aria-label')`)).includes('Tell me the truth please')); ok(v+' three more',(await page.eval(`document.querySelectorAll('.trio .dil').length`))===3); ok(v+' no record after one',!/You, so far/.test(t));
 await press('.unheard button, .way.open'); await page.until(`/Your bet|Turn/.test(document.getElementById('app').innerText)`); ok(v+' try another way',true);
 ok(v+' no page errors',!page.logs.length,page.logs.join('|')); ok(v+' no overflow',(await page.eval('document.documentElement.scrollWidth-innerWidth'))<=0); };
export const journeys = [run('desktop',false),run('mobile',true)];
