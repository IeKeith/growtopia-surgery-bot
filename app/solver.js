/* Surgery solver: for every usable tool, estimate P(surgery succeeds | use this tool now, then play well).
 * Method: Monte Carlo rollouts. The first move is forced to each candidate tool with its skill-fail branch
 * weighted exactly; the remaining moves follow a rule-based base policy. Picking the best first move is a
 * one-step policy improvement over that base policy (the classic "rollout algorithm").
 * Hidden information (diagnosis before Ultrasound, extra condition) is handled by sampling from the set of
 * patients consistent with what has been seen so far. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.Solver = factory(root.Surgery);
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const DEFAULT_PARAMS = { transfuseAt: 10, spongeAt: 3, antisepticTurns: 7, labTurns: 9, clampAt: 3, topUpAt: 5, feverLook: 5, feverMargin: 3,
    // Tuned 7 December 2026 after two lost brain tumours (simulated win rate over all conditions 80.8% -> 91.8%, nothing worse):
    // doseAt / doseAtDirty: top up the Anesthetic with this much sleep left (dirty = the view gains 3 or more a move). A heart
    //   stop eats sleep while only the Defibrillator or the Sponge can be used, so 1 and 2 let patients wake with cuts open.
    //   Live, top-ups at 3 and 4 were survived; 5 is untried.
    // fixLate: Fix it! waits until this many cuts are left open (it stays on offer; pressed live 34 times after stitching).
    // prepBoth: before a long operation, Antiseptic as well as the Lab Kit while the patient is still awake.
    doseAt: 3, doseAtDirty: 4, fixLate: 1, prepBoth: 1, spongeHard: 1 };

  /* Rule-based policy, written for the rules measured from the clips. Uses only what the surgeon can know
   * (no peeking at an undiagnosed patient). */
  function basePolicy(s, P) {
    P = P || DEFAULT_PARAMS;
    const R = S.RULES, d = s.d;
    const A = (t) => S.available(s, t);
    if (S.blind(s)) return 'sponge';
    // dirt added per move, and the dirt left right after a Sponge
    const grow = Math.max(0, s.bleed) + s.inc, drain = S.pulseDrain(s), afterSponge = s.mess * R.spongeKeep + grow;
    if (s.heart > 0) {
      // The heart must restart within 2 moves. If this move leaves the view blind there is only one Defibrillator try
      // either way, so take it on the cleaner view: Sponge first when that makes the single try safer.
      if (s.heart === 1 && s.mess + grow >= R.blindDirt && afterSponge < R.blindDirt) {
        const c = S.clone(s); c.mess = afterSponge;
        const pSp = S.failChance(s, 'sponge');
        if (pSp + (1 - pSp) * S.failChance(c, 'defib') < S.failChance(s, 'defib')) return 'sponge';
      }
      return 'defib';
    }
    // a nose job is named on the first screen and the Ultrasound only finds "self-esteem issues": nothing to scan for
    const known = s.us || d.noUS || (s.lab && d.flu) || S.canFix(s);
    const canTransfuse = s.pulse < R.pulseCap - 1;
    // forced moves (the Sponge on a blind view, the Defibrillator) can come before the next free one: keep 2 moves in hand
    if (canTransfuse && s.pulse <= 2 * drain + 1) return 'transfusion';

    const need = S.needed(s);
    const wantFix = known && !s.fixed && !d.nofix;
    const cutsLeft = wantFix && !S.canFix(s) ? Math.max(0, need - s.inc) : 0;
    const pins = s.us && s.shattered > 0;
    const pinNeedsCut = pins && S.effInc(s) < 1;
    const toughSplint = R.toughSplint && s.us && s.cond === 'tough' && s.broken > 0 && s.inc < 2 && s.shattered > 0;
    const mustCut = cutsLeft > 0 || pinNeedsCut || toughSplint;
    const hyper = s.cond === 'hyper';
    // no credit for the move's own tick: the coma limit comes from fan simulators, so stay a move inside it
    const safeDose = s.sleep + (hyper ? R.anesthetic / 2 : R.anesthetic) <= (hyper ? 8 : R.comaLimit);
    // moves that still have to happen with the patient asleep (cuts, fix, pins, closing)
    const openLeft = 2 * cutsLeft + (wantFix ? 1 : 0) + (pins ? s.shattered : 0) + s.inc;

    // awake with a cut open: the patient flails unless this move is a working Anesthetic or the Stitches that close the last cut
    if (s.inc > 0 && s.sleep === 0) return s.inc === 1 && !mustCut && !wantFix && !pins ? 'stitches' : 'anesthetic';
    if (s.inc > 0 && s.sleep <= (grow >= 3 ? P.doseAtDirty : P.doseAt) && safeDose && openLeft > s.sleep) return 'anesthetic';
    if (canTransfuse && s.pulse <= Math.max(P.transfuseAt, drain * 3 + 2)) return 'transfusion';

    // fever. Antibiotics take 1.8 a move off the rate and 1.2 off the temperature whenever they are given, and a falling
    // rate halves away, so an early dose on a low fever is wasted. Treat it (a) when the next few moves would bring it
    // near 110, or (b) before the first cut, awake and free of heart-stop risk, when it would not last through the work.
    // A slow fever is cheapest at the end. An Unsanitary site adds 0.06 to the rate every move.
    const unsan = S.siteLabel(s.site) === 'Unsanitary' ? R.unsanitaryRate * R.feverUnit : 0;
    const proj = (n) => s.temp + n * s.fever + unsan * n * (n + 1) / 2;
    const workLeft = mustCut ? 2 * Math.max(cutsLeft, 1) + (pins ? s.shattered : 0) + 2 : 0;
    const rising = s.fever > 0 || unsan > 0;
    if (rising && proj(P.feverLook) > R.deathTemp - P.feverMargin) return s.lab ? 'antibiotics' : 'labkit';
    if (rising && s.inc === 0 && workLeft > 0 && proj(Math.ceil(workLeft * 1.5) + 2) > R.deathTemp - 3) return s.lab ? 'antibiotics' : 'labkit';

    // never be blind while the heart can stop: a stop in a blind window leaves one Defibrillator try, not two.
    // On a "hard to see" view tools fail at 7-11%, so Sponge when that buys at least two clear moves.
    // (With 5 or more cuts open the view goes blind every other move whatever you do.)
    if (s.sleep > 0 && ((s.mess + grow >= R.blindDirt && afterSponge + grow < R.blindDirt) ||
      (P.spongeHard && S.hardToSee(s) && afterSponge + grow < R.hardDirt))) return 'sponge';
    // Fix it! stays on offer once it has appeared (RULES.fixSticky): with fixLate it waits until the cuts are down to
    // that many, so fewer moves are spent with every cut open
    if (s.inc > 0 && A('fixit') && !(P.fixLate && S.RULES.fixSticky && s.cond !== 'tough' && s.inc > P.fixLate)) return 'fixit';
    // sedation: top up early while few incisions are open, or at the last moment
    if ((s.inc > 0 || mustCut) && s.sleep > 0 && safeDose && openLeft > s.sleep &&
      (s.sleep <= P.doseAt || (s.sleep <= P.topUpAt && grow <= 2 && openLeft > s.sleep + 3))) return 'anesthetic';

    // bleeding with nothing open: bandage first. Closing the last cut does not stop the bleeding, and every point of
    // bleeding costs pulse, dirties the view and the site on every move.
    if (s.inc === 0 && S.bleeding(s)) return 'stitches';

    if (!known) {
      if (!s.us) return 'ultrasound';
      if (!s.lab) return 'labkit';
    }

    // heavy bleeding while cuts must stay open: clamp it (while closing, each Stitches takes 1 off anyway)
    if (s.inc > 0 && (mustCut || wantFix || pins) && s.bleed >= P.clampAt && A('clamp')) return 'clamp';

    if (mustCut) {
      if (s.inc === 0 && s.sleep === 0) { // prepare while awake: no heart-stop risk yet
        const openTurns = 2 * Math.max(cutsLeft, 1) + s.shattered + 1;
        if (s.pulse <= R.pulseCap - R.transfusion) return 'transfusion'; // a full Transfusion fits
        if (s.mess >= P.spongeAt) return 'sponge';
        if (s.fever >= 0 && s.cond !== 'filthy') {
          if (openTurns >= P.labTurns) { if (!s.lab) return 'labkit'; if (P.prepBoth && s.site < 1) return 'antiseptic'; }
          else if (openTurns >= P.antisepticTurns && s.site < 1) return 'antiseptic';
        }
      }
      if (s.sleep === 0) return 'anesthetic';
      return 'scalpel';
    }

    if (s.inc > 0) {
      if (pins) {
        if (S.effInc(s) > 1) return 'stitches'; // pins need only one working incision: close the rest first
        if (A('pins')) return 'pins';
      }
      return 'stitches';
    }

    if (A('fixit')) return 'fixit';
    if (s.broken > 0 && A('splint')) return 'splint';
    if (s.temp > R.winTemp) return s.lab ? 'antibiotics' : 'labkit';
    if (!s.us && !d.noUS) return 'ultrasound';
    if (s.mess >= 1) return 'sponge';
    return 'stitches';
  }

  /* Tools worth considering: usable and not a guaranteed waste or instant loss. */
  function candidates(s) {
    const R = S.RULES, out = [];
    const hyper = s.cond === 'hyper';
    for (const t of S.TOOLS) {
      if (!S.available(s, t)) continue;
      if (t === 'ultrasound' && s.d.noUS) continue;          // a nose job: the scan finds nothing
      if (t === 'scalpel' && s.sleep === 0) continue;
      if (t === 'sponge' && s.mess === 0) continue;
      if (t === 'stitches' && s.inc === 0 && !S.bleeding(s)) continue;
      if (t === 'splint' && s.broken === 0) continue;
      if (t === 'pins' && s.shattered === 0) continue;
      if (t === 'clamp' && !S.bleeding(s)) continue;
      if (t === 'antibiotics' && s.temp <= 98.6) continue;
      if (t === 'transfusion' && s.pulse >= R.pulseCap - 1) continue; // a Transfusion cannot lift the pulse past the cap
      if (t === 'antiseptic' && S.siteLabel(s.site) === 'Clean') continue; // already Clean: another one changes nothing
      if (t === 'anesthetic' && s.sleep + (hyper ? 5 : 10) > (hyper ? 8 : R.comaLimit)) continue;
      out.push(t);
    }
    return out;
  }

  /* Fever treatment that cannot wait. Returns 'labkit' / 'antibiotics' when one more move spent on anything else would
   * put a single failed dose within 1 degree of 110, else null. The rollouts rate a delay by the modelled odds alone,
   * but the fail chance is not always what the model thinks (see doubled() in bot/brain.js), so this is a hard floor
   * under the ranking. On an appendicitis start it still allows Antiseptic first (worth +0.6 points in simulation) and
   * then forces Lab Kit: the fever peaks at 107.0 instead of the 108.2 the bot reached live on 6 December 2026. */
  function feverMust(s) {
    const R = S.RULES, U = R.feverUnit;
    if (s.heart > 0 || S.blind(s) || s.temp <= R.winTemp) return null;
    const unsan = S.siteLabel(s.site) === 'Unsanitary' ? R.unsanitaryRate : 0;
    let rate = Math.round(s.fever / U), tu = Math.round((s.temp - 98.6) / U);
    if (rate <= 0 && unsan <= 0) return null;
    const tick = (extra) => { if (rate < 0) rate = -Math.floor(-rate / 2); rate += unsan + extra; tu = Math.max(0, tu + rate); };
    tick(0);                                   // the move spent elsewhere
    if (!s.lab) tick(0);                       // the Lab Kit
    tick(R.antibioticFailRate);                // one failed dose
    return 98.6 + tu * U > R.deathTemp - 1 ? (s.lab ? 'antibiotics' : 'labkit') : null;
  }

  /* Stopped heart, worked out exactly instead of sampled. The heart has to restart within 2 moves, and on a blind view
   * only the Sponge can be used. So "Defibrillator now" gives two tries unless a failed shock leaves the view blind;
   * then it is one try, and wiping first can make that one try safer. Returns the chance of losing the patient to the
   * stop each way. The hidden dirt can be a point off, so each patient counts at -1, 0 and +1 inside the band on screen. */
  function heartChoice(belief) {
    const R = S.RULES;
    let pD = 0, pS = 0, tw = 0;
    for (const b of belief) {
      const s = b.s;
      if (s.heart !== 1 || S.blind(s)) continue;
      const grow = Math.max(0, s.bleed) + s.inc, hard = S.hardToSee(s);
      const lo = hard ? R.hardDirt : 0, hi = hard ? R.blindDirt - 0.01 : R.hardDirt - 0.01;
      const c = S.clone(s);
      const shock = (mess) => { if (mess >= R.blindDirt) return 1; c.mess = mess; return S.failChance(c, 'defib'); };
      const fSp = S.failChance(s, 'sponge');
      for (const [dm, w] of [[-1, 0.25], [0, 0.5], [1, 0.25]]) {
        const m = Math.min(hi, Math.max(lo, s.mess + dm));
        const late = shock(m + grow);          // the second try, a move later on the same dirt
        pD += b.w * w * shock(m) * late;
        pS += b.w * w * (fSp * late + (1 - fSp) * shock(m * R.spongeKeep + grow));
        tw += b.w * w;
      }
    }
    if (!(tw > 0)) return null;
    pD /= tw; pS /= tw;
    return { tool: pS < pD - 0.003 ? 'sponge' : 'defib', loseDefib: pD, loseSponge: pS };
  }

  function rollout(s, rng, P, maxMoves) {
    let n = 0;
    while (!s.end && n++ < maxMoves) {
      const t = basePolicy(s, P);
      S.step(s, t, S.rollOutcome(s, t, rng));
    }
    return s.end === 'win' ? 1 : 0;
  }
  // Ranking: highest win chance first; tools whose win chance is within TIE of the best are treated as equally
  // safe and ordered by a per-move discounted score, so the solver finishes the surgery instead of stalling
  // (fewer moves also means fewer tools spent).
  const GAMMA = 0.98, TIE = 0.005;

  /* belief: array of {s, w} candidate true states (weights sum to 1). Returns tools ranked by win probability. */
  function evaluate(belief, opts) {
    opts = opts || {};
    const rng = opts.rng || S.mulberry32((Math.random() * 2 ** 31) | 0);
    const N = opts.rollouts || 400, P = opts.params || DEFAULT_PARAMS, maxMoves = opts.maxMoves || 150;
    const lead = belief.reduce((a, b) => (b.w > a.w ? b : a)).s;
    const tools = opts.tools || candidates(lead);
    const res = tools.map((t) => ({ tool: t, win: 0, score: 0, n: 0, pFail: S.failChance(lead, t) }));
    const m0 = lead.moves;

    const run = (r, n) => {
      let acc = 0, accS = 0;
      for (let i = 0; i < n; i++) {
        // stratified over the belief, exact weighting of the first skill-fail branch
        let u = (i + rng()) / n, b = belief[belief.length - 1];
        for (const c of belief) { if (u < c.w) { b = c; break; } u -= c.w; }
        const pf = S.failChance(b.s, r.tool);
        let v = 0, vs = 0;
        for (const fail of [false, true]) {
          const w = fail ? pf : 1 - pf;
          if (w <= 0) continue;
          const c = S.clone(b.s);
          const o = S.rollOutcome(c, r.tool, rng); o.fail = fail;
          S.step(c, r.tool, o);
          if (rollout(c, rng, P, maxMoves)) { v += w; vs += w * Math.pow(GAMMA, c.moves - m0); }
        }
        acc += v; accS += vs;
      }
      r.win = (r.win * r.n + acc) / (r.n + n); r.score = (r.score * r.n + accS) / (r.n + n); r.n += n;
    };
    for (const r of res) run(r, N);
    // refine the contenders so close calls are decided on more samples
    for (let round = 0; round < (opts.refine == null ? 2 : opts.refine); round++) {
      const best = Math.max(...res.map((r) => r.win));
      const close = res.filter((r) => r.win >= best - 0.03);
      if (close.length < 2) break;
      for (const r of close) run(r, N * 3);
    }
    // Tools whose win chance is within the simulation's margin of error of the best are tied. A tie goes to the
    // rule-based choice, so noise never recommends a wasted tool; other ties are ordered by the discounted score.
    const habit = basePolicy(lead, P);
    const top = Math.max(...res.map((r) => r.win)), lead0 = res.find((r) => r.win === top);
    for (const r of res) {
      const se = Math.sqrt((top * (1 - top) + r.win * (1 - r.win)) / Math.max(1, Math.min(r.n, lead0.n)));
      r.tied = r.win >= top - Math.max(TIE, 1.5 * se);
      r.habit = r.tool === habit;
    }
    res.sort((a, b) => (a.tied !== b.tied ? (a.tied ? -1 : 1) : !a.tied ? b.win - a.win
      : a.habit !== b.habit ? (a.habit ? -1 : 1) : b.score - a.score));
    return res;
  }

  /* Belief = every (diagnosis, condition) consistent with what has been observed, each replayed through the
   * same move history so its hidden numbers are exact. truth = the real state (practice mode knows it). */
  function beliefFromTruth(truth, history, opts) {
    opts = opts || {};
    const diagKnown = truth.us || (truth.lab && truth.d.flu) || S.canFix(truth) || opts.diagKnown;
    const condKnown = truth.us || truth.lab || opts.condKnown;
    const sig = S.signature(truth.d);
    const pool = opts.pool || Object.keys(S.DIAGNOSES).filter((k) => S.DIAGNOSES[k].cat === truth.d.cat);
    const diags = diagKnown ? [truth.d.key] : pool.filter((k) => S.signature(S.DIAGNOSES[k]) === sig);
    const conds = condKnown ? [truth.cond] : Object.keys(S.CONDITIONS);
    const out = [];
    let tot = 0;
    for (const dk of diags) for (const ck of conds) {
      let s;
      if (dk === truth.d.key && ck === truth.cond) s = S.clone(truth);
      else {
        s = S.newPatient(dk, ck);
        for (const h of history) { if (s.end) break; S.step(s, h.tool, { fail: h.fail, heart: h.heart, ev: h.ev || 'none' }); }
        if (s.end) continue;
      }
      const w = condKnown ? 1 : S.COND_PRIOR[ck];
      out.push({ s, w }); tot += w;
    }
    if (!out.length) return [{ s: S.clone(truth), w: 1 }];
    for (const c of out) c.w /= tot;
    return out;
  }

  /* Play one whole surgery. policy: 'base' or 'solver'. Returns the final state plus tool counts. */
  function playGame(diagKey, condKey, rng, policy, opts) {
    opts = opts || {};
    const s = S.newPatient(diagKey, condKey), history = [], used = {};
    while (!s.end && s.moves < 150) {
      let t;
      if (policy === 'solver') {
        const res = evaluate(beliefFromTruth(s, history, opts), Object.assign({ rng }, opts));
        const must = opts.noGuard ? null : feverMust(s);
        t = must && S.available(s, must) ? must : res.length ? res[0].tool : basePolicy(s, opts.params);
      } else t = basePolicy(s, opts.params);
      const o = S.rollOutcome(s, t, rng);
      const before = s.heart;
      S.step(s, t, o);
      history.push({ tool: t, fail: o.fail, heart: before === 0 && s.heart === 1, ev: 'none' });
      used[t] = (used[t] || 0) + 1;
    }
    if (!s.end) { s.end = 'lose'; s.endText = 'stalled'; }
    return { s, used };
  }

  return { DEFAULT_PARAMS, basePolicy, candidates, evaluate, beliefFromTruth, playGame, rollout, feverMust, heartChoice };
});
