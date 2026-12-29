const test=require('node:test');
const assert=require('node:assert/strict');
test('Copy is native and limited to selected text',()=>{
  const vm=require('node:vm'),fs=require('node:fs');
  const events={};
  const window={addEventListener:(k,fn)=>{events[k]=fn;},getSelection:()=>({isCollapsed:false})};
  const document={};
  vm.runInNewContext(fs.readFileSync(require.resolve('../core/copy'),'utf8'),{window,document});
  let protectedEvents=0;
  const event={stopImmediatePropagation(){protectedEvents++;},ctrlKey:true,code:'KeyC'};
  events.keydown(event);
  events.copy(event);
  events.keydown({...event,code:'KeyV'});
  window.getSelection=()=>({isCollapsed:true});
  events.copy(event);
  assert.equal(protectedEvents,2);
});
