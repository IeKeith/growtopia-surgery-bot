/* Growtopia surgery engine: state machine reconstructed from public sources and recorded games.
 * Numbers marked [CLIPS] were measured from 9 recorded clips at Surgeon Skill 100 (186 surgeries, about
 * 2,750 moves; see reports/What the clips show.md). They replace the older guesses wherever they disagree.
 * Numbers marked [SIM] come from the open-source re-implementations (Nomikai / SurgE / GrowServer,
 * one shared lineage); rules marked [WIKI] come from growtopiawiki.com Guide:Surgery.
 * Everything in RULES is tunable so the model can be re-calibrated against the live game. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Surgery = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RULES = {
    baseFail: 0.02,        // [CLIPS] skill-fail chance on a clean view at Surgeon Skill 100. The Sponge always uses this, even blind
    dirtFail: 0.01,        // [CLIPS] every other tool adds 1 point per whole point of hidden dirt: 2-6% clear, 7-11% hard to see
    failMult: 1,           // [CLIPS] boosts multiply the whole chance: Skill Spice = 0.5 (a 1% Lab Kit in clip 6)
    hardDirt: 5,           // [CLIPS] "It is becoming hard to see your work" from this much dirt
    blindDirt: 10,         // [CLIPS] "You can't see what you are doing!" from this much: only the Sponge can be used
    spongeKeep: 0.05,      // [CLIPS] a working Sponge leaves 5% of the dirt
    heartStop: 0.062,      // [CLIPS] 85 stops in 1,369 sleeping moves, flat (no effect from timing, fever, bleeding, cuts or view)
    // [LIVE] sleep and a stopped heart (measured 7 December 2026 on 68 live wake-ups and re-checked on the 9 clips, where the
    // status line now matches 2,742 of 2,744 readings, up from 2,660): the sleep counter goes down on every move, the one the
    // heart stops on included, except a move that starts and ends with the heart stopped (a failed shock, a Sponge).
    fixSticky: true,       // [CLIPS] Fix it! stays usable once it appears, even after the cuts are stitched (clip 7 surgery 25)
    winTemp: 100.4,        // [CLIPS] finishes at 100.4 or less (herniated discs close at 100.4; 100.52 stayed open)
    deathTemp: 110,        // [CLIPS] dies ABOVE this: 110.0 was survived 3 times, 110.72 died
    feverUnit: 0.06,       // [CLIPS] temperatures move in steps of 0.06 (1,802 of 1,802 readings fit the rule below)
    unsanitaryRate: 1,     // [CLIPS] +1 step to the fever rate on every move the site is Unsanitary
    antibioticRate: 30,    // [CLIPS] a working Antibiotics: rate -30 steps and temperature -20 steps (half if resistant)
    antibioticDrop: 20,
    antibioticFailRate: 7, // [CLIPS] a failed Antibiotics: rate +7 steps
    transfusion: 16.33,    // [CLIPS] pulse restored by a Transfusion, up to pulseCap (it cannot lift a patient back to the 40 they start with)
    pulseCap: 33.3,
    pulseBleed: 0.87,      // [CLIPS] pulse lost per move per point of bleeding (above 0.04); open cuts alone cost nothing
    pulseBleedFree: 0.04,
    pulseFlail: 1.86,      // [CLIPS] extra pulse lost on a move the patient flails
    pulseStrong: 31.79, pulseSteady: 19.84, pulseWeak: 8.05, // label limits: matches 91% of 1,919 readings (old guess 72%)
    antisepticAdd: 17,     // [CLIPS] a working Antiseptic makes the site 17 cleaner, up to 10 (Clean from 1 up); 4 uses seen in clips 4, 6 and 8.
    antisepticCap: 10,     //   From Unsanitary it gives Clean or Not sanitized for only a few moves; from Not sanitized it gives about 6 Clean moves
    siteDrop: 1,           // [CLIPS] the site gets 1 dirtier every move, plus 1.4 per point of bleeding (matches 98.4% of 1,879 readings):
    siteBleed: 1.4,        //   Not sanitized above -5, Unclean above -10, Unsanitary at -10 or below
    anesthetic: 10,        // [SIM] sleep points (5 if hyperactive); the same move ticks 1 off => "9 more turns"
    comaLimit: 15,         // [WIKI+SIM] more than this many sleep moves = permanent coma (8 if hyperactive)
    heartDeath: 3,         // [CLIPS] stop move = 1; restarted on the 1st move 66 times, the 2nd 18 times, never later (1 death)
    toughSplint: false,    // true = [WIKI] tough skin also locks the Splint until 2 incisions are open (no simulator does this)
    filthyDirt: 1.3,       // [CLIPS] extra site dirt per move when "absolutely filthy"
    // [CLIPS] bleeding amount and what changes it (labels: below 0.95 none, below 1.95 slowly, below 3.6 losing blood)
    bleedSlow: 0.95, bleedLosing: 1.95, bleedFast: 3.6,
    cutBleed: 0.2,         // each fresh cut
    vitalBleed: 1,         // Scalpel into a vital organ
    stopBleed: 1,          // Stitches and Clamp each take this off
    failBleed: { pins: 0.5, splint: 0.7, scalpel: 0.6 },
    failAnesDirt: 4,       // a failed Anesthetic adds this much dirt
    flailBleed: 2, flailDirt: 1.5,
  };

  const TOOLS = ['defib', 'sponge', 'anesthetic', 'stitches', 'scalpel', 'ultrasound', 'antiseptic',
    'fixit', 'labkit', 'antibiotics', 'transfusion', 'splint', 'pins', 'clamp'];
  const TOOL_NAMES = {
    defib: 'Defibrillator', sponge: 'Sponge', anesthetic: 'Anesthetic', stitches: 'Stitches', scalpel: 'Scalpel',
    ultrasound: 'Ultrasound', antiseptic: 'Antiseptic', fixit: 'Fix it!', labkit: 'Lab Kit', antibiotics: 'Antibiotics',
    transfusion: 'Transfusion', splint: 'Splint', pins: 'Pins', clamp: 'Clamp',
  };
  const FAIL_MSG = {
    defib: 'You electrocuted yourself!', sponge: 'You somehow managed to eat the sponge.',
    anesthetic: 'You end up inhaling all the anesthetic yourself. You feel woozy.',
    stitches: 'You somehow tied yourself up in stitches.',
    scalpel: 'This will leave a nasty scar, but you managed to cut the right place.',
    ultrasound: 'You scanned the nurse with your ultrasound!',
    antiseptic: 'You spilled antiseptic on your shoes. They are very clean now.',
    fixit: 'You screwed it up! Try again.', labkit: 'You contaminated the sample.',
    antibiotics: 'This is the wrong medication! The bacteria like it.', transfusion: 'You spilled blood everywhere!',
    splint: 'You somehow cut the patient.', pins: 'You jabbed the pin through the artery!',
    clamp: 'The clamp fell out of your hand, oh well.',
  };

  // Starting states. Numerics are [SIM Nomikai]; site/visibility adjusted to the [WIKI] descriptions where it is explicit.
  // [CLIPS] start fevers (steps of 0.06 per move): appendicitis 20, bird flu 25, kidney 20, liver 10, monkey flu 40, turtle flu 60.
  // [CLIPS] starting dirt and bleeding of the 18 standard diagnoses fitted to the clips.
  // mess = hidden dirt (clear < 5, hard < 10, blind >= 10); bleed = bleeding amount (slowly 1, losing blood 2-3, very quickly 4);
  // site = cleanliness (Not sanitized 0, Unclean -5, Unsanitary -10).
  // inc = incisions needed for Fix it; nofix = no Fix it step; ev = special random event (rates are estimates).
  const D = (o) => Object.assign({ temp: 98.6, fever: 0, pulse: 40, mess: 0, bleed: 0, broken: 0, shattered: 0,
    site: 0, inc: 0, nofix: false, flu: false, noUS: false, cat: 'standard', ev: null, heartStop: null }, o);
  const DIAGNOSES = {
    broken_arm: D({ name: 'Broken Arm', nofix: true, bleed: 1, broken: 1 }),
    broken_leg: D({ name: 'Broken Leg', nofix: true, bleed: 1, broken: 1, shattered: 1 }),
    bird_flu: D({ name: 'Bird Flu', nofix: true, flu: true, temp: 104.6, fever: 1.5, mess: 5, site: -5 }),
    turtle_flu: D({ name: 'Turtle Flu', nofix: true, flu: true, temp: 101.6, fever: 3.6, mess: 5, site: -5 }),
    monkey_flu: D({ name: 'Monkey Flu', nofix: true, flu: true, temp: 107.6, fever: 2.4, site: -5 }),
    nose_job: D({ name: 'Nose Job', inc: 1, noUS: true }),
    lung_tumor: D({ name: 'Lung Tumor', inc: 1 }),
    heart_attack: D({ name: 'Heart Attack', inc: 2 }),
    brain_tumor: D({ name: 'Brain Tumor', inc: 5 }),
    liver_infection: D({ name: 'Liver Infection', inc: 2, temp: 104.6, fever: 0.6, pulse: 30, site: -5 }),
    kidney_failure: D({ name: 'Kidney Failure', inc: 2, temp: 101.6, fever: 1.2, pulse: 30 }),
    appendicitis: D({ name: 'Appendicitis', inc: 3, temp: 104.6, fever: 1.2, pulse: 30, site: -5 }),
    swallowed_wl: D({ name: 'Swallowed a World Lock', inc: 2, temp: 101.6, bleed: 1, mess: 5 }),
    herniated_disc: D({ name: 'Herniated Disc', inc: 3, temp: 100.4 }),
    broken_everything: D({ name: 'Broken Everything', inc: 2, temp: 100.58, pulse: 30, mess: 5.5, bleed: 1.2, shattered: 4 }),
    serious_head_injury: D({ name: 'Serious Head Injury', inc: 1, pulse: 20, mess: 5, bleed: 4.4, site: -5 }),
    serious_trauma: D({ name: 'Serious Trauma (punctured lung)', inc: 2, pulse: 30, mess: 16, bleed: 3, broken: 2, shattered: 1, site: -5 }),
    massive_trauma: D({ name: 'Massive Trauma', inc: 3, pulse: 30, mess: 20, bleed: 4, broken: 2, shattered: 2, site: -10 }),
    // activity maladies
    torn_punching_muscle: D({ name: 'Torn Punching Muscle', cat: 'malady', inc: 1 }),
    gem_cuts: D({ name: 'Gem Cuts', cat: 'malady', inc: 2, bleed: 1 }),
    broken_heart: D({ name: 'Broken Heart', cat: 'malady', inc: 2, shattered: 2, temp: 108.3, fever: 1.3, mess: 2, heartStop: 0.12 }),
    grumbleteeth: D({ name: 'Grumbleteeth', cat: 'malady', inc: 1, temp: 104.6, fever: 0.3, pulse: 20, shattered: 1, mess: 5 }),
    chicken_feet: D({ name: 'Chicken Feet', cat: 'malady', inc: 2, temp: 100.2, fever: 1.76, shattered: 2, site: -10 }),
    // vile-vial maladies (event rates are rough estimates)
    chaos_infection: D({ name: 'Chaos Infection', cat: 'vial', inc: 3, pulse: 25, site: -10, mess: 6, temp: 107.6, fever: 1.0, broken: 2, bleed: 3, ev: 'chaos' }),
    lupus: D({ name: 'Lupus', cat: 'vial', inc: 3, pulse: 20, temp: 100.1, fever: 2.0, bleed: 1, shattered: 2, ev: 'howl' }),
    brainworms: D({ name: 'Brainworms', cat: 'vial', inc: 2, temp: 100.53, fever: 0.9, shattered: 1, mess: 6, bleed: 3, ev: 'worms' }),
    moldy_guts: D({ name: 'Moldy Guts', cat: 'vial', inc: 2, temp: 104.6, fever: 1.98, shattered: 1, mess: 6, site: -10, ev: 'guts' }),
    ecto_bones: D({ name: 'Ecto-Bones', cat: 'vial', inc: 0, broken: 6, shattered: 2, mess: 6, ev: 'ecto' }),
    fatty_liver: D({ name: 'Fatty Liver', cat: 'vial', inc: 3, temp: 104.6, fever: 2.0, heartStop: 0.15, ev: 'fat' }),
  };
  for (const k in DIAGNOSES) DIAGNOSES[k].key = k;
  const EVENT_RATE = { howl: 0.10, worms: 0.10, guts: 0.10, chaos: 0.15 };

  const CONDITIONS = {
    none: { name: 'None', text: '' },
    tough: { name: 'Tough skin', text: 'The patient exhibits very tough skin. Possibly a superhero.' },
    resistant: { name: 'Antibiotic-resistant', text: 'The patient has an antibiotic-resistant infection.' },
    filthy: { name: 'Filthy', text: 'The patient is absolutely filthy.' },
    hyper: { name: 'Hyperactive', text: 'The patient is hyperactive.' },
    hemo: { name: 'Hemophiliac', text: 'The patient is a hemophiliac.' },
  };
  // Prior for the hidden extra condition (public sources disagree; assumption: half of patients have none).
  const COND_PRIOR = { none: 0.5, tough: 0.1, resistant: 0.1, filthy: 0.1, hyper: 0.1, hemo: 0.1 };

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // [CLIPS] starting pulse by label: Strong 40, Steady 28.2, Weak 16.7 (25 is a simulator value for one vile-vial malady)
  const START_PULSE = { 40: 40, 30: 28.19, 25: 24, 20: 16.66 };
  function newPatient(diagKey, condKey) {
    const d = DIAGNOSES[diagKey];
    return {
      d, cond: condKey || 'none',
      pulse: START_PULSE[d.pulse] != null ? START_PULSE[d.pulse] : d.pulse, temp: d.temp, fever: d.fever, sleep: 0, heart: 0, bleed: d.bleed,
      site: d.site, mess: d.mess, inc: 0, broken: d.broken, shattered: d.shattered,
      fixed: d.nofix, fixable: false, us: false, lab: false,
      moves: 0, end: null, endText: '', flail: false,
    };
  }
  const clone = (s) => Object.assign({}, s);
  const needed = (s) => s.d.inc + (s.cond === 'tough' ? 1 : 0);
  const effInc = (s) => (s.cond === 'tough' ? Math.max(0, s.inc - 1) : s.inc);
  const diagnosed = (s) => s.us || s.d.noUS;
  const blind = (s) => s.mess >= RULES.blindDirt;
  const hardToSee = (s) => s.mess >= RULES.hardDirt;
  const bleeding = (s) => s.bleed >= RULES.bleedSlow; // a bleeding label is shown
  const canFix = (s) => !s.fixed && diagnosed(s) &&
    ((s.cond !== 'tough' && RULES.fixSticky && s.fixable) || s.inc >= needed(s));

  function available(s, t) {
    if (s.end) return false;
    if (blind(s) && t !== 'sponge') return false;
    switch (t) {
      case 'antibiotics': return s.lab;
      case 'labkit': return !s.lab;
      case 'ultrasound': return !s.us;
      case 'defib': return s.heart > 0;
      case 'splint': return s.us && (!RULES.toughSplint || s.cond !== 'tough' || s.inc >= 2);
      case 'pins': return s.us && effInc(s) >= 1;
      case 'clamp': return effInc(s) >= 1;
      case 'fixit': return canFix(s);
      default: return true;
    }
  }

  function failChance(s, t, R) {
    R = R || RULES;
    if (R.baseFail <= 0) return 0;
    // [CLIPS] 2% + 1 point per whole point of dirt; the Sponge never pays for the dirt
    let p = (R.baseFail + (t === 'sponge' ? 0 : R.dirtFail * Math.floor(s.mess + 1e-9))) * R.failMult;
    if (t === 'pins' && s.d.ev === 'ecto') p *= 2;
    return Math.min(p, 0.95);
  }
  function heartStopChance(s, R) {
    R = R || RULES;
    if (s.sleep <= 0 || s.heart > 0) return 0;
    return s.d.heartStop != null ? s.d.heartStop : R.heartStop;
  }

  // Random part of a move. In "live assist" the player reports these instead of rolling them.
  function rollOutcome(s, t, rng, R) {
    const o = { fail: rng() < failChance(s, t, R), ev: null }; // heart left undefined = roll it in step()
    o.heartRoll = rng(); o.evRoll = rng(); o.evPick = rng();
    return o;
  }

  // [CLIPS] hemophiliacs (6 in the clips) bleed no faster: doubling their bleeding made the readouts worse
  const bleedUp = (s, n) => { s.bleed += n; };
  const pulseDrain = (s, R) => { R = R || RULES; return R.pulseBleed * Math.max(0, s.bleed - R.pulseBleedFree); };
  const siteLabel = (site) => (site >= 1 ? 'Clean' : site > -5 ? 'Not sanitized' : site > -9.999 ? 'Unclean' : 'Unsanitary');

  /* Apply one move. outcome = {fail, heart?, ev?, heartRoll?, evRoll?, evPick?}; returns the log line. */
  function step(s, t, o, R) {
    R = R || RULES;
    let msg = '';
    const usable = available(s, t);
    if (!usable) msg = 'That tool is not available.';
    else if (t === 'scalpel' && s.sleep === 0) {
      s.end = 'lose'; s.endText = 'You just stabbed someone who was fully awake! YOUR MEDICAL LICENSE IS REVOKED!';
      s.moves++; return s.endText;
    } else if (o.fail) {
      msg = FAIL_MSG[t];
      if (t === 'anesthetic') s.mess += R.failAnesDirt;
      else if (t === 'scalpel') { // [CLIPS] a failed Scalpel still cuts ("...but you managed to cut the right place")
        if (s.inc >= needed(s) && s.shattered === 0) { msg = 'You stabbed the patient in a vital organ!'; bleedUp(s, R.vitalBleed); }
        else { s.inc += 1; bleedUp(s, R.failBleed.scalpel); }
      } else if (t === 'transfusion') { s.mess += 1; s.site -= 1; }
      else if (t === 'splint') bleedUp(s, R.failBleed.splint);
      else if (t === 'pins') {
        bleedUp(s, R.failBleed.pins);
        if (s.d.ev === 'ecto') { s.shattered += 1; msg = 'The pin phased through the bone and jabbed an artery, shattering another bone in the process!'; }
      }
    } else {
      switch (t) {
        case 'defib': s.heart = 0; msg = 'You shocked the patient back to life!'; break;
        case 'sponge':
          if (s.mess === 0) msg = 'Everything is already clean, you wasted a sponge!.';
          else { s.mess *= R.spongeKeep; msg = 'You mopped up the operating site.'; }
          break;
        case 'anesthetic':
          s.sleep += s.cond === 'hyper' ? R.anesthetic / 2 : R.anesthetic;
          msg = 'The patient falls into a deep sleep.'; break;
        case 'stitches':
          if (s.inc > 0) { // [CLIPS] closing a cut also takes 1 off the bleeding (not all of it: "slowly" can remain)
            s.bleed = Math.max(0, s.bleed - R.stopBleed);
            s.inc -= 1; msg = 'You stitched up an incision.';
          } else if (s.bleed > 0) { s.bleed = Math.max(0, s.bleed - R.stopBleed); msg = 'You bandaged some injuries.'; }
          else msg = "You can't stitch the patient's mouth shut.";
          break;
        case 'scalpel':
          if (s.inc >= needed(s) && s.shattered === 0) { msg = 'You stabbed the patient in a vital organ!'; bleedUp(s, R.vitalBleed); }
          else { s.inc += 1; bleedUp(s, R.cutBleed); msg = "You've made a neat incision."; }
          break;
        case 'ultrasound':
          s.us = true;
          if (s.d.flu) msg = "You scanned the patient, but didn't find any abnormal masses.";
          else if (s.d.noUS) msg = 'You scanned the patient, but only found self-esteem issues!';
          else msg = 'You scanned the patient with ultrasound, discovering they are suffering from ' + s.d.name + '!';
          break;
        case 'antiseptic': s.site = Math.max(s.site, Math.min(R.antisepticCap, s.site + R.antisepticAdd)); msg = 'You disinfected the operating site.'; break;
        case 'fixit': s.fixed = true; s.fixable = false; msg = 'You fixed the problem!'; break;
        case 'labkit':
          s.lab = true;
          msg = s.d.flu ? 'You performed lab work on the patient and discovered they are suffering from ' + s.d.name + '!'
            : 'You performed lab work on the patient, and have antibiotics at the ready.';
          break;
        case 'antibiotics': // the fever change is applied with the per-move update below
          msg = "You used antibiotics to reduce the patient's infection."; break;
        case 'transfusion': s.pulse = Math.max(s.pulse, Math.min(s.pulse + R.transfusion, R.pulseCap)); msg = 'You transfused several pints of blood into your patient.'; break;
        case 'splint':
          if (s.broken > 0) { s.broken -= 1; msg = 'You splinted a broken bone.'; }
          else msg = "Please don't slap patients with splints."; break;
        case 'pins':
          if (s.shattered > 0) { s.shattered -= 1; s.broken += 1; msg = "You pinned a shattered bone together. Don't forget to splint it!"; }
          else msg = "We're not impressed with your pin-juggling."; break;
        case 'clamp': s.bleed = Math.max(0, s.bleed - R.stopBleed); msg = 'You clamped some blood vessels.'; break;
      }
    }

    // ---- per-move vitals update ----
    if (!s.fixable && !s.fixed && diagnosed(s) && s.inc >= needed(s)) s.fixable = true;
    // [CLIPS] awake with a cut open: flails unless this move was a working Anesthetic or closed the last cut
    s.flail = s.sleep === 0 && s.inc > 0;
    if (s.flail) { bleedUp(s, R.flailBleed); s.mess += R.flailDirt; }
    // [CLIPS] dirt: every move adds 1 per open cut plus the bleeding amount (matches 98.3% of 4,262 checks)
    s.mess += s.inc + Math.max(0, s.bleed);
    s.site = Math.max(-30, s.site - R.siteDrop - R.siteBleed * Math.max(0, s.bleed) - (s.cond === 'filthy' ? R.filthyDirt : 0));
    // [CLIPS] fever, in steps of 0.06: a falling rate halves (toward zero) each move, an Unsanitary site adds 1,
    // Antibiotics -30 rate and -20 temperature (half if resistant), a failed one +7 rate; never below 98.6
    const U = R.feverUnit;
    let rate = Math.round(s.fever / U), tu = Math.round((s.temp - 98.6) / U), drop = 0;
    if (rate < 0) rate = -Math.floor(-rate / 2);
    if (siteLabel(s.site) === 'Unsanitary') rate += R.unsanitaryRate;
    if (usable && t === 'antibiotics') {
      if (o.fail) rate += R.antibioticFailRate;
      else { const k = s.cond === 'resistant' ? 0.5 : 1; rate -= R.antibioticRate * k; drop = R.antibioticDrop * k; }
    }
    tu = Math.max(0, tu + rate - drop);
    s.fever = rate * U;
    s.temp = Math.round((98.6 + tu * U) * 100) / 100;

    // special random events (maladies)
    const ev = s.d.ev;
    let evHit = o.ev != null ? o.ev : null;
    if (o.ev == null && ev && EVENT_RATE[ev] && o.evRoll != null && o.evRoll < EVENT_RATE[ev]) {
      evHit = ev === 'chaos' ? ['hot', 'cold', 'heart', 'sleep', 'wake'][Math.floor(o.evPick * 5)] : ev;
    }
    if (evHit === 'howl') { s.inc += 1; bleedUp(s, 1); msg += ' The patient howls in their sleep, tearing at their own skin!'; }
    else if (evHit === 'guts') { s.mess = Math.max(s.mess, R.blindDirt); msg += " The patient's guts burst making it impossible to see anything!"; }
    else if (evHit === 'worms') { if (s.fixed) { s.fixed = false; msg += ' The worms escaped back into the brain!'; } }
    else if (evHit === 'hot') { s.temp += 2; msg += ' Chaos: the temperature spikes!'; }
    else if (evHit === 'cold') { s.temp = Math.max(98.6, s.temp - 2); msg += ' Chaos: the temperature drops!'; }
    else if (evHit === 'sleep') { if (s.sleep === 0) s.sleep = 5; msg += ' Chaos: the patient suddenly falls asleep!'; }
    else if (evHit === 'wake') { s.sleep = 0; msg += ' Chaos: the patient snaps awake!'; }

    const hs = o.heart === true || evHit === 'heart' ||
      (o.heart !== false && o.heartRoll != null && o.heartRoll < heartStopChance(s, R));
    if (s.heart > 0) s.heart += 1;
    else if (hs && (s.sleep > 0 || evHit === 'heart')) {
      s.heart = 1;
      s.sleep = Math.max(0, s.sleep - 1);   // [LIVE] the stop move still counts against the sleep (see RULES)
      msg += s.d.ev === 'fat' ? " The fat build up has caused the patient's heart to stop!" : " The patient's heart has stopped!";
    } else s.sleep = Math.max(0, s.sleep - 1);

    s.pulse -= pulseDrain(s, R) + (s.flail ? R.pulseFlail : 0);
    s.moves++;

    // ---- end conditions ----
    const lose = (text) => { s.end = 'lose'; s.endText = text; };
    if (s.fixed && !bleeding(s) && s.inc === 0 && s.broken === 0 && s.shattered === 0 && s.heart === 0 && s.temp <= R.winTemp) {
      s.end = 'win'; s.endText = 'Surgery successful! The patient will make a full recovery.';
    } else if (s.pulse < 1) lose('The patient has bled out! YOUR MEDICAL LICENSE IS REVOKED!');
    else if (s.temp > R.deathTemp + 1e-9) lose('The patient has succumbed to infection. YOUR MEDICAL LICENSE IS REVOKED!');
    else if (s.heart >= R.heartDeath) lose('The patient was not resuscitated in time. YOUR MEDICAL LICENSE IS REVOKED!');
    else if (s.sleep > (s.cond === 'hyper' ? 8 : R.comaLimit)) lose('You put the patient to sleep. Permanently.');
    return msg;
  }

  // What the surgery dialog shows (the hidden numbers mapped to the in-game labels).
  function labels(s) {
    const L = {};
    L.pulse = s.pulse >= RULES.pulseStrong ? 'Strong' : s.pulse >= RULES.pulseSteady ? 'Steady' : s.pulse >= RULES.pulseWeak ? 'Weak' : 'Extremely weak';
    L.status = s.heart > 0 ? 'Heart stopped!' : s.sleep === 0 ? 'Awake'
      : s.sleep <= (s.cond === 'hyper' ? 1 : 2) ? 'Coming to' : s.sleep >= 14 ? 'Near coma' : 'Unconscious';
    L.temp = String(+s.temp.toFixed(2)); // the game prints 98.6, 100.58, 110.72
    L.tempBand = s.temp < 100 ? 0 : s.temp < 102 ? 1 : s.temp < 107 ? 2 : 3;
    L.site = siteLabel(s.site);
    L.vis = blind(s) ? "You can't see what you are doing!" : hardToSee(s) ? 'It is becoming hard to see your work.' : '';
    L.visKey = blind(s) ? 'blind' : hardToSee(s) ? 'hard' : 'clear';
    const R = RULES;
    L.bleed = s.bleed < R.bleedSlow ? '' : s.bleed < R.bleedLosing ? 'Patient is losing blood slowly.'
      : s.bleed < R.bleedFast ? 'Patient is losing blood.' : 'Patient is losing blood very quickly!';
    // [CLIPS] by the rate in steps of 0.06: 5+ slowly rising, 10+ climbing, 20+ climbing rapidly
    const fr = Math.round(s.fever / R.feverUnit);
    L.fever = fr < 5 ? '' : fr < 10 ? "Patient's fever is slowly rising." : fr < 20 ? "Patient's fever is climbing." : "Patient's fever is climbing rapidly!";
    L.bones = s.us && (s.broken > 0 || s.shattered > 0) ? `Bones: ${s.broken} broken, ${s.shattered} shattered` : '';
    return L;
  }

  // Start-of-surgery readout; diagnoses sharing it cannot be told apart before the Ultrasound / Lab Kit.
  function signature(d) {
    const L = labels(newPatient(d.key, 'none'));
    // [live parsers] "Awake" is drawn blue when the diagnosis needs no cutting, red otherwise
    return [L.pulse, L.temp, L.site, L.vis, L.bleed, L.fever, d.nofix ? 'blue' : 'red'].join('|');
  }

  return { RULES, TOOLS, TOOL_NAMES, FAIL_MSG, DIAGNOSES, CONDITIONS, COND_PRIOR, EVENT_RATE, mulberry32, newPatient, clone,
    needed, effInc, diagnosed, canFix, blind, hardToSee, bleeding, siteLabel, pulseDrain, available, failChance, heartStopChance, rollOutcome, step, labels, signature };
});
