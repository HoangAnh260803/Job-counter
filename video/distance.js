(() => {
  'use strict';

  // Top view uses a violet ego vehicle and green filled obstacle boxes.
  // Only locate endpoints here. The viewer owns the scale and distance readout.
  function vehicles({ width: w, height: h, data }) {
    const mask = new Uint8Array(w * h);
    const queue = new Int32Array(mask.length);
    for (let i = 0; i < mask.length; i++) {
      const r = data[i*4], g = data[i*4+1], b = data[i*4+2];
      if (b > 115 && b > g * 1.28 && r > 60 && r < b * .89 && Math.abs(r-g) < 40) mask[i] = 1;
      else if (g > 55 && g > r * 1.45 && g > b * 1.4 && r > 10 && b > 10) mask[i] = 2;
    }
    // Keep the original pixels. Filled gaps are only for grouping, never for clicks.
    const original = mask.slice();
    // Thin lane markings can split a vehicle into two components.
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] || mask[i+1] === mask[i]) continue;
      for (let gap = 2; gap <= 5 && i%w+gap < w; gap++) {
        if (mask[i+gap] !== mask[i]) continue;
        mask.fill(mask[i], i+1, i+gap);
        break;
      }
    }
    const boxes = [];
    for (let start = 0; start < mask.length; start++) {
      const type = mask[start];
      if (!type) continue;
      let n = 0, sx = 0, sy = 0, xx = 0, yy = 0, xy = 0;
      const visit = i => {
        if (mask[i] !== type) return;
        mask[i] = 0;
        queue[n++] = i;
      };
      visit(start);
      for (let j = 0; j < n; j++) {
        const i = queue[j], x = i % w, y = Math.floor(i / w);
        sx += x; sy += y; xx += x*x; yy += y*y; xy += x*y;
        if (x) visit(i-1);
        if (x+1 < w) visit(i+1);
        visit(i-w); visit(i+w);
      }
      if (n < 60) continue;
      // Principal axis of the component, oriented toward the top of the view.
      const angle = .5 * Math.atan2(-2*(xy-sx*sy/n), yy-xx+(sx*sx-sy*sy)/n);
      const cos = Math.cos(angle), sin = Math.sin(angle);
      let left = Infinity, right = -Infinity, front = -Infinity, back = Infinity;
      for (let j = 0; j < n; j++) {
        const x = queue[j] % w, y = Math.floor(queue[j]/w);
        const a = x*cos+y*sin, b = x*sin-y*cos;
        left = Math.min(left,a); right = Math.max(right,a);
        back = Math.min(back,b); front = Math.max(front,b);
      }
      const length = front-back;
      if (type === 1 && length >= 12) {
        // Estimate each flank in vehicle coordinates. Mirrors extend beyond
        // the body for only a few cross-sections, even when the car is rotated.
        const slices = new Map();
        for (let j = 0; j < n; j++) {
          const i = queue[j], x = i % w, y = Math.floor(i / w);
          const depth = front - (x*sin-y*cos);
          if (depth < length*.12 || depth > length*.88 || original[i] !== 1) continue;
          const k = Math.floor(depth);
          const a = x*cos+y*sin;
          const row = slices.get(k) || [Infinity,-Infinity];
          row[0] = Math.min(row[0],a);
          row[1] = Math.max(row[1],a);
          slices.set(k,row);
        }
        const rows = [...slices.values()];
        if (rows.length < 6) continue;
        const trim = Math.floor(rows.length*.25);
        const lo = rows.map(r => r[0]).sort((a,b) => a-b)[trim];
        const hi = rows.map(r => r[1]).sort((a,b) => b-a)[trim];
        // Allow subpixel rounding, but don't project mirrors onto the body.
        left = Math.max(left,lo-.75);
        right = Math.min(right,hi+.75);
      }
      const width = right-left;
      if (width < 5 || length < width*1.15 || length > width*6 || n < .47*width*length) continue;
      const point = (a,b) => [a*cos+b*sin, a*sin-b*cos];
      const edges = { front: [], back: [], left: [], right: [] };
      if (type === 1) {
        // Use the outermost painted pixels, ignoring holes and filled lane markings.
        // The top view is oriented nose-up (cos > .7 in nearest).
        const topAt = new Int32Array(w).fill(h);
        const leftAt = new Int32Array(h).fill(w);
        const rightAt = new Int32Array(h).fill(-1);
        for (let j = 0; j < n; j++) {
          const i = queue[j];
          if (original[i] !== 1) continue;
          const x = i % w, y = Math.floor(i / w);
          topAt[x] = Math.min(topAt[x], y);
          leftAt[y] = Math.min(leftAt[y], x);
          rightAt[y] = Math.max(rightAt[y], x);
        }
        const band = Math.max(4, width * .18);
        for (let j = 0; j < n; j++) {
          const i = queue[j], x = i % w, y = Math.floor(i / w);
          if (original[i] !== 1 || !x || x === w-1 || !y || y === h-1) continue;
          const a = x*cos+y*sin, b = x*sin-y*cos;
          if (a < left || a > right) continue;
          if (y === topAt[x] && front-b <= band) edges.front.push([x,y]);
          if (x === leftAt[y] && a-left <= band) edges.left.push([x,y]);
          if (x === rightAt[y] && right-a <= band) edges.right.push([x,y]);
        }
      } else {
        // Use painted perimeter pixels, excluding the tips of the fitted box.
        const inset = Math.max(2, width * .1);
        const band = Math.max(2, width * .08);
        for (let j = 0; j < n; j++) {
          const i = queue[j], x = i % w, y = Math.floor(i / w);
          if (original[i] !== 2 || !x || x === w-1 || !y || y === h-1) continue;
          if (original[i-1] === 2 && original[i+1] === 2 &&
              original[i-w] === 2 && original[i+w] === 2) continue;
          const a = x*cos+y*sin, b = x*sin-y*cos;
          if (b-back <= band && Math.min(a-left,right-a) >= inset) edges.back.push([x,y]);
          if (Math.min(front-b,b-back) < inset) continue;
          if (a-left <= band) edges.left.push([x,y]);
          if (right-a <= band) edges.right.push([x,y]);
        }
      }
      boxes.push({ type, width, length, cos, sin, n, edges,
        corners: [point(left,front),point(right,front),point(right,back),point(left,back)] });
    }
    return boxes;
  }

  function nearest(image, mode) {
    const boxes = vehicles(image);
    const ego = boxes.filter(b => b.type === 1 && b.cos > .7 && b.length > b.width*1.6)
      .sort((a,b) => b.n-a.n)[0];
    if (!ego) return null;
    const [fl] = ego.corners;
    let best = null;
    for (const box of boxes) {
      if (box.type !== 2 || box.width < ego.width*.42 || box.width > ego.width*2) continue;
      // Compare longitudinal and lateral extents in the ego vehicle's frame.
      const xs = box.corners.map(([x,y]) => (x-fl[0])*ego.cos+(y-fl[1])*ego.sin);
      const ys = box.corners.map(([x,y]) => (x-fl[0])*ego.sin-(y-fl[1])*ego.cos);
      let edge,target;
      if (mode === 'front') {
        if (Math.min(...ys) <= 0 || Math.max(...xs) <= 0 || Math.min(...xs) >= ego.width) continue;
        [edge,target] = [ego.edges.front,box.edges.back];
      } else {
        if (Math.min(...ys) >= 0 || Math.max(...ys) <= -ego.length) continue;
        if (Math.min(...xs) > ego.width) [edge,target] = [ego.edges.right,box.edges.left];
        else if (Math.max(...xs) < 0) [edge,target] = [ego.edges.left,box.edges.right];
        else continue;
      }
      const [a,,c] = box.corners;
      const cx = (a[0]+c[0])/2, cy = (a[1]+c[1])/2;
      for (const q of target) {
        const center = (q[0]-cx)**2 + (q[1]-cy)**2;
        for (const p of edge) {
          const squared = (p[0]-q[0])**2 + (p[1]-q[1])**2;
          if (!best || squared < best.squared || (squared === best.squared && center < best.center)) {
            best = { squared, center, points:[p,q] };
          }
        }
      }
    }
    return best?.points || null;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { vehicles, nearest };
    return;
  }
  if (location.hostname !== '10.154.0.221' || window === window.top) return;
  const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
  function label(button) {
    return [button.getAttribute('aria-label'),button.title,button.parentElement?.getAttribute('aria-label'),
      button.getAttribute('data-mui-internal-clone-element') && button.textContent].filter(Boolean).join(' ');
  }
  function ruler() {
    return Array.from(document.querySelectorAll('button,[role=button]')).find(b =>
      b.getClientRects().length && /Measure distance|Cancel measuring|测距|测量距离|取消测量/i.test(label(b)));
  }
  const active = (button = ruler()) => !!button && /Cancel measuring|取消测量/i.test(label(button));
  async function waitForRuler(expected) {
    for (let i = 0; i < 25; i++) {
      await wait(40);
      const button = ruler();
      if (button && active(button) === expected) return button;
    }
    return null;
  }
  function readView(button, scratch, ctx) {
    const r = button.getBoundingClientRect();
    for (const canvas of document.querySelectorAll('canvas')) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 100 || r.left < rect.left || r.left > rect.right ||
          r.top < rect.top || r.top > rect.bottom) continue;
      scratch.width = Math.round(rect.width);
      scratch.height = Math.round(rect.height);
      try {
        ctx.drawImage(canvas,0,0,scratch.width,scratch.height);
        const image = ctx.getImageData(0,0,scratch.width,scratch.height);
        if (image.data.some((v,i) => i%4 !== 3 && v > 80)) return { image,rect,canvas };
      } catch { /* Continue with other layers. */ }
    }
    return null;
  }
  // Sample the ruler redraw before compositing clears WebGL's default buffer.
  // Only allocate a 2D copy for this measurement, never change viewer contexts.
  async function captureView() {
    const scratch = document.createElement('canvas');
    const ctx = scratch.getContext('2d',{willReadFrequently:true});
    if (!ctx) return null;
    try {
      return await new Promise(resolve => {
        let frame, attempts = 0;
        const timeout = setTimeout(() => {
          cancelAnimationFrame(frame);
          resolve(null);
        }, 400);
        function sample() {
          const button = ruler();
          const view = button && readView(button, scratch, ctx);
          if (view || ++attempts >= 6) {
            clearTimeout(timeout);
            resolve(view);
          } else {
            frame = requestAnimationFrame(sample);
          }
        }
        frame = requestAnimationFrame(sample);
      });
    } finally {
      scratch.width = 0;
    }
  }
  async function measure(mode) {
    let button = ruler();
    if (!button) return 'Không tìm thấy Measure distance trong khung 3D.';
    if (active(button)) {
      button.click();
      button = await waitForRuler(false);
      if (!button) return 'Chưa tắt được thước cũ. Hãy thử lại.';
    }
    if (/distance \(3D/i.test(label(button))) return 'Nhấp đúp thước để chuyển sang 2D.';
    button.click();
    const capture = captureView();
    button = await waitForRuler(true);
    if (!button) return 'Chưa bật được thước. Kiểm tra Measure distance trong khung 3D.';
    const view = await capture;
    const points = view && nearest(view.image,mode);
    async function cancelMeasurement(message) {
      button = ruler();
      if (active(button)) {
        button.click();
        await waitForRuler(false);
      }
      return {active:active(), message};
    }
    if (!points) return cancelMeasurement('Chưa nhận diện đủ xe.');
    const coords = points.map(([x,y]) => [
      Math.floor(view.rect.left + (x+.5)*view.rect.width/view.image.width),
      Math.floor(view.rect.top + (y+.5)*view.rect.height/view.image.height)
    ]);
    const targets = coords.map(([x,y]) => document.elementFromPoint(x,y));
    if (targets.some(el => el !== view.canvas)) return cancelMeasurement('Điểm đo bị che.');
    for (let i = 0; i < 2; i++) {
      if (!active()) return 'Hãy kiểm tra thước trong khung 3D.';
      const [clientX,clientY] = coords[i];
      const fire = (type,detail=0) => {
        const EventClass = type.startsWith('pointer') ? PointerEvent : MouseEvent;
        targets[i].dispatchEvent(new EventClass(type,{view:window,bubbles:true,cancelable:true,
          clientX,clientY,button:0,buttons:type.endsWith('down')?1:0,detail,pointerId:1,pointerType:'mouse',isPrimary:true}));
      };
      fire('pointermove'); fire('mousemove');
      await wait(50);
      for (let j=1;j<=i+1;j++) {
        fire('pointerdown'); fire('mousedown'); fire('pointerup'); fire('mouseup'); fire('click',j);
      }
      if (i) fire('dblclick',2);
      await wait(60);
    }
    return {active:active(), message:''};
  }
  let monitor;
  window.addEventListener('message', async e => {
    if (e.source !== window.top || !/^https?:\/\/10\.154\.0\.145(?::\d+)?$/.test(e.origin) ||
        e.data?.type !== 'DA_MEASURE' || !['front','side'].includes(e.data.mode) || !e.ports[0]) return;
    clearInterval(monitor);
    const port = e.ports[0];
    try {
      const result = document.querySelector('button[aria-label="Pause"]')
        ? 'Tạm dừng video trước khi đo.' : await measure(e.data.mode);
      port.postMessage(typeof result === 'string' ? {message:result, active:false} : result);
      if (result.active) {
        monitor = setInterval(() => {
          if (active()) return;
          clearInterval(monitor);
          port.postMessage({message: '', active: false});
          port.close();
        }, 400);
      }
    } catch {
      port.postMessage({message:'Không thể đo. Kiểm tra khung 3D và thử lại.', active:false});
    }
  });
})();
