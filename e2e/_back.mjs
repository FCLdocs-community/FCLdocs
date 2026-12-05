import { chromium } from 'playwright-core';
const b=await chromium.connectOverCDP('http://127.0.0.1:9222');
const ctx=await b.newContext({viewport:{width:393,height:851},isMobile:true,hasTouch:true,deviceScaleFactor:2});
const p=await ctx.newPage(); const errs=[]; p.on('pageerror',e=>errs.push(e.message));
await p.goto('http://192.168.3.9:3011/',{waitUntil:'domcontentloaded'});
await p.waitForSelector('[class*="scrollDrivenContainer"] > div',{timeout:15000}); await p.waitForTimeout(500);
const c=await ctx.newCDPSession(p);
await p.evaluate(()=>{const e=document.querySelector('[class*="scrollDrivenContainer"]').firstElementChild;const r=e.getBoundingClientRect();const t=r.top+window.pageYOffset;const d=r.height-window.innerHeight;window.scrollTo(0,t+0.5*d);});
await p.waitForTimeout(300);
const sTop=await p.evaluate(()=>{const e=document.querySelector('[class*="scrollDrivenContainer"]').firstElementChild;return e.getBoundingClientRect().top+window.pageYOffset;});
async function drag(){await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:196,y:300}]});for(let i=1;i<=12;i++){await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:196,y:300+i*35}]});await p.waitForTimeout(30);}await c.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await p.waitForTimeout(320);}
for(let k=0;k<30;k++){await drag();const y=await p.evaluate(()=>window.scrollY);if(y<=1)break;}
const yf=await p.evaluate(()=>window.scrollY);
console.log(`errors=${errs.length} final=${Math.round(yf)} 到达主页=${yf<sTop}`);
await ctx.close(); await b.close();
