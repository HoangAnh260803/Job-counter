const test = require('node:test');
const assert = require('node:assert/strict');
const {updateDrift, meaningfulNav} = require('../core/panel');
test('H and custom shortcuts ignore typing, IME and repeated keys', () => {
  const {DEFAULT_SHORTCUT, matchesShortcut} = require('../core/shortcut');
  for (const shortcut of [DEFAULT_SHORTCUT,{code:'KeyQ',altKey:true}]) {
    assert.ok(matchesShortcut(shortcut,shortcut));
    for (const key of ['repeat','isComposing','ctrlKey'])
      assert.equal(matchesShortcut({...shortcut,[key]:true},shortcut),false);
    for (const tag of ['input','textarea','select','[role="textbox"]']) {
      const field = {matches:selector=>selector.split(', ').includes(tag)};
      assert.equal(matchesShortcut({...shortcut,composedPath:()=>[{},field]},shortcut),false);
    }
    assert.equal(matchesShortcut({...shortcut,target:{isContentEditable:true}},shortcut),false);
  }
  assert.ok(matchesShortcut({code:'KeyH'},DEFAULT_SHORTCUT));
  assert.equal(matchesShortcut({code:'KeyQ',altKey:true},DEFAULT_SHORTCUT),false);
});
function run(samples) {
  const state = {};
  samples.forEach((s,i) => {
    const [rawSpeed,videoTimeMs=i*200,playing=true,epoch=0,source=1] = s;
    updateDrift(state,{rawSpeed,videoTimeMs,playing,epoch},source,i*200);
  });
  return !!state.pending;
}
test('Continuous 0 to low speed to 0', () => {
  assert.ok(run([[0],[1],[9.9],[0]]));
  for (const mid of [10,25,null,-1]) assert.ok(!run([[0],[2],[mid],[0]]));
});
test('Seek, pause, repeated timestamp, missing time, replay and source changes', () => {
  for (const last of [[0,10],[0,7000],[0,400,false],[0,200],[0,null],[0,400,true,1],[0,400,true,0,2]]) {
    assert.ok(!run([[0],[3],last]));
  }
  assert.ok(!run([[0],[2],[0],[0,0]]));
  assert.ok(run([[0],[2],[0,0],[2,200],[0,400]]));
});
test('Show only navigation instructions', () => {
  for (const text of ['Nav','Navigation: undefined','Nav LA_NONE','Nav: 25m ahead','Nav: String']) assert.equal(meaningfulNav(text),'');
  assert.equal(meaningfulNav('Navigation: 25m aheadContinue straight LA_NONE'),'25m ahead Continue straight');
});
