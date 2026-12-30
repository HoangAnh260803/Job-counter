const test = require('node:test');
const assert = require('node:assert/strict');
const {updateDrift, updateAccel, meaningfulNav, parseJobIds} = require('../core/panel');
test('Job lookup accepts spaces and existing separators without empty IDs', () => {
  assert.deepEqual(parseJobIds('17915 17916  17917'), ['17915','17916','17917']);
  assert.deepEqual(parseJobIds(' 17915,\t17916; 17917\n17918 '), ['17915','17916','17917','17918']);
  assert.deepEqual(parseJobIds(' , ; '), []);
});
test('Acceleration keeps a negative sign and reads the viewer playback input',()=>{
  const {extractMetricTextFallback,extractValueFromText,readVideoTimestamp} = require('../video/video-check');
  assert.equal(extractMetricTextFallback('Accel: -4.25 m/s²','Accel','m/s²'),-4.25);
  assert.equal(extractValueFromText('−4.25 m/s²','m/s²'),-4.25);
  const input={nodeType:1,tagName:'INPUT',children:[],value:'2026-12-04 16:19:20.244'};
  assert.equal(readVideoTimestamp(input).ms,Date.UTC(2026,11,4,16,19,20,244));
});
test('Acceleration needs more than two seconds at the inclusive threshold',()=>{
  for (const value of [4,4.2,-4,-5]) {
    const state={};
    for (let i=0;i<=10;i++) updateAccel(state,{rawAccel:value,videoTimeMs:i*200},1,i*200);
    assert.equal(state.warning,false);
    updateAccel(state,{rawAccel:value,videoTimeMs:2200},1,2200);
    assert.equal(state.note,value>0?'Quá nhanh':'Phanh gấp');
    assert.equal(state.warning,true);
  }
});
test('Accel does not combine separated samples, cached values, opposite signs or clips',()=>{
  for (const change of [{rawAccel:null,accel:4},{rawAccel:-4},{rawAccel:3.99},{playing:false},
    {videoTimeMs:0},{videoTimeMs:1600},{videoTimeMs:9000},{epoch:2},{frameHref:'other'}]) {
    const state={};
    for(let i=0;i<15;i++) updateAccel(state,{rawAccel:4,videoTimeMs:i*200,...(i===9?change:{})},1,i*200);
    assert.equal(state.warning,false);
  }
  const state={};
  updateAccel(state,{rawAccel:-4,playbackMs:0},1,0);
  updateAccel(state,{rawAccel:-3,playbackMs:200},1,200);
  assert.equal(state.note,'Không đủ thời gian');
});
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
