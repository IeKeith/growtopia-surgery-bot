/* The bot's decision maker. Runs offline under Node and talks JSON lines on stdin/stdout.
 * It keeps a set of possible patients (diagnosis x extra condition), moves each one through app/engine.js after
 * every move, pulls the hidden numbers back to what the screen shows, and ranks the usable tools with app/solver.js.
 *   {cmd:'start', obs}            -> {ok, possible:[...]}
 *   {cmd:'move', tool, obs}       -> {ok, notes:[...]}      the game has answered the move
 *   {cmd:'choose', buttons:[..]}  -> {tool, win, ranked:[{tool,win,pFail}], ms}
 */
'use strict';
const path = require('path');
const S = require(path.join(__dirname, '..', 'app', 'engine.js'));
const V = require(path.join(__dirname, '..', 'app', 'solver.js'));
const R = S.RULES;
const rng = S.mulberry32((Date.now() ^ 0x5bd1e995) | 0);

let cands = [], prevObs = null, history = [], doubleHints = 0;
const bleedKey = (t) => (!t ? '' : /slowly/.test(t) ? 'slowly' : /very/.test(t) ? 'very quickly' : 'losing blood');
const feverKey = (t) => (!t ? '' : /slowly/.test(t) ? 'slowly rising' : /rapidly/.test(t) ? 'rapidly' : 'climbing');
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function shown(s) {
  const L = S.labels(s);
  return { pulse: L.pulse, status: L.status, temp: s.temp, site: L.site, vis: L.visKey, inc: s.inc,
    bleed: bleedKey(L.bleed), fever: feverKey(L.fever) };
}

function start(obs, pool) {
  const keys = Object.keys(S.DIAGNOSES).filter((k) => !pool || pool.includes(S.DIAGNOSES[k].cat));
  const score = (k) => {
    const m = shown(S.newPatient(k, 'none'));
    let bad = 0;
    for (const f of ['pulse', 'site', 'vis', 'bleed', 'fever']) if (obs[f] != null && obs[f] !== '?' && m[f] !== obs[f]) bad++;
    if (obs.temp != null && Math.abs(m.temp - obs.temp) > 0.011) bad += 2;
    if (obs.awakeBlue != null && obs.awakeBlue !== S.DIAGNOSES[k].nofix) bad++;
    return bad;
  };
  // the game names a nose job on the first screen, so a fresh patient shown as "not been diagnosed" is not one
  const pool0 = obs.diag && S.DIAGNOSES[obs.diag] ? [obs.diag] : keys.filter((k) => !(obs.undiagnosed === true && S.DIAGNOSES[k].noUS));
  const scored = pool0.map((k) => [k, score(k)]);
  const best = Math.min(...scored.map((x) => x[1]));
  cands = [];
  for (const [k, sc] of scored) {
    if (sc > best) continue;
    for (const c of Object.keys(S.CONDITIONS)) {
      if (obs.cond && S.CONDITIONS[obs.cond] && c !== obs.cond) continue;
      const p = S.newPatient(k, c);
      if (!obs.start) {                                     // joined part-way: a patient with cuts or a stopped heart is asleep
        if (obs.status !== 'Awake' && (obs.inc > 0 || obs.status === 'Heart stopped!')) p.sleep = 4;
        if (obs.diag) p.us = true;
      }
      cands.push({ s: p, w: S.COND_PRIOR[c] });
    }
  }
  prevObs = obs; history = []; doubleHints = 0; R.failMult = 1;
  for (const c of cands) sync(c, obs, null, []);
  if (!obs.start) {
    // joined part-way: the dirt is only known to its band, so take the middle of it, not the bottom edge. The difference
    // decides whether a failed Defibrillator leaves a second try (lost a patient on 6 December 2026 by assuming 5.5).
    for (const c of cands) {
      if (obs.vis === 'hard') c.s.mess = (R.hardDirt + R.blindDirt) / 2;
      else if (obs.vis === 'blind') c.s.mess = R.blindDirt + 2;
    }
  }
  normalise();
  return { ok: true, mismatch: best, possible: [...new Set(cands.map((c) => c.s.d.key))] };
}

function normalise() {
  cands = cands.filter((c) => !c.s.end || cands.every((x) => x.s.end));
  let t = cands.reduce((a, c) => a + c.w, 0);
  if (!(t > 0)) { for (const c of cands) c.w = 1; t = cands.length; }
  for (const c of cands) c.w /= t;
  cands.sort((a, b) => b.w - a.w);
  // drop the hopeless ones so the solver spends its samples on live candidates
  const keep = cands.filter((c) => c.w > 0.004);
  if (keep.length) { cands = keep; t = cands.reduce((a, c) => a + c.w, 0); for (const c of cands) c.w /= t; }
}

/* Pull one candidate's hidden numbers to the readout. Every disagreement costs the candidate weight. */
function sync(c, o, tool, notes) {
  const s = c.s;
  let pen = 1;
  const miss = (what, f) => { pen *= f; if (c === cands[0]) notes.push(what); };
  if (s.end && o) { s.end = null; s.endText = ''; miss('model thought the surgery was over', 0.3); }
  // counts on screen
  if (o.inc != null && o.inc !== s.inc) { miss(`cuts: game ${o.inc}, model ${s.inc}`, 0.3); s.inc = o.inc; }
  if (s.us && o.bonesShown != null) {
    const b = o.bonesShown ? o.broken : 0, sh = o.bonesShown ? o.shattered : 0;
    if (b !== s.broken || sh !== s.shattered) { miss(`bones: game ${b}/${sh}, model ${s.broken}/${s.shattered}`, 0.2); s.broken = b; s.shattered = sh; }
  }
  // temperature: the game prints it exactly
  if (o.temp != null && Math.abs(o.temp - s.temp) > 0.011) {
    miss(`temp: game ${o.temp}, model ${s.temp}`, 0.25);
    s.fever = Math.round((s.fever + (o.temp - s.temp)) / R.feverUnit) * R.feverUnit;
    s.temp = o.temp;
  }
  const fr = Math.round(s.fever / R.feverUnit);
  const band = { '': [-1e9, 4], 'slowly rising': [5, 9], climbing: [10, 19], rapidly: [20, 1e9] }[o.fever];
  // The label can only push the rate up. The temperature is printed exactly every move, so the model's rate is rarely
  // wrong, while the label is sometimes half hidden by a chat bubble ("climbing rapidly!" read as "climbing" on a bird
  // flu, 6 December 2026: the rate was cut from 25 to 19 and the next temperature came out 0.36 too low).
  if (band && fr < band[0]) { miss(`fever label: game "${o.fever}", model rate ${fr}`, 0.5); s.fever = band[0] * R.feverUnit; }
  else if (band && fr > band[1] && c === cands[0]) notes.push(`fever label "${o.fever}" is below the model's rate ${fr}: kept the rate`);
  // status
  const co = s.cond === 'hyper' ? 1 : 2;
  if (o.status === 'Heart stopped!') { if (s.heart === 0) { s.heart = 1; miss('heart stop the model did not have', 0.6); } }
  else if (o.status && o.status !== '?') {
    if (s.heart > 0) { s.heart = 0; miss('model still had the heart stopped', 0.6); }
    if (o.status === 'Awake') { if (s.sleep !== 0) { miss(`awake, model sleep ${s.sleep}`, 0.35); s.sleep = 0; } }
    else if (o.status === 'Coming to') { if (s.sleep < 1 || s.sleep > co) { miss(`coming to, model sleep ${s.sleep}`, 0.35); s.sleep = co; } }
    else if (o.status === 'Unconscious') { if (s.sleep <= co || s.sleep >= 14) { miss(`unconscious, model sleep ${s.sleep}`, 0.35); s.sleep = clamp(s.sleep, co + 1, 13); } }
    else if (o.status === 'Near coma') { if (s.sleep < 14) { miss('near coma', 0.5); s.sleep = 14; } }
  }
  // view -> dirt band
  if (o.vis === 'clear' && S.hardToSee(s)) { miss('view clear, model dirtier', 0.8); s.mess = R.hardDirt - 0.5; }
  else if (o.vis === 'hard' && !S.hardToSee(s)) { miss('view hard, model cleaner', 0.8); s.mess = R.hardDirt + 0.5; }
  else if (o.vis === 'hard' && S.blind(s)) { miss('view hard, model blind', 0.8); s.mess = R.blindDirt - 0.5; }
  else if (o.vis === 'blind' && !S.blind(s)) { miss('view blind, model not', 0.8); s.mess = R.blindDirt + 0.5; }
  // bleeding label -> bleeding band
  if (o.bleed != null) {
    const bb = { '': [0, R.bleedSlow - 0.05], slowly: [R.bleedSlow, R.bleedLosing - 0.05], 'losing blood': [R.bleedLosing, R.bleedFast - 0.05], 'very quickly': [R.bleedFast, 99] }[o.bleed];
    if (bb && (s.bleed < bb[0] - 1e-9 || s.bleed > bb[1] + 1e-9)) { miss(`bleeding: game "${o.bleed}", model ${s.bleed.toFixed(2)}`, 0.7); s.bleed = clamp(s.bleed, bb[0], bb[1]); }
  }
  // site label -> cleanliness band
  const sb = { Clean: [1, 99], 'Not sanitized': [-4.9, 0.99], Unclean: [-9.99, -5], Unsanitary: [-99, -10] }[o.site];
  if (sb && (s.site < sb[0] || s.site > sb[1])) { miss(`site: game ${o.site}, model ${s.site.toFixed(1)}`, 0.7); s.site = clamp(s.site, sb[0], sb[1]); }
  // pulse label -> pulse band
  const pb = { Strong: [R.pulseStrong, 99], Steady: [R.pulseSteady, R.pulseStrong - 0.01], Weak: [R.pulseWeak, R.pulseSteady - 0.01], 'Extremely weak': [1, R.pulseWeak - 0.01] }[o.pulse];
  if (pb && (s.pulse < pb[0] || s.pulse > pb[1])) { miss(`pulse: game ${o.pulse}, model ${s.pulse.toFixed(1)}`, 0.8); s.pulse = clamp(s.pulse, pb[0], pb[1]); }
  // the tray itself says what has been done
  if (o.buttons) {
    const has = (t) => o.buttons.includes(t);
    if (o.vis !== 'blind' && o.buttons.length > 1) {
      if (has('antibiotics') !== s.lab) { miss('antibiotics button', 0.5); s.lab = has('antibiotics'); }
      if (has('ultrasound') === s.us) { miss('ultrasound button', 0.5); s.us = !has('ultrasound'); }
      if (has('fixit') && !S.canFix(s)) { miss('Fix it is on screen', 0.15); s.us = s.us || !s.d.noUS; s.fixable = true; if (s.d.nofix) s.fixed = false; }
      if (!has('fixit') && S.canFix(s)) { miss('no Fix it on screen', 0.15); s.fixable = false; if (s.inc >= S.needed(s)) s.fixed = true; }
    }
  }
  c.w *= pen;
}

function move(tool, obs) {
  const notes = [];
  const failed = !!(obs.failed || obs.fail);
  if (failed && obs.fail && R.failMult === 1) doubled(tool, obs, notes);
  for (const c of cands) {
    const s = c.s;
    if (S.blind(s) && tool !== 'sponge') s.mess = R.blindDirt - 0.01;            // the game let the tool through
    if (failed && obs.fail && tool !== 'sponge') {                              // the percentage pins the hidden dirt
      const k = Math.round(obs.fail / 100 / R.failMult / R.dirtFail) - Math.round(R.baseFail / R.dirtFail);
      if (k >= 0 && Math.floor(s.mess + 1e-9) !== k) s.mess = k + 0.5;
    }
    if (tool === 'antibiotics' && !s.lab) s.lab = true;
    if (tool === 'fixit' && !S.canFix(s)) { s.us = s.us || !s.d.noUS; s.fixable = true; s.fixed = false; c.w *= 0.15; }
    if (tool === 'scalpel' && s.sleep === 0) s.sleep = 1;                       // the game did not end, so the patient was asleep
    S.step(s, tool, { fail: failed, heart: !!obs.heartStoppedNow, ev: 'none' });
  }
  // a diagnosis or condition read off the screen removes everything else
  if (obs.diag && cands.some((c) => c.s.d.key === obs.diag)) cands = cands.filter((c) => c.s.d.key === obs.diag);
  else if (obs.diag && S.DIAGNOSES[obs.diag]) {                                 // not among the candidates: rebuild from history
    notes.push('diagnosis on screen was not a candidate: ' + obs.diag);
    const fresh = [];
    for (const ck of Object.keys(S.CONDITIONS)) {
      const s = S.newPatient(obs.diag, ck);
      for (const h of history) S.step(s, h.tool, { fail: h.fail, heart: h.heart, ev: 'none' });
      S.step(s, tool, { fail: failed, heart: !!obs.heartStoppedNow, ev: 'none' });
      fresh.push({ s, w: S.COND_PRIOR[ck] });
    }
    cands = fresh;
  }
  if (obs.cond && cands.some((c) => c.s.cond === obs.cond)) cands = cands.filter((c) => c.s.cond === obs.cond);
  else if (obs.condKnown && cands.some((c) => c.s.cond === 'none')) cands = cands.filter((c) => c.s.cond === 'none');
  history.push({ tool, fail: failed, heart: !!obs.heartStoppedNow });
  for (const c of cands) sync(c, obs, tool, notes);
  normalise();
  prevObs = obs;
  return { ok: true, notes, lead: describe() };
}

/* In one live surgery (6 December 2026, a filthy herniated disc) every skill fail showed exactly twice the usual
 * chance: 4% on a spotless view, then 8% twice on a clear one. The clips never show it and the cause is unknown, so it
 * is learned per surgery: a percentage the view on screen cannot give, but half of it can, switches the whole model to
 * doubled fail chances until the next patient. */
function doubled(tool, obs, notes) {
  const base = Math.round(R.baseFail * 100), half = obs.fail / 2, lead = cands[0].s;
  let sure = false;
  if (tool === 'sponge') sure = obs.fail === 2 * base;
  else if (obs.fail % 2 === 0) {
    const vis = prevObs && prevObs.vis;
    const band = vis === 'clear' ? [base, base + R.hardDirt - 1] : vis === 'hard' ? [base + R.hardDirt, base + R.blindDirt - 1] : null;
    if (band && obs.fail > band[1] + 1 && half >= band[0] && half <= band[1]) sure = true;
    else if (obs.fail === 2 * (base + Math.floor(lead.mess + 1e-9)) && ++doubleHints >= 2) sure = true;
  }
  if (sure) { R.failMult = 2; notes.push(`skill fail ${obs.fail}% is double what this view allows: fail chances doubled for this surgery`); }
}

function describe() {
  const s = cands[0].s;
  return { diag: s.d.key, cond: s.cond, w: +cands[0].w.toFixed(3), n: cands.length, possible: [...new Set(cands.map((c) => c.s.d.key))],
    dirt: +s.mess.toFixed(2), bleed: +s.bleed.toFixed(2), sleep: s.sleep, heart: s.heart, pulse: +s.pulse.toFixed(1),
    fever: +s.fever.toFixed(2), site: +s.site.toFixed(1), fixed: s.fixed, canFix: S.canFix(s), us: s.us, lab: s.lab, failMult: R.failMult };
}

function choose(buttons, opts) {
  opts = opts || {};
  const t0 = Date.now();
  const lead = cands[0].s;
  const awake = prevObs && prevObs.status === 'Awake';
  let tools = V.candidates(lead);
  if (buttons && buttons.length) tools = tools.filter((t) => buttons.includes(t));
  if (awake) tools = tools.filter((t) => t !== 'scalpel');
  // a top-up only near the end of the sleep: the coma limit (15) comes from fan simulators, not from the clips. Live,
  // doses with 3 moves of sleep left (9 times) and 4 left (3 times) were survived (bot runs to 7 December 2026); 5 is untried
  if (lead.sleep > (lead.cond === 'hyper' ? 2 : 4) && tools.length > 1) tools = tools.filter((t) => t !== 'anesthetic');
  if (!tools.length && buttons) tools = buttons.filter((t) => !(t === 'scalpel' && (awake || lead.sleep === 0)));
  if (!tools.length) return { tool: null, why: 'no usable tool', ms: Date.now() - t0 };
  if (tools.length === 1) return { tool: tools[0], win: null, ranked: [{ tool: tools[0] }], why: 'only choice', ms: Date.now() - t0 };
  if (lead.heart > 0 && tools.includes('defib')) {
    // stopped heart: exact arithmetic, never the sampled ranking (a 1-2 point sampling error decided these before)
    const h = lead.heart === 1 && tools.includes('sponge') ? V.heartChoice(cands) : null;
    if (!h) return { tool: 'defib', win: null, ranked: [{ tool: 'defib' }], why: lead.heart === 1 ? 'stopped heart: no Sponge on offer, so Defibrillator' : 'stopped heart: last try', ms: Date.now() - t0 };
    const row = (t, lose) => ({ tool: t, win: +(1 - lose).toFixed(4), pFail: +S.failChance(lead, t).toFixed(3) });
    const ranked = [row('defib', h.loseDefib), row('sponge', h.loseSponge)];
    if (h.tool === 'sponge') ranked.reverse();
    return { tool: h.tool, win: ranked[0].win, ranked, why: 'stopped heart: chance of restarting it in time', ms: Date.now() - t0 };
  }
  const must = V.feverMust(lead);
  if (must && tools.includes(must)) return { tool: must, win: null, ranked: [{ tool: must }], why: 'fever cannot wait: one failed dose would bring it within 1 degree of 110', ms: Date.now() - t0 };
  const res = V.evaluate(cands, { rng, rollouts: opts.rollouts || 300, refine: opts.refine == null ? 2 : opts.refine, tools });
  return { tool: res[0].tool, win: +res[0].win.toFixed(4),
    ranked: res.map((r) => ({ tool: r.tool, win: +r.win.toFixed(4), pFail: +r.pFail.toFixed(3), tied: r.tied })),
    habit: V.basePolicy(lead), ms: Date.now() - t0 };
}

/* Temperatures the candidates expect after this move, so a misread number can be caught before it is believed. */
function peek(tool, failed, heart) {
  const out = new Set(), incs = new Set();
  for (const c of cands) {
    const s = S.clone(c.s);
    if (S.blind(s) && tool !== 'sponge') s.mess = R.blindDirt - 0.01;
    if (tool === 'antibiotics') s.lab = true;
    if (tool === 'scalpel' && s.sleep === 0) s.sleep = 1;
    S.step(s, tool, { fail: !!failed, heart: !!heart, ev: 'none' });
    out.add(s.temp);
    incs.add(s.inc);
  }
  return { temps: [...out], incs: [...incs] };
}

module.exports = { start, move, choose, describe, peek, S, V };

if (require.main === module) {
  const rl = require('readline').createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    let out;
    try {
      const m = JSON.parse(line);
      if (m.cmd === 'start') out = start(m.obs, m.pool || ['standard']);
      else if (m.cmd === 'move') out = move(m.tool, m.obs);
      else if (m.cmd === 'choose') out = choose(m.buttons, m);
      else if (m.cmd === 'describe') out = describe();
      else if (m.cmd === 'peek') out = peek(m.tool, m.failed, m.heart);
      else out = { error: 'unknown cmd' };
    } catch (e) { out = { error: String(e && e.stack || e) }; }
    process.stdout.write(JSON.stringify(out) + '\n');
  });
}
