const test = require('node:test');
const assert = require('node:assert/strict');
const { nearest } = require('../video/distance');

function scene(angle) {
  const width = 500, height = 500;
  const data = new Uint8ClampedArray(width * height * 4);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  function vehicle(cx, cy, ego = false) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = (x-250)*cos + (y-250)*sin - cx;
        const dy = (y-250)*cos - (x-250)*sin - cy;
        if (Math.abs(dx) > 20 || Math.abs(dy) > 50 || Math.abs(dx) < 1) continue;
        data.set(ego ? [100,104,182,255] : [45,113,48,255], (y*width+x)*4);
      }
    }
  }
  vehicle(0,0,true);
  return { image:{width,height,data}, vehicle };
}

for (const angle of [0, .14, -.29]) {
  test('Nearest front and side, rotation ' + angle, () => {
    const {image,vehicle} = scene(angle);
    assert.equal(nearest(image,'front'),null);
    vehicle(0,148);
    vehicle(-104,0);
    vehicle(63,15);
    assert.equal(nearest(image,'front'),null);
    vehicle(4,-138);
    for (const [mode,gap] of [['front',38],['side',23]]) {
      const [a,b] = nearest(image,mode);
      const distance = Math.hypot(b[0]-a[0],b[1]-a[1]);
      assert.ok(Math.abs(distance-gap) < 2, mode + ' ' + distance);
    }
  });
}

for (const angle of [0, .14, -.29]) {
  test('Anchor stays on rounded body, not on a lane marking, rotation ' + angle, () => {
    const {image,vehicle} = scene(angle);
    const {width,data} = image;
    for (let y = 190; y <= 310; y++) {
      for (let x = 190; x <= 310; x++) {
        const dx = Math.abs((x-250)*Math.cos(angle)+(y-250)*Math.sin(angle));
        const dy = Math.abs((y-250)*Math.cos(angle)-(x-250)*Math.sin(angle));
        if (Math.hypot(Math.max(0,dx-6), Math.max(0,dy-36)) > 14) {
          const offset = (y*width+x)*4;
          data.fill(0,offset,offset+4);
        }
      }
    }
    vehicle(30,-137);
    vehicle(-64,65);
    vehicle(78,-20);
    for (const mode of ['front','side']) {
      const [[x,y]] = nearest(image,mode);
      const pixel = y*width+x;
      assert.equal(data[pixel*4+2],182);
      const outward = mode === 'front' ? -width : -1;
      for (let i = 1; i <= 20; i++) assert.notEqual(data[(pixel+i*outward)*4+2],182);
      if (mode === 'front') assert.ok(y < 215);
      else assert.ok(x < 250);
    }
  });
}

test('Offset vehicles use the shortest painted edge pair away from box tips', () => {
  const {image,vehicle} = scene(0);
  vehicle(39,-135);
  vehicle(70,99);
  const [front,rear] = nearest(image,'front');
  assert.deepEqual(front,[270,200]);
  assert.deepEqual(rear,[273,165]);
  const [side,other] = nearest(image,'side');
  assert.deepEqual(side,[270,300]);
  assert.deepEqual(other,[300,303]);
});

for (const angle of [0, .14, -.29]) {
  for (const side of [-1, 1]) {
    test('Side measurement ignores mirror, side ' + side + ', rotation ' + angle, () => {
      const {image,vehicle} = scene(angle);
      const cos = Math.cos(angle), sin = Math.sin(angle);
      const lateral = (x,y) => (x-250)*cos + (y-250)*sin;
      for (let y=200; y<=300; y++) {
        for (let x=200; x<=300; x++) {
          const depth = (y-250)*cos - (x-250)*sin;
          const a = side*lateral(x,y);
          if (a >= 18 && a <= 29 && Math.abs(depth+14) <= 3) {
            image.data.set([100,104,182,255],4*(y*image.width+x));
          }
        }
      }
      vehicle(side*65,-14);
      const [p,q] = nearest(image,'side');
      assert.ok(Math.abs(side*lateral(...p)-20) < 1);
      assert.ok(Math.abs(Math.hypot(p[0]-q[0],p[1]-q[1])-25) < 1);
      // The other car is closer to the body, but farther from the mirror.
      vehicle(-side*61,0);
      assert.ok(side*lateral(...nearest(image,'side')[0]) < 0);
    });
  }
}

test('Close ruler on failed detection, reopen for successful measurements and track manual close', async () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  let receive, monitor, enabled = false, covered = false;
  const clicks = [], messages = [];
  const {image,vehicle} = scene(0);
  const canvas = {
    getBoundingClientRect: () => ({left:0,top:0,right:500,bottom:500,width:500,height:500}),
    dispatchEvent() {}
  };
  const layers = [];
  let frames = 0, reads = 0;
  const scratch = {
    getContext(type) {
      assert.equal(type,'2d');
      return {
        drawImage() {},
        getImageData() {
          // Simulate a cleared WebGL buffer until the viewer redraws.
          return ++reads === 1 ? {data:new Uint8ClampedArray(4)} : image;
        }
      };
    }
  };
  const button = () => ({
    getClientRects: () => [1],
    getBoundingClientRect: () => ({left:10,top:10}),
    title: enabled ? 'Cancel measuring' : 'Measure distance (2D)',
    getAttribute: () => null,
    click() { enabled = !enabled; clicks.push(enabled); }
  });
  const window = { top: {}, addEventListener: (_,fn) => { receive = fn; } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../video/distance'), 'utf8'), {
    location: {hostname:'10.154.0.221'}, window,
    MouseEvent: class {}, PointerEvent: class {},
    requestAnimationFrame: fn => { frames++; queueMicrotask(fn); },
    cancelAnimationFrame: () => {}, clearTimeout,
    setTimeout: (fn,ms) => ms === 400 ? setTimeout(fn,ms) : fn(),
    setInterval: fn => { monitor = fn; }, clearInterval: () => {},
    document: {
      querySelector: () => null,
      querySelectorAll: selector => selector === 'canvas' ? layers : [button()],
      elementFromPoint: () => covered ? null : canvas,
      createElement: () => scratch
    }
  });
  async function measure(mode) {
    await receive({source:window.top, origin:'http://10.154.0.145', data:{type:'DA_MEASURE', mode},
      ports:[{postMessage: m => messages.push(m), close() {}}]});
  }
  for (const mode of ['side','front','side']) {
    await measure(mode);
    assert.equal(enabled,false);
    assert.equal(messages.at(-1).active,false);
    assert.equal(messages.at(-1).message,'Chưa nhận diện đủ xe.');
    if (!layers.length) layers.push(canvas);
  }
  assert.equal(monitor,undefined);
  assert.equal(frames,6+2+1);
  assert.equal(scratch.width,0);
  clicks.length = 0;
  reads = 0;
  vehicle(0,-138);
  vehicle(65,0);
  for (const mode of ['side','front','front','side']) {
    await measure(mode);
    assert.equal(messages.at(-1).active,true);
    assert.equal(messages.at(-1).message,'');
  }
  assert.deepEqual(clicks,[true,false,true,false,true,false,true]);
  enabled = false;
  monitor();
  assert.equal(messages.at(-1).active,false);
  covered = true;
  await measure('front');
  assert.equal(enabled,false);
  assert.equal(messages.at(-1).message,'Điểm đo bị che.');
});
