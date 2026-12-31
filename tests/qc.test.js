const test = require('node:test');
const assert = require('node:assert/strict');
const {selectBatches, collectedIds, runRows, runPages, claimQC, waitForUI} = require('../jobs/qc');

test('A stalled helper cannot delay confirmed QC batches or force extra claims',async()=>{
  const calls=[];
  const primary={
    open:async()=>{},
    read:async()=>['1','2','3'].map(key=>({key,task:'12516',action:true})),
    take:async item=>calls.push(item.key)
  };
  const delayed={open:()=>new Promise(()=>{})};
  const failed={open:async()=>{throw Error('unavailable');}};
  const result=await runPages({limit:2,id:'12516',stopped:()=>false,report:()=>{}},[primary,delayed,failed]);
  assert.equal(result,'Đã nhận đủ số lượng');
  assert.deepEqual(calls,['1','2']);
});

test('Three ready QC pages share one simulated response interval',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  const submitted=[], confirmed=[];
  const pages=[0,1,2].map(index=>({
    open:async()=>{},
    read:()=>['101','102','103'].map(key=>({key,task:'12516',action:true})),
    take:item=>new Promise(resolve=>{
      submitted.push([index,item.key]);
      setTimeout(resolve,1800);
    })
  }));
  const run=runPages({limit:3,id:'12516',stopped:()=>false,report:n=>confirmed.push(n)},pages);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(submitted,[[0,'101'],[1,'102'],[2,'103']]);
  assert.deepEqual(confirmed,[]);
  t.mock.timers.tick(1800);
  assert.equal(await run,'Đã nhận đủ số lượng');
  assert.deepEqual(confirmed,[1,2,3]);
  assert.equal(Date.now(),1800);
});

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

test('QC overlaps distinct IDs in separate dialogs, respects limits and waits for partial results',async()=>{
  const ids=['1','1','2','3','4','5','6'];
  for (const fail of [false,true]) {
    const calls=[], reports=[];
    let active=0, peak=0;
    const page=index=>({
      read:async()=>ids.map(key=>({key,task:'12516',action:{index}})),
      take:async item=>{
        assert.equal(item.action.index,index);
        calls.push(item.key);
        peak=Math.max(peak,++active);
        await new Promise(resolve=>setImmediate(resolve));
        active--;
        if (fail && item.key==='2') throw Error('timeout');
      }
    });
    const result=runRows({id:'12516',limit:5,stopped:()=>false,...page(0),
      peers:[page(1),page(2)],report:n=>reports.push(n)});
    if (fail) await assert.rejects(result,/timeout/);
    else assert.equal(await result,'Đã nhận đủ số lượng');
    assert.equal(peak,3);
    assert.equal(active,0);
    assert.deepEqual(calls,fail?['1','2','3']:['1','2','3','4','5']);
    assert.deepEqual(reports,fail?[1,2]:[1,2,3,4,5]);
  }
});

test('QC only uses peer rows matching the main list and stops before the next group',async()=>{
  const row=(key,task='12516')=>({key,task,action:true});
  const calls=[];
  const outcome=await runRows({id:'12516',limit:3,stopped:()=>calls.length>0,
    read:async()=>[row('1'),row('2'),row('3')],take:async item=>calls.push(item.key),
    peers:[{read:async()=>[row('2','9999'),row('4')],take:assert.fail}],
    report:n=>assert.equal(n,1)});
  assert.deepEqual(calls,['1']);
  assert.equal(outcome,'Đã dừng');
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
