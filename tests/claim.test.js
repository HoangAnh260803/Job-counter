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
test('Sequential fixed quantity and early cancellation', async () => {
  for (const stopAt of [2,10]) {
    const counts = [];
    const result = await runClaims({ limit:6, stopped:()=>counts.length>=stopAt,
      account:'test-QC1', claim:async()=>({ok:true}), report:n=>counts.push(n) });
    assert.equal(counts.length,Math.min(6,stopAt));
    assert.equal(result,stopAt===2?'Đã dừng':'Đã nhận đủ số lượng');
  }
});
test('Until limit stops immediately on refused or uncertain response', async () => {
  for (const limit of [3,Infinity]) {
    let calls=0, accepted=0;
    await assert.rejects(runClaims({limit,stopped:()=>false,claim:async()=>{
      calls++;
      if(calls<3)return {ok:true};
      if(limit===3)throw Error('timeout');
      return {ok:false,message:'limit'};
    },report:n=>{accepted=n;}}),/timeout|limit/);
    assert.equal(accepted,2);
    assert.equal(calls,3);
  }
});
test('Next job follows acknowledgement with no timer or overlapping requests', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  for (const account of ['test-标注员','test-QC1']) {
    let accepted=0, calls=0;
    const outcome=await runClaims({account,limit:3,stopped:()=>false,
      claim:async()=>{ assert.equal(calls++,accepted); return {ok:true}; },
      report:n=>{accepted=n;}});
    assert.equal(accepted,3);
    assert.equal(outcome,account.endsWith('QC1')?'Đã nhận đủ số lượng':'Đã nhận đủ giới hạn');
  }
});
test('Only quota responses indicate a full account', async () => {
  const run=message=>runClaims({account:'test-QC1',limit:Infinity,stopped:()=>false,
    claim:async()=>({ok:false,message}),report:()=>assert.fail()});
  for (const msg of ['标注员有未提交的批次达到3个不能再领取','已达到领取上限','Đã đạt hạn mức','Job limit reached'])
    assert.equal(await run(msg),'Đã nhận đủ giới hạn');
  for (const msg of ['Hết job','Rate limit exceeded','timeout']) await assert.rejects(run(msg));
});
