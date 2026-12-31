(() => {
  // The viewer buffers future frames. Match the playback clock, never arrival time.
  const samples = new Map();
  window.addEventListener('message', event => {
    if (event.source !== window || event.data?.source !== 'DA_JOB_EXT') return;
    const {type, payload} = event.data;
    if (type !== 'WS_VEHICLE' || !Array.isArray(payload?.samples)) return;
    for (const s of payload.samples.slice(0,4096)) {
      if (!Number.isSafeInteger(s?.t)) continue;
      const old = samples.get(s.t) || {};
      for (const key of ['speed','map','accel']) {
        if (Number.isFinite(s[key])) old[key] = s[key];
      }
      if (typeof s.nav === 'string') old.nav = s.nav.slice(0,100);
      if (typeof s.accActive === 'boolean' && Number.isInteger(s.dnp)) {
        old.control = {acc:s.accActive,dnp:s.dnp};
      }
      if (Number.isInteger(s.behavior)) old.behavior = s.behavior;
      samples.set(s.t,old);
      if (samples.size > 8192) samples.delete(samples.keys().next().value);
    }
  });

  globalThis.__daReadVehicle = time => {
    const metrics = {};
    if (!Number.isFinite(time)) return metrics;
    let control, behavior, nav;
    for (let lag = 0; lag <= 150; lag++) {
      const sample = samples.get(time - lag);
      if (!sample) continue;
      for (const key of ['speed','map','accel']) {
        if (metrics[key] == null && sample[key] != null) metrics[key] = sample[key];
      }
      control ??= sample.control;
      behavior ??= sample.behavior;
      nav ??= sample.nav;
    }
    if (control || behavior != null) {
      const noa = control?.dnp === 6;
      const subtype = noa && ({5:'HNOA',6:'CNOA'}[behavior]);
      metrics.driveMode = subtype || (control?.acc ? 'ACC' : control?.dnp === 4 ? 'ICC' : noa ? 'NOA' : 'Manual');
      metrics.autoDrive = metrics.driveMode !== 'Manual';
    }
    if (nav !== undefined) {
      metrics.navigationKnown = true;
      metrics.navigationLost = nav === '';
      metrics.navSample = nav;
    }
    return metrics;
  };
})();
