const test = require('node:test');
const assert = require('node:assert/strict');
const {selectBatches, collectedIds, runRows, claimQC, waitForUI} = require('../jobs/qc');

test('QC responds to UI changes without timer delays and cleans up on stop or timeout',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  const previous = globalThis.MutationObserver;
  t.after(()=>{if(previous) globalThis.MutationObserver=previous; else delete globalThis.MutationObserver;});
  let update, watching=false, stopped=false;
  globalThis.MutationObserver=class {
    constructor(fn){update=fn;}
    observe(){watching=true;}
    disconnect(){watching=false;}
  };
  const doc={};
  const wait = (read,error) => waitForUI(()=>doc,read,()=>stopped,error,500);
  const rows=Array.from({length:10},(_,i)=>({task:'12516',key:String(i+1),action:true}));
  let confirmed=0;
  await runRows({id:'12516',limit:10,stopped:()=>stopped,read:()=>rows,report:n=>{confirmed=n;},
    take:async item=>{
      assert.equal(Number(item.key),confirmed+1);
      for(const ms of [15,120]) {
        let ready=false;
        const p=wait(()=>ready,'timeout');
        t.mock.timers.tick(ms);
        ready=true;
        update();
        await p;
        assert.equal(watching,false);
      }
    }});
  assert.equal(confirmed,10);
  assert.equal(Date.now(),1350);
  const empty=wait(()=>false,null);
  t.mock.timers.tick(500);
  assert.equal(await empty,null);
  assert.equal(watching,false);
  const pending=wait(()=>false,'timeout');
  stopped=true;
  update();
  await assert.rejects(pending,/Đã dừng/);
  assert.equal(watching,false);
});

test('QC auto-selects a single route and preserves task and quantity', async () => {
  for (const limit of [2, Infinity]) {
    const opts = {id:'12516',limit,stopped:()=>false};
    const batches = ['87524','87526'];
    assert.deepEqual(await claimQC(opts, async o=>{
      assert.equal(o,opts);
      return batches;
    },assert.fail), {batches});
    assert.deepEqual(await claimQC(opts, async()=>null, async o=>{
      assert.equal(o,opts);
      return 'done';
    }), {outcome:'done'});
  }
});
test('QC never starts individual claims after cancellation or an uncertain result', async () => {
  let stop=false;
  const opts={id:'12516',limit:1,stopped:()=>stop};
  await assert.rejects(claimQC(opts, async()=>{throw Error('timeout');},assert.fail),/timeout/);
  assert.deepEqual(await claimQC(opts, async()=>{stop=true;return null;},assert.fail),{outcome:'Đã dừng'});
});

test('QC per-row claims respect task, button, order, page changes and count', async () => {
  const row=(key,task='12516',action=true)=>({key,task,action});
  const pages=[[row('7','12517'),row('8','12516',false),row('9')],[row('9'),row('10'),row('11')]];
  for (const limit of [1,2,Infinity]) {
    let page=0;
    const done=[];
    await runRows({id:'12516',limit,read:async()=>pages[page],next:async()=>++page<pages.length,
      stopped:()=>false,take:async r=>done.push(r.key),report:n=>assert.equal(n,done.length)});
    assert.deepEqual(done,['9','10','11'].slice(0,limit));
  }
});
test('QC stops on cancellation or uncertain submission without retry',async()=>{
  let calls=0;
  const opts={id:'12516',limit:Infinity,read:async()=>[{key:'87577',task:'12516',action:true}],
    take:async()=>{calls++;throw Error('timeout');},report:()=>assert.fail()};
  await runRows({...opts,stopped:()=>true});
  await assert.rejects(runRows({...opts,stopped:()=>false}),/timeout/);
  assert.equal(calls,1);
});

test('QC keeps display order across categories, skips disabled rows and respects quantity', () => {
  const items = Array.from({length:44},(_,i)=>({key:String(87524+i), enabled:i!==2}));
  assert.deepEqual(selectBatches(items,1),[items[0]]);
  assert.deepEqual(selectBatches(items,10),items.filter(x=>x.enabled).slice(0,10));
  assert.equal(selectBatches(items,Infinity).length,43);
  assert.equal(selectBatches(items,50).length,43);
  assert.throws(()=>selectBatches(items,0));
  items[5].checked=true;
  assert.throws(()=>selectBatches(items,1));
});

test('QC counts only batch IDs in a matching success notification', () => {
  const success='Thu thập lấy mẫu lô thành công LôID: 87524';
  const chosen=['87524','87526'];
  assert.deepEqual(collectedIds(success,chosen),['87524']);
  assert.deepEqual(collectedIds(success+', 87526',chosen),chosen);
  assert.equal(collectedIds(success,['87526']),null);
  assert.equal(collectedIds('Xác nhận và thu thập',chosen),null);
});
