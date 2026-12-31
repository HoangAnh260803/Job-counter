const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function viewer() {
  const listeners = [];
  class Port {
    addEventListener(type,listener) { this.listener = listener; }
    postMessage(data, transfer) { this.sent = {data, transfer}; }
    receive(data,ports=[]) { this.listener({currentTarget:this,data,ports}); }
  }
  const window = {
    Worker: class extends Port {},
    WebSocket: class {
      addEventListener(type, fn) { this.receive = data => fn({data}); }
    },
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    postMessage(data) { for (const fn of listeners) fn({source:window,data}); }
  };
  const ctx = vm.createContext({window, Map, location:new URL('http://10.154.0.221/?ds=remote-cache'),MessagePort:Port,
    XMLHttpRequest:class {}, TextDecoder, ArrayBuffer, Blob, URL});
  for (const mod of ['../video/vehicle','../core/interceptor']) {
    vm.runInContext(fs.readFileSync(require.resolve(mod),'utf8'),ctx);
  }
  const ws = new window.WebSocket('ws://example.test');
  return {send:ws.receive, read:ctx.__daReadVehicle, worker:new window.Worker(), Port};
}

const timestampMs = 1796641753345;
const clock = timestampMs;
const vehicleStatus = {speedMps:10, mapLimitKmh:70, accelMps2:-4.2};
test('Cyber worker: read only real topics from transferred cursor batches',()=>{
  const {worker,Port,read} = viewer();
  const port = new Port();
  worker.receive({},[port]);
  const receiveTime = {sec:Math.floor(timestampMs/1000),nsec:345000000};
  const motion = {ego_motion_status:{da_in_vehspd_sg:16.9,da_in_lgtacc_sg:-0.027}};
  const map = {route_info:{mpp_info:{speed_limit_info:[{speed_limit:70}]}}};
  const entry = (topic,message)=>({msgEvent:{topic,message,receiveTime}});
  port.receive({value:[entry('/drivers/canbus/vehicle_info',motion),
    entry('/noa_map/e2e_map',map),entry('sim_/drivers/canbus/vehicle_info',vehicleStatus)]});
  assert.deepEqual({...read(clock)},{speed:61,map:70,accel:-0.027});
});
test('Cyber worker: extend only real map reads and preserve transfers and original request',()=>{
  const {worker,Port} = viewer();
  const port = new Port(), transfer = [];
  worker.receive({},[port]);
  const topics = new Map([['/noa_map/e2e_map',{topic:'/noa_map/e2e_map'}]]);
  const request = {type:'APPLY',path:['getMessageCursor'],argumentList:[{value:{topics}}]};
  port.postMessage(request,transfer);
  const subscribed = port.sent.data.argumentList[0].value.topics;
  assert.equal(subscribed.get('/drivers/canbus/vehicle_info').topic,'/drivers/canbus/vehicle_info');
  for (const topic of ['/vmc/ctrl_cmd','/st/pnc/sm_behavior']) assert.equal(subscribed.get(topic).topic,topic);
  assert.equal(topics.size,1);
  assert.equal(port.sent.transfer,transfer);
  for (const other of [port.sent.data,{...request,path:['cancelTask']},
    {...request,argumentList:[{value:{topics:['sim_/noa_map/e2e_map']}}]}]) {
    port.postMessage(other);
    assert.equal(port.sent.data,other);
  }
});
function driveSample(control, behavior, map, lag=0) {
  const {worker,read} = viewer();
  const receiveTime = {sec:Math.floor(timestampMs/1000),nsec:345000000};
  const entry = (topic,message)=>({msgEvent:{topic,message,receiveTime}});
  worker.receive({value:[
    entry('/vmc/ctrl_cmd',control && {adc_0x29c:control}),
    entry('/st/pnc/sm_behavior',behavior == null ? undefined : {function_id:behavior}),
    entry('/noa_map/e2e_map',map),
    entry('sim_/vmc/ctrl_cmd',{adc_0x29c:{dnp_stats_s:6}})
  ]});
  const m = read(clock+lag);
  return {status:m.driveMode,m};
}
test('Cyber drive mode matches the vehicle dashboard and ignores future or stale packets',()=>{
  for (const [acc,dnp,behavior,mode] of [[3,0,0,'ACC'],[4,0,0,'ACC'],[6,0,0,'ACC'],[7,0,0,'ACC'],
    [0,4,0,'ICC'],[0,6,5,'HNOA'],[0,6,6,'CNOA'],[0,6,0,'NOA'],[0,0,5,'Manual']]) {
    const {status,m}=driveSample({acc_mode_display1_29c_s:acc,dnp_stats_s:dnp},behavior);
    assert.ok(status.includes(mode),status);
    assert.equal(m.autoDrive,mode!=='Manual');
  }
  for(const lag of [-1,151]) assert.equal(driveSample({dnp_stats_s:6},6,{},lag).m.autoDrive,undefined);
  assert.equal(driveSample(undefined,undefined,{}).m.autoDrive,undefined);
  assert.match(driveSample(undefined,5,{}).status,/Manual/);
  assert.match(driveSample({dnp_stats_s:6,acc_mode_display1_29c_s:3},5,{}).status,/HNOA/);
});
test('Navigation distinguishes a maneuver, straight lane, explicit loss and missing data',()=>{
  const nav = map => driveSample(undefined,undefined,map).m;
  const lane = code => ({navi_action:[],route_info:{mpp_info:{fg_lane_action:[{lane_action:[code],dis:12}]}}});
  assert.equal(nav({navi_action:[{main_action:0},{main_action:70,action_dis:543.8}]}).navSample,'Đi thẳng sau 544 m');
  assert.equal(nav(lane(0)).navigationLost,false);
  assert.equal(nav(lane(255)).navigationLost,true);
  assert.equal(nav({}).navigationKnown,undefined);
  assert.equal(require('../core/invalid').detect('urban',{speed:10,navigationKnown:false}),null);
});
test('Map Limit zero survives decoding, display and highway invalid detection',()=>{
  const {vehicleDisplay} = require('../core/panel');
  const {detect} = require('../core/invalid');
  for (const speed_limit_info of [undefined, [], [{}], [{speed_limit:0}], [{speed_limit:'0'}]]) {
    const {m} = driveSample(undefined,undefined,{route_info:{mpp_info:{speed_limit_info}}});
    assert.equal(vehicleDisplay(m).map,'0');
    assert.equal(detect('highway',m).phrase,'Map speed limit problem');
    assert.equal(detect('urban',m),null);
  }
  for (const packet of [undefined, {}, {navi_action:'bad'},
    {route_info:{mpp_info:{speed_limit_info:[{speed_limit:''}]}}}]) {
    const {m} = driveSample(undefined,undefined,packet);
    assert.equal(vehicleDisplay(m).map,'—');
    assert.equal(detect('highway',m),null);
  }
});
test('A route-less map frame replaces the previous limit immediately, even with Vehicle Status off',()=>{
  const {worker,read} = viewer();
  const entry = (ms,message)=>({msgEvent:{topic:'/noa_map/e2e_map',message,
    receiveTime:{sec:Math.floor(timestampMs/1000),nsec:ms*1e6}}});
  const limit = speed_limit=>({route_info:{mpp_info:{speed_limit_info:[{speed_limit}]}}});
  worker.receive({value:[entry(345,limit(70)),entry(445,{navi_action:[]}),entry(545,limit(60))]});
  assert.equal(read(clock+99).map,70);
  const m = read(clock+100);
  assert.equal(m.navigationLost,true);
  assert.equal(m.map,0);
  assert.equal(require('../core/invalid').detect('highway',m).phrase,'Map speed limit problem');
  assert.equal(read(clock+200).map,60);
  assert.equal(read(clock+100).map,0);
  assert.equal(read(clock-1).map,undefined);
});
test('Lane loss without navi_action enables quick invalid, with Auto Drive first',()=>{
  const {detect} = require('../core/invalid');
  for (const fg_lane_action of [[],[{lane_action:[255]}]]) {
    const packet = {route_info:{mpp_info:{fg_lane_action}}};
    assert.equal(detect('urban',driveSample(undefined,undefined,packet).m).phrase,'No navigation');
    assert.equal(detect('urban',driveSample({dnp_stats_s:6},6,packet).m).phrase,'Autonomous driving data');
    assert.equal(detect('urban',driveSample(undefined,undefined,packet,151).m),null);
  }
});
test('Vehicle Status off: match buffered JSON to local playback, keep zero and expire old samples',()=>{
  const {send,read} = viewer();
  send(JSON.stringify([{timestampMs,vehicleStatus},
    {timestampMs:timestampMs+200,vehicleStatus:{speedKmh:0,mapLimitKmh:0,accelMps2:0}},
    {timestampMs:timestampMs+400,vehicleStatus:{mapLimitKmh:'0'}}]));
  assert.equal(read(clock+400).map,0);
  assert.deepEqual({...read(clock+50)},{speed:36,map:70,accel:-4.2});
  assert.deepEqual({...read(clock+200)},{speed:0,map:0,accel:0});
  for (const time of [null,clock-1,clock+151,clock+351]) assert.deepEqual({...read(time)},{});
});

test('Reject simulated, unrelated, ambiguous and binary packets, accept UTF-8 JSON',()=>{
  const {send,read} = viewer();
  send(new Uint8Array([4,7,9]));
  assert.deepEqual({...read(clock)},{});
  for (const packet of [{topic:'sim_/vehicleStatus',vehicleStatus},{vehicleStatus:{speed:100}},
    {topic:'objects',data:vehicleStatus},{vehicleStatus,timestampMs:null}]) {
    send(JSON.stringify({timestampMs,...packet}));
  }
  assert.deepEqual({...read(clock)},{});
  send(Buffer.from(JSON.stringify({timestampMs,topic:'/vehicle_status',data:vehicleStatus})));
  assert.equal(read(clock).accel,-4.2);
});
