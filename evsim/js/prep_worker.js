// 走らせる前の計算を、画面を止めずに別スレッドで行う（2026-12-23）。仕事の中身は prep_jobs.js
import { doJob } from './prep_jobs.js';
onmessage = e => { const { id, job } = e.data, t0 = performance.now(); try { postMessage({ id, out: doJob(job), ms: performance.now() - t0 }); } catch (err) { postMessage({ id, err: String(err?.message || err) }); } };
postMessage({ ready: 1 });
