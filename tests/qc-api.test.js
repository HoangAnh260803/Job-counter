const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(require.resolve('../core/interceptor'),'utf8');
const row = (id,fields={})=>({id,taskId:17912,status:-3,supplierPlatformId:0,claimLock:0,
  filterStatus:0,checkUserId:null,subtask:null,...fields});

async function run({pages,count='1',take=()=>({code:1,data:true}),cancel=false,personal=()=>[],fromIndex=false,role='质检员'}) {
  let click,port,focus;
  const calls=[],reads=[],sizes=[];
  const fields={'da-claim-id':{value:'17912'},'da-claim-count':{max:'',value:count},
    'da-claim-mode':{value:count==='all'?'all':'count'}};
  const button={id:'da-claim',textContent:'Nhận',isConnected:true,closest:()=>true,getClientRects:()=>[1]};
  const document={getElementById:id=>fields[id],querySelector:()=>({innerText:'test-'+role})};
  const location=new URL('http://10.154.0.145/anno-main/task/myBatch');
  const window={
    addEventListener(type,fn){if(type==='click')click=fn; if(type==='focusin')focus=fn;},
    postMessage(data,origin,ports){if(data.type==='DA_CLAIM_PORT')port=ports[0];},
    async fetch(url,init){
      if(url==='/api/task/batchListByUserId')return Response.json({code:1});
      assert.equal(init.headers.get('token'),'session');
      assert.equal(init.method,'POST');
      const body=JSON.parse(init.body);
      if(url.startsWith('/api/task/batchListByUserId?')){
        assert.equal(body.userId,42);
        return Response.json({code:1,data:{list:personal(body.id)}});
      }
      if(url.startsWith('/api/task/batchList?')){
        assert.deepEqual(body,{key:'task_name',taskId:'17912',userId:42,status:[role==='审核员'?-2:-3]});
        reads.push(url);
        return Response.json({code:1,data:{total:pages.length*200,list:pages[reads.length-1]}});
      }
      assert.equal(url,'/api/task/takeBatch');
      assert.deepEqual(body,{taskId:17912,userId:42,batchId:body.batchId});
      calls.push(body.batchId);
      return Response.json(await take(body.batchId));
    }
  };
  window.top=window.parent=window;
  class XMLHttpRequest {
    open() {}
    setRequestHeader() {}
    addEventListener(_,fn){this.loaded=fn;}
    send(){
      this.responseURL='http://10.154.0.145/api/task/batchListByUserId?page=1&size=10';
      this.status=200;
      this.responseType='json';
      this.response={code:1};
      this.loaded();
    }
  }
  const globals={document,location,Headers,URL,MessageChannel,AbortSignal,setTimeout,clearTimeout};
  window.location=fromIndex ? new URL('/anno-main/task/index',location) : location;
  vm.runInNewContext(source,{...globals,location:window.location,window,XMLHttpRequest:class {}});
  // The shell owns the trusted click, but the embedded app sends the XHR.
  let parent=window;
  if(fromIndex){
    document.createElement=()=>({remove(){this.isConnected=false;}});
    document.body={appendChild(frame){
      frame.isConnected=true;
      parent={location,parent:window,top:window,frameElement:frame,addEventListener(){},postMessage(){}};
      vm.runInNewContext(source,{...globals,window:parent,XMLHttpRequest:class {}});
    }};
    focus({isTrusted:true,target:{id:'da-claim-id'}});
    assert.notEqual(parent,window);
  }
  const child={location,parent,top:window,frameElement:{isConnected:true},addEventListener(){},postMessage(){}};
  vm.runInNewContext(source,{...globals,window:child,XMLHttpRequest});
  const xhr = new XMLHttpRequest();
  xhr.open('POST','/api/task/batchListByUserId');
  xhr.setRequestHeader('token','session');
  xhr.send('{"userId":42}');
  await new Promise(resolve=>setImmediate(resolve));
  click({isTrusted:false,target:button});
  assert.equal(port,undefined);
  click({isTrusted:true,target:button});
  button.textContent='Dừng';
  const result=await new Promise(resolve=>{
    port.onmessage=({data})=>{
      if(data.page || data.verifying)return;
      if(data.ready){
        sizes.push(data.size);
        button.textContent=cancel?'Đang dừng':'Đang nhận';
        port.postMessage('submit');
      } else resolve(data);
    };
    port.postMessage('claim');
  });
  port.close();
  return {result,calls,reads,sizes};
}

for (const count of ['10','all']) {
  test('Review dispatches all eligible IDs before any response and verifies audit ownership, count='+count,async()=>{
    const ids=Array.from({length:11},(_,i)=>i+10);
    const audit=id=>row(id,{status:-2,statusDesc:'待审核',auditUserId:null});
    const pages=[[row(1),{...audit(2),auditUserId:99},{...audit(3),statusDesc:'审核中'},
      {...audit(4),claimLock:1},audit(10),...ids.map(audit)]];
    let started=0, first;
    const {calls,result,sizes}=await run({role:'审核员',pages,count,
      take:async()=>{
        started++;
        await new Promise(resolve=>setImmediate(resolve));
        first ??= started;
        return {code:1,data:null};
      },
      personal:query=>query.split(',').map(id=>row(Number(id),{status:2,
        auditUserId:id==='11'?99:42,checkUserId:77}))});
    const expected=count==='all'?ids:ids.slice(0,10);
    assert.equal(first,expected.length);
    assert.deepEqual(sizes,[expected.length]);
    assert.deepEqual(calls,expected);
    assert.deepEqual(result.batches,expected.filter(id=>id!==11));
    assert.match(result.message,/Chưa xác minh lô 11/);
  });
}

test('Direct QC1 only claims a selected eligible batch on the requested task',async()=>{
  const {calls,result,reads}=await run({pages:[[
    row(11,{taskId:17913}),row(12,{status:3}),row(13,{claimLock:1}),
    row(14,{supplierPlatformId:2}),row(15,{checkUserId:100}),row(16,{filterStatus:-1}),
    row(17,{subtask:'[{}]'}),row(18,{subtask:'bad'}),row(19),row(20)
  ]]});
  assert.deepEqual(calls,[19]);
  assert.deepEqual(result.batches,[19]);
  assert.equal(reads.length,1);
});
test('QC1 maximum snapshots pages, deduplicates IDs and dispatches once',async()=>{
  const {calls,sizes,reads}=await run({count:'all',pages:[[row(1),row(2)],[row(2),row(3),row(4)]]});
  assert.deepEqual(calls,[1,2,3,4]);
  assert.deepEqual(sizes,[4]);
  assert.equal(reads[1],'/api/task/batchList?page=2&size=200');
});
test('QC1 counts all successes without retrying ambiguous responses',async()=>{
  const {calls,result}=await run({count:'all',pages:[[1,2,3,4].map(id=>row(id))],take:id=>{
    if(id===1)throw Error('network');
    return {code:1,data:id===2 || id===4};
  }});
  assert.deepEqual(calls,[1,2,3,4]);
  assert.deepEqual(result.batches,[2,4]);
  assert.match(result.message,/Chưa rõ/);
});
test('Empty list and cancellation both stop before any QC1 write',async()=>{
  for(const opts of [{pages:[[]]},{pages:[[row(1)]],cancel:true}]){
    const {calls,result}=await run(opts);
    assert.deepEqual(calls,[]);
    assert.deepEqual(result.batches,[]);
  }
});

test('Ten QC1 assignments with null data are verified in My batches, with no repeat submissions',async()=>{
  const ids=Array.from({length:10},(_,i)=>100+i);
  let started=0, firstCompletion;
  const {calls,result,sizes}=await run({fromIndex:true,count:'10',pages:[ids.map(id=>row(id))],
    take:async()=>{
      started++;
      await new Promise(resolve=>setImmediate(resolve));
      firstCompletion ??= started;
      return {code:1,message:'success',data:null};
    },
    personal:query=>query.split(',').map(n=>row(Number(n),{status:3,checkUserId:42}))});
  assert.equal(firstCompletion,10);
  assert.deepEqual(sizes,[10]);
  assert.deepEqual(calls,ids);
  assert.deepEqual(result.batches,ids);
});

test('QC1 sends 23 claims together and pages only the verification reads',async()=>{
  const ids=Array.from({length:23},(_,i)=>i+1);
  const reads=[];
  const {calls,result,sizes}=await run({count:'all',pages:[ids.map(id=>row(id))],
    take:()=>({code:1,data:null}),personal:query=>{
      const part=query.split(',');
      reads.push(part.length);
      return part.slice(0,10).map(id=>row(Number(id)));
    }});
  assert.deepEqual(sizes,[23]);
  assert.deepEqual(calls,ids);
  assert.deepEqual(reads,[10,10,3]);
  assert.deepEqual(result.batches,ids);
});

test('Null data does not count a missing, unrelated or differently assigned batch',async()=>{
  const {calls,result}=await run({count:'4',pages:[[1,2,3,4].map(n=>row(n))],
    take:()=>({code:1,data:null}),personal:()=>[row(1,{taskId:12}),row(2,{checkUserId:77}),row(5)]});
  assert.deepEqual(calls,[1,2,3,4]);
  assert.deepEqual(result.batches,[]);
  assert.match(result.message,/Chưa xác minh/);
});
