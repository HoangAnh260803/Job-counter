const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(require.resolve('../core/interceptor'), 'utf8');

for (const inFrame of [true, false]) {
  test('Concurrent claims use one verified session and ignore duplicate submission, frame=' + inFrame, {timeout:3000}, async () => {
    const button = {id:'da-claim', closest:()=>true, textContent:'Nhận',
      isConnected:true, getClientRects:()=>[{}]};
    const fields = {'da-claim-id':{value:'12516'}, 'da-claim-count':{max:'',value:'2'},
      'da-claim-mode':{value:'count'}};
    const calls = [], pending = [];
    let click, focus, port, removed = false, loads = 0;
    const document = {
      querySelector:()=>({innerText:'test-标注员'}),
      getElementById:id=>fields[id],
      createElement:()=>({remove(){ removed=true; }}),
      body:{appendChild(frame){ loads++; loadBatch(page(frame.src,frame)); }}
    };
    function page(path,frame) {
      const location = new URL(path,'http://10.154.0.145');
      const window = {
        frameElement:frame,
        addEventListener(type,fn){ if(type==='click') click=fn; if(type==='focusin') focus=fn; },
        postMessage(data,origin,ports){ if(data.type==='DA_CLAIM_PORT') port=ports[0]; },
        async fetch(url,init) {
          if (url==='/api/task/takeBatch') {
            calls.push(init);
            return new Promise(resolve => {
              pending.push(resolve);
              if (calls.length === 2) {
                pending[1](Response.json({code:1}));
                pending[0](Response.json({code:0,message:'TOKEN校验失败'}));
              }
            });
          }
          return Response.json({code:1});
        }
      };
      window.top=window.parent=frame?main:window;
      vm.runInNewContext(source,{window,document,location,XMLHttpRequest:class {},
        Headers,URL,MessageChannel,AbortSignal,setTimeout,clearTimeout});
      return window;
    }
    async function loadBatch(win) {
      await win.fetch('/api/task/batchListByUserId',{
        headers:[['token','verified-qc']],body:JSON.stringify({userId:42})});
      await new Promise(resolve=>setImmediate(resolve));
    }
    const main=page(inFrame?'/anno-main/task/index':'/anno-main/task/myBatch');
    if (!inFrame) await loadBatch(main);
    await main.fetch('/api/other',{headers:{token:'unrelated'}});
    await new Promise(resolve=>setImmediate(resolve));
    click({isTrusted:true,target:button});
    assert.equal(port, undefined, 'QC must not use the annotation port');
    fields['da-claim-count'].max='3';
    focus({isTrusted:true,target:{id:'da-claim-id'}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(loads,Number(inFrame));
    assert.equal(calls.length,0);
    click({isTrusted:true,target:button});
    button.textContent='Dừng';
    const result=await new Promise(resolve=>{
      port.onmessage=e=>{
        if (e.data.ready) {
          button.textContent='Đang nhận';
          port.postMessage('submit');
          port.postMessage('submit');
        } else resolve(e.data);
      };
      port.postMessage('claim');
    });
    port.close();
    assert.equal(result.results[0].ok,false);
    assert.match(result.results[0].message,/đăng nhập lại/);
    assert.equal(result.results[1].ok,true);
    assert.equal(calls.length,2);
    assert.equal(loads,Number(inFrame));
    assert.equal(calls[0].headers.get('token'),'verified-qc');
    assert.deepEqual(JSON.parse(calls[0].body),{userId:42,taskId:12516});
    assert.equal(removed,inFrame);
  });
}
