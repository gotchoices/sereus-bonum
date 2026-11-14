// p2p smoke: boot the quereus-p2p backend in a real browser, found new books on it (Settings → Sereus), import books-100,
// check ledger == raw SUM and the strand's index count, reload, and check the data persisted.
// Usage (from apps/web): node scripts/p2p-smoke.mjs   — prints a staged log; FAILED/TIMEOUT lines mean trouble.
// Every stage has a timeout, so a hang shows where it hung instead of stalling the run.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
const PORT=5170, root=process.cwd(), T0=Date.now();
const say=(...a)=>console.log(`[+${((Date.now()-T0)/1000).toFixed(1)}s]`,...a);
const withT=(p,ms,w)=>Promise.race([p,new Promise((_,r)=>setTimeout(()=>r(new Error(`TIMEOUT ${w} after ${ms}ms`)),ms))]);
const srv=spawn(`${root}/node_modules/.bin/vite`,['dev','--port',String(PORT),'--strictPort'],{env:{...process.env,VITE_BACKEND:'quereus-p2p'},detached:true,stdio:['ignore','pipe','pipe']});
await new Promise((res,rej)=>{let b='';const on=d=>{b+=d;if(/Local:\s+http/.test(b))res();};srv.stdout.on('data',on);srv.stderr.on('data',on);setTimeout(()=>rej(new Error('vite t/o')),90000);});
const b=await chromium.launch(); const p=await (await b.newContext()).newPage();
let seen=new Map(); p.on('console',m=>{const t=m.text(); if(!/Cadre|strand|unref|rror/i.test(t)) return; const k=t.replace(/\[\d\d:[\d:.]+\]/,'').slice(0,140); const n=(seen.get(k)||0)+1; seen.set(k,n); if(n<=2) say('  console', m.type(), t.slice(0,220));});
p.on('pageerror',e=>say('  PAGEERROR', String(e).slice(0,300)));
const waitReady=()=>withT(p.evaluate(async()=>{let last;for(let i=0;i<180;i++){try{const d=await window.__bonum.getDataService();await d.getUnits();return true;}catch(e){last=String(e);await new Promise(r=>setTimeout(r,500));}}return 'NOT READY: '+last;}),120000,'ready');
try{
  await p.goto(`http://localhost:${PORT}/`,{waitUntil:'networkidle',timeout:60000}); await p.waitForFunction(()=>!!window.__bonum,{timeout:30000});
  // Sereus mode starts not set up (design/specs/web/screens/sereus.md): found new books here, explicitly.
  await withT(p.waitForURL('**/sereus', { timeout: 60000 }), 65000, 'redirect to /sereus');
  await p.click('button:has-text("Start new books")');
  await withT(p.waitForURL((u) => u.pathname === '/', { timeout: 120000 }), 125000, 'found books');
  say('founded new books on this browser');
  say('ready:', await waitReady());
  const fx=JSON.parse(readFileSync(new URL('../../../tmp/books-100.json', import.meta.url),'utf8'));
  say('import start (books-100)');
  const r=await withT(p.evaluate(async(fx)=>{const t=performance.now(); const eid=await window.__bonum.importNativeBooks(fx); return {eid, ms:Math.round(performance.now()-t)};},fx),420000,'import');
  say('import done', JSON.stringify(r));
  const reads=await withT(p.evaluate(async(eid)=>{const api=window.__bonum, ds=await api.getDataService();
    let t=performance.now(); const bs=await ds.getBalanceSheet(eid); const bsMs=Math.round(performance.now()-t);
    const acct=(await api.rawQuery('select account_id from entry where entity_id=? group by account_id order by count(*) desc',[eid]))[0].account_id;
    t=performance.now(); const led=await ds.getLedgerEntries(acct,{sortOrder:'oldest'}); const ledMs=Math.round(performance.now()-t);
    const sum=Number((await api.rawQuery('select sum(amount) s from entry where account_id=?',[acct]))[0].s);
    const idx=(await api.rawQuery("select name from schema() where type='index'")).length;
    const entries=Number((await api.rawQuery('select count(*) c from entry where entity_id=?',[eid]))[0].c);
    return {entries, bsMs, ledMs, ledgerRows:led.length, ledgerEnd:led.at(-1)?.runningBalance, rawSum:sum, ledgerMatchesSum: led.at(-1)?.runningBalance===sum, indexesInSchema:idx};},r.eid),180000,'reads');
  say('reads', JSON.stringify(reads));
  await p.reload({waitUntil:'networkidle',timeout:60000}); await p.waitForFunction(()=>!!window.__bonum,{timeout:30000});
  say('reload ready:', await waitReady());
  say('persisted', JSON.stringify(await withT(p.evaluate(async(eid)=>({entries:Number((await window.__bonum.rawQuery('select count(*) c from entry where entity_id=?',[eid]))[0].c)}),r.eid),60000,'persist')));
}catch(e){ say('FAILED:', String(e).slice(0,400)); }
finally{ await b.close().catch(()=>{}); try{process.kill(-srv.pid,'SIGTERM');}catch{} process.exit(0); }
