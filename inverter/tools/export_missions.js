// Export EV mission profiles from the browser simulator (../index.html) to CSV, for the inverter tool.
// Runs the Tesla Model 3 RWD (as modelled there) through chosen runs and records, every 10 ms:
//   t [s], v [m/s], ax [m/s^2], grade [-], wheel_force [N] (tractive force at the tyres from the motor; negative = regen),
//   motor_rpm, throttle, brake (pedal 0-1), elevation [m]
// Usage: node tools/export_missions.js   (needs Playwright with Chromium)
const path = require('path'), fs = require('fs');
const { chromium } = require('playwright');
const APP = 'file://' + path.resolve(__dirname, '../../index.html');
const OUT = path.resolve(__dirname, '../missions');
const RUNS = [
  ['okayama_lap_model3', 'okayama', 0, 'Okayama International Circuit, flying lap (model driver, ~90 % grip)'],
  ['okayama_lap_limit_model3', 'okayama', 6, 'Okayama, on-the-limit lap (~100 % grip)'],
  ['kuragari_attack_model3', 'kuragari', 0, 'Kuragari pass (Route 308), standing start to the top, full attack, up to 30 % grade'],
  ['kuragari_normal_model3', 'kuragari', 1, 'Kuragari pass, everyday pace (30 km/h cap)'],
  ['launch_0_100_model3', 'ev', 0, '0-100 km/h launch, full throttle, 10 s'],
];
(async () => {
  const b = await chromium.launch(); const p = await b.newPage();
  await p.goto(APP); await p.waitForTimeout(800);
  await p.click('.carsel button[data-car="model3"]'); await p.waitForTimeout(300);
  for (const [name, chId, vi, desc] of RUNS) {
    const rows = await p.evaluate(([chId, vi]) => {
      const S = window.__sim, car = S.car, ci = S.CHAPTERS.findIndex(c => c.id === chId);
      S.run.ch = ci; S.run.vi = vi; S.run.v = S.CHAPTERS[ci].variants[vi]; S.resetRun();
      const trk = S.TRACKS[S.run.v.track || 'okayama'];
      const out = []; let next = 0;
      while (!S.run.done) {
        S.simStep();
        if (S.run.t + 1e-9 >= next) {
          const i = car.idx, sp = Math.hypot(car.vx, car.vy);
          out.push([S.run.t, sp, car.ax, trk.GR ? trk.GR[i] : 0, car.fDrive || 0, car.rpm, car.thr, car.reverse ? 0 : car.brk, trk.ZZ ? trk.ZZ[i] : 0]);
          next += 0.01;
        }
      }
      return out;
    }, [chId, vi]);
    const head = `# ${desc}\n# source: browser simulator (index.html), Tesla Model 3 RWD as modelled there (estimated parameters)\n# columns: t [s], v [m/s], ax [m/s^2], grade [-], wheel_force [N], motor_rpm, throttle, brake, elevation [m]\nt,v,ax,grade,wheel_force,motor_rpm,throttle,brake,elevation\n`;
    fs.writeFileSync(path.join(OUT, name + '.csv'), head + rows.map(r => r.map(x => (+x).toFixed(5)).join(',')).join('\n') + '\n');
    console.log(name, rows.length, 'rows,', rows[rows.length - 1][0].toFixed(1), 's');
  }
  await b.close();
})();
