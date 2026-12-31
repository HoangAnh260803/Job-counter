const test = require('node:test');
const assert = require('node:assert/strict');
const {updateDrift, updateAccel, vehicleDisplay, parseJobIds} = require('../core/panel');
test('Speed badge and applied range agree at both boundaries',()=>{
  const {computeSpeedRule,bandLabel,classifySpeed} = require('../core/panel');
  const urban = computeSpeedRule({road:'urban',lanes:1,cond:'normal'},70);
  assert.equal(bandLabel(urban),'36–44 km/h');
  assert.deepEqual([35,36,40,44,45,null].map(n=>classifySpeed(n,urban)),
    ['slow','normal','normal','normal','fast',null]);
  const wet = computeSpeedRule({road:'highway',cond:'wet'},70);
  assert.equal(bandLabel(wet),'49–77 km/h');
  assert.equal(classifySpeed(49,wet),'normal');
  assert.equal(classifySpeed(0,null),null);
});
test('Speed number and badge use the same state including neutral when missing',()=>{
  const {computeSpeedRule,speedStyle} = require('../core/panel');
  const rule = computeSpeedRule({road:'urban',lanes:1,cond:'normal'},70);
  assert.deepEqual([35,36,44,45].map(speed=>speedStyle(speed,rule).color),
    ['#ffda44','#4ade80','#4ade80','#ff7070']);
  assert.equal(speedStyle(null,rule).color,'#e2e8f0');
  assert.equal(speedStyle(45,null).color,'#e2e8f0');
});
test('Both bottom corners resize proportionally and preserve the opposite edge',()=>{
  const {resizePanel,clampPosition} = require('../core/panel');
  const start = {left:300,width:340,height:400,scale:1};
  assert.deepEqual(resizePanel(start,85,100,'right'),{scale:1.25,left:300});
  assert.deepEqual(resizePanel(start,-85,100,'left'),{scale:1.25,left:215});
  assert.deepEqual(resizePanel(start,85,-100,'left'),{scale:0.75,left:385});
  assert.equal(resizePanel(start,0,2000,'right').scale,1.8);
  assert.equal(resizePanel(start,0,-2000,'left').scale,0.7);
  assert.deepEqual(clampPosition(850,500,425,500,1000,800),{left:571,top:296});
});
test('Job lookup accepts spaces and existing separators without empty IDs', () => {
  assert.deepEqual(parseJobIds('17915 17916  17917'), ['17915','17916','17917']);
  assert.deepEqual(parseJobIds(' 17915,\t17916; 17917\n17918 '), ['17915','17916','17917','17918']);
  assert.deepEqual(parseJobIds(' , ; '), []);
});
test('The DOM supplies only the player clock even with conflicting dashboard text',()=>{
  const {sampleVehicle} = require('../video/video-check');
  const doc = {
    body:{textContent:'Speed 90 km/h Map Limit 120 km/h Accel -5 m/s² Auto Drive Navigation: lost'},
    querySelectorAll(selector) {
      assert.equal(selector,'input');
      return [{value:'2026-12-04 16:19:20.244',getClientRects:()=>[{}]}];
    }
  };
  const empty = sampleVehicle(doc,()=>({}));
  assert.equal(empty.speed,null);
  assert.equal(empty.map,null);
  assert.equal(empty.rawAccel,null);
  assert.equal(empty.navigationKnown,false);
  assert.equal(empty.autoDrive,false);
  const live = sampleVehicle(doc,time=>{
    assert.equal(time,new Date(2026,11,4,16,19,20,244).getTime());
    return {speed:0,map:70,accel:-4.25};
  });
  assert.equal(live.speed,0);
  assert.equal(live.map,70);
  assert.equal(live.rawAccel,-4.25);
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
test('The card displays only Speed, Map Limit and Navigation',()=>{
  const m={speed:0,map:120,navigationKnown:true,navSample:'Đi thẳng sau 544 m',accel:4,autoDrive:true};
  assert.deepEqual(vehicleDisplay(m),{speed:'0',map:'120',navigation:m.navSample});
  assert.deepEqual(vehicleDisplay({}),{speed:'—',map:'—',navigation:'—'});
  assert.equal(vehicleDisplay({...m,navigationLost:true}).navigation,'Mất điều hướng');
});
test('Submitted jobs keep viewer tools independently of Save availability', () => {
  const {isJobViewer, hasJobSave} = require('../core/panel');
  const viewer = path => isJobViewer(new URL(path, 'https://10.154.0.145'));
  assert.ok(viewer('/anno-main/ModelViewer?batchId=123'));
  assert.ok(viewer('/#/ModelViewer/123'));
  assert.equal(viewer('/anno-main/task/myBatch?next=/ModelViewer'), false);
  assert.equal(viewer('/ModelViewerList'), false);
  const buttons = [];
  const doc = {querySelectorAll: () => buttons};
  assert.equal(hasJobSave(doc), false);
  buttons.push({textContent:'Lưu [Ctrl+D]', getClientRects:()=>[{}], matches:()=>false});
  assert.ok(hasJobSave(doc));
  buttons[0].disabled = true;
  buttons[0].matches = () => true;
  assert.ok(hasJobSave(doc), 'A disabled main Save must not block the separate invalid-reason dialog');
  buttons[0].getClientRects = () => [];
  assert.equal(hasJobSave(doc), false);
  buttons.length = 0;
  assert.equal(hasJobSave(doc), false);
});
