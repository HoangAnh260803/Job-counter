const test = require('node:test');
const assert = require('node:assert/strict');
const { requestedCount, runClaims, showOutcome } = require('../jobs/claim');

test('Full annotation quota shows pending jobs separately from the bold title', () => {
  const status = {
    ownerDocument: { createElement: tag => ({tag}) },
    replaceChildren(title, suffix) {
      assert.equal(title.tag,'strong');
      assert.equal(title.textContent,'ID 9530 · Đã nhận đủ giới hạn');
      assert.equal(suffix,' (còn 3 job)');
      this.textContent = title.textContent + suffix;
    }
  };
  showOutcome(status,'9530','test-标注员','Đã nhận đủ giới hạn','ID 9530');
  assert.equal(status.textContent,'ID 9530 · Đã nhận đủ giới hạn (còn 3 job)');
  showOutcome(status,'9530','test-QC1','Đã nhận đủ giới hạn','ID 9530');
  assert.equal(status.textContent,'ID 9530 · Đã nhận đủ giới hạn');
});

test('Annotation limit and role recognition', () => {
  assert.equal(requestedCount('test-标注员', 3, false), 3);
  for (const n of [0,-1,1.5,4,Infinity]) assert.throws(() => requestedCount('test-标注员', n, false));
  for (const n of ['',1,9]) assert.equal(requestedCount('test-标注员', n, true),3);
  assert.equal(requestedCount('test-质检员', '', true),Infinity);
  assert.throws(() => requestedCount('unknown', 4, false));
  assert.equal(requestedCount('test-质检员', 8, false),8);
  assert.equal(requestedCount('test-审核员', 3, true),Infinity);
});
test('One group per click, with cancellation before dispatch', async () => {
  for (const limit of [1,2,3]) {
    let calls=0, count=0;
    const options={account:'test-标注员',limit,stopped:()=>false,
      claim:async()=>{ calls++; return {results:Array(limit).fill({ok:true})}; },
      report:n=>{count=n;}};
    assert.equal(await runClaims({...options,stopped:()=>true}),'Đã dừng');
    assert.equal(calls,0);
    assert.equal(await runClaims(options),limit===3?'Đã nhận đủ giới hạn':'Đã nhận đủ số lượng');
    assert.equal(count,limit);
    assert.equal(calls,1);
  }
});
test('Count confirmed jobs even after a refusal or uncertain result, without retry', async () => {
  let count=0, calls=0;
  const results=[{ok:false,message:'Job limit reached'},{ok:true},{ok:false,message:'timeout'}];
  const opts={limit:3,stopped:()=>false,claim:async()=>{calls++;return {results};},report:n=>{count=n;}};
  await assert.rejects(runClaims(opts),/timeout/);
  assert.equal(count,1);
  assert.equal(calls,1);
  results[2]={ok:true};
  assert.equal(await runClaims(opts),'Đã chạm giới hạn nhận lô');
  assert.equal(count,2);
});
test('Only quota responses indicate a full account', async () => {
  const run=message=>runClaims({account:'test-QC1',limit:Infinity,stopped:()=>false,
    claim:async()=>({ok:false,message}),report:n=>assert.equal(n,0)});
  for (const msg of ['标注员有未提交的批次达到3个不能再领取','已达到领取上限','Đã đạt hạn mức','Job limit reached'])
    assert.equal(await run(msg),'Đã nhận đủ giới hạn');
  for (const msg of ['Hết job','Rate limit exceeded','timeout']) await assert.rejects(run(msg));
});
