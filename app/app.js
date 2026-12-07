/* Surgery Trainer UI: practice mode (dice rolled here) and live assist (you report what the real game did). */
(function () {
  'use strict';
  const S = Surgery, V = Solver;
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const pct = (x) => (100 * x).toFixed(1) + '%';
  const rng = S.mulberry32((Date.now() ^ (Math.random() * 1e9)) | 0);
  let ses = null, pending = null;
  const totals = { played: 0, won: 0, moves: 0, best: 0, lost: 0 };

  // ---- setup controls ----
  const groups = {};
  for (const k in S.DIAGNOSES) { const d = S.DIAGNOSES[k]; (groups[S.signature(d)] = groups[S.signature(d)] || []).push(d); }
  function fillSelects() {
    const cats = { standard: 'Standard', malady: 'Activity maladies', vial: 'Vile-vial maladies (estimated events)' };
    let h = '<option value="random">Random (standard)</option><option value="random_all">Random (everything)</option>';
    for (const c in cats) {
      h += `<optgroup label="${cats[c]}">`;
      for (const k in S.DIAGNOSES) if (S.DIAGNOSES[k].cat === c) h += `<option value="${k}">${esc(S.DIAGNOSES[k].name)}</option>`;
      h += '</optgroup>';
    }
    $('diag').innerHTML = h;
    $('cond').innerHTML = '<option value="random">Random</option>' +
      Object.keys(S.CONDITIONS).map((k) => `<option value="${k}">${S.CONDITIONS[k].name}</option>`).join('');
    $('sig').innerHTML = Object.keys(groups).map((sig, i) => {
      const p = sig.split('|');
      const txt = [p[0], p[1] + '°', p[2], p[3] ? (p[3].startsWith('You') ? "can't see" : 'hard to see') : '',
        p[4].replace('Patient is ', ''), p[5].replace("Patient's fever is ", 'fever ')].filter(Boolean).join(' · ');
      return `<option value="${i}">${esc(txt)}  →  ${esc(groups[sig].map((d) => d.name).join(' / '))}</option>`;
    }).join('');
  }
  const pick = (weights) => { let u = rng(); for (const k in weights) { if ((u -= weights[k]) < 0) return k; } return Object.keys(weights)[0]; };

  // Measured from the clips at Surgeon Skill 100, role level 1: 2% on a clean view, plus 1 point per point of hidden dirt
  // (the Sponge always 2%). Steady Hands is assumed to take points off by role level (not measured); a boost such as
  // Skill Spice halves the whole chance (measured once: a 1% Lab Kit). A percentage read off the game always wins.
  const STEADY = [0, 0, 0.5, 0.5, 1, 1, 1.5, 1.5, 2, 2, 3];
  const calcBase = () => Math.max(0, 2 - STEADY[+$('role').value]) / 100;
  function applyRules() {
    const shown = $('shown').value;
    $('shown').placeholder = +(100 * calcBase() * +$('boost').value).toFixed(2) + ' (estimate)';
    if (shown === '') { S.RULES.baseFail = calcBase(); S.RULES.failMult = +$('boost').value; }
    else { const b = Math.min(100, Math.max(0, +shown)) / 100; S.RULES.failMult = +$('boost').value; S.RULES.baseFail = b / S.RULES.failMult; }
    S.RULES.heartStop = +$('heart').value;
  }

  function newSession() {
    applyRules();
    const mode = $('mode').value;
    ses = { mode, history: [], log: [], eval: null, graded: [], lastFail: false, msg: 'Patient is prepped for surgery.' };
    if (mode === 'practice') {
      let dk = $('diag').value;
      if (dk.startsWith('random')) {
        const keys = Object.keys(S.DIAGNOSES).filter((k) => dk === 'random_all' || S.DIAGNOSES[k].cat === 'standard');
        dk = keys[Math.floor(rng() * keys.length)];
      }
      const ck = $('cond').value === 'random' ? pick(S.COND_PRIOR) : $('cond').value;
      ses.truth = S.newPatient(dk, ck);
    } else {
      const ds = groups[Object.keys(groups)[+$('sig').value]];
      const conds = $('cond').value === 'random' ? Object.keys(S.CONDITIONS) : [$('cond').value];
      ses.cands = [];
      for (const d of ds) for (const c of conds) ses.cands.push({ s: S.newPatient(d.key, c), w: S.COND_PRIOR[c] / ds.length });
      normalise();
    }
    pending = null;
    render(); think();
  }
  function normalise() {
    const t = ses.cands.reduce((a, c) => a + c.w, 0) || 1;
    for (const c of ses.cands) c.w /= t;
    ses.cands.sort((a, b) => b.w - a.w);
  }
  const view = () => (ses.mode === 'practice' ? ses.truth : ses.cands[0].s);
  const belief = () => (ses.mode === 'practice' ? V.beliefFromTruth(ses.truth, ses.history, { pool: Object.keys(S.DIAGNOSES) }) : ses.cands);
  const knowsDiag = () => { const b = belief(); return b.every((c) => c.s.d === b[0].s.d); };
  const knowsCond = () => { const b = belief(); return b.every((c) => c.s.cond === b[0].s.cond); };

  // ---- solver ----
  let thinkTimer = 0;
  function think() {
    clearTimeout(thinkTimer);
    ses.eval = null;
    if (view().end) { renderAdvisor(); return; }
    $('advisor').innerHTML = '<span class="d">Calculating…</span>';
    const my = ses;
    thinkTimer = setTimeout(() => {
      if (my !== ses) return;
      ses.eval = V.evaluate(belief(), { rng, rollouts: 300, refine: 2 });
      renderAdvisor(); renderTray();
    }, 20);
  }
  function gradeMove(t) {
    if (!ses.eval) ses.eval = V.evaluate(belief(), { rng, rollouts: 300, refine: 2 });
    const best = ses.eval[0];
    let mine = ses.eval.find((r) => r.tool === t);
    if (!mine) mine = V.evaluate(belief(), { rng, rollouts: 400, refine: 0, tools: [t] })[0];
    const loss = Math.max(0, best.win - mine.win);
    const ok = t === best.tool || (loss < 0.005 && best.score - mine.score < 0.03);
    totals.moves++; if (ok) totals.best++; totals.lost += loss;
    return { best: best.tool, bestWin: best.win, mine: mine.win, loss, ok };
  }

  // ---- moves ----
  function clickTool(t) {
    const s = view();
    if (s.end || !S.available(s, t) || pending) return;
    if (ses.mode === 'practice') {
      const g = gradeMove(t);
      const o = S.rollOutcome(s, t, rng), h0 = s.heart;
      const msg = S.step(s, t, o);
      ses.history.push({ tool: t, fail: o.fail, heart: h0 === 0 && s.heart === 1, ev: 'none' });
      finishMove(t, o.fail, msg, g);
    } else {
      pending = { tool: t, grade: gradeMove(t) };
      renderOutcomePrompt();
    }
  }
  function confirmLive(fail) {
    const t = pending.tool, heart = $('oHeart').checked;
    const dSel = $('oDiag') ? $('oDiag').value : null, cSel = $('oCond') ? $('oCond').value : null;
    const pctShown = $('oPct') ? $('oPct').value : '', visShown = $('oVis') ? $('oVis').value : '';
    let msg = '';
    for (const c of ses.cands) {
      // a fail percentage pins the hidden dirt before the move: shown % = (2 + whole dirt points) x boost
      if (fail && pctShown !== '' && t !== 'sponge') {
        const k = Math.round(+pctShown / 100 / S.RULES.failMult / S.RULES.dirtFail) - Math.round(S.RULES.baseFail / S.RULES.dirtFail);
        if (k >= 0 && Math.floor(c.s.mess + 1e-9) !== k) c.s.mess = k + 0.5;
      }
      msg = S.step(c.s, t, { fail, heart, ev: 'none' }) || msg;
      // the view the game shows after the move pulls the hidden dirt into that band
      if (visShown === 'clear' && S.hardToSee(c.s)) c.s.mess = S.RULES.hardDirt - 0.5;
      else if (visShown === 'hard' && !S.hardToSee(c.s)) c.s.mess = S.RULES.hardDirt + 0.5;
      else if (visShown === 'hard' && S.blind(c.s)) c.s.mess = S.RULES.blindDirt - 0.5;
      else if (visShown === 'blind' && !S.blind(c.s)) c.s.mess = S.RULES.blindDirt + 0.5;
    }
    if (!fail && dSel) ses.cands = ses.cands.filter((c) => c.s.d.key === dSel);
    if (!fail && cSel) ses.cands = ses.cands.filter((c) => c.s.cond === cSel);
    normalise();
    msg = S.TOOL_NAMES[t] + (fail ? ': skill fail.' : ': worked.') + (heart ? ' Heart stopped.' : '');
    const g = pending.grade; pending = null;
    finishMove(t, fail, msg, g);
  }
  function finishMove(t, fail, msg, g) {
    ses.msg = msg; ses.lastFail = fail;
    const coach = $('coach').value;
    let line = `<b>${ses.log.length + 1}. ${S.TOOL_NAMES[t]}</b> — ${fail ? '<span class="r">[Skill fail]</span> ' : ''}${esc(msg)}`;
    if (coach !== 'off') {
      line += g.ok ? ` <span class="g">✓ best (${pct(g.mine)})</span>`
        : ` <span class="a">best was ${S.TOOL_NAMES[g.best]} ${pct(g.bestWin)}, yours ${pct(g.mine)} (−${pct(g.loss)})</span>`;
    }
    ses.log.push(line);
    const s = view();
    if (s.end) { totals.played++; if (s.end === 'win') totals.won++; }
    render(); think();
  }

  // ---- rendering ----
  const col = { Strong: 'g', Steady: 'b', Weak: 'a', 'Extremely weak': 'r', Awake: 'r', 'Coming to': 'a', Unconscious: 'g',
    'Near coma': 'r', 'Heart stopped!': 'r', Clean: 'g', 'Not sanitized': 'b', Unclean: 'a', Unsanitary: 'r' };
  function render() {
    const s = view(), L = S.labels(s), x = $('xray').value === '1';
    $('title').textContent = ses.mode === 'practice' ? 'Patient (practice)' : 'Patient (live assist: model of the real surgery)';
    let dl = 'The patient has not been diagnosed.';
    if (knowsDiag() && (s.us || s.lab || S.canFix(s) || ses.mode === 'live' && belief().length === 1)) dl = 'Diagnosis: ' + s.d.name;
    if (knowsCond() && (s.us || s.lab) && s.cond !== 'none') dl += ' — ' + S.CONDITIONS[s.cond].text;
    if (ses.mode === 'live' && !knowsDiag()) dl += ' Possible: ' + [...new Set(belief().map((c) => c.s.d.name))].join(' / ');
    $('diagline').textContent = dl;
    const awakeCol = L.status === 'Awake' && s.d.nofix ? 'b' : col[L.status];
    const tc = ['g', 'b', 'a', 'r'][L.tempBand];
    const need = knowsDiag() && (s.us || S.canFix(s)) && !s.d.nofix ? ' / ' + S.needed(s) + ' needed' : '';
    $('vitals').innerHTML =
      `<div>Pulse: <b class="${col[L.pulse]}">${L.pulse}</b>${x ? ` <span class="d">(${s.pulse.toFixed(1)})</span>` : ''}</div>` +
      `<div>Status: <b class="${awakeCol}">${L.status}</b>${x ? ` <span class="d">(sleep ${s.sleep})</span>` : ''}</div>` +
      `<div>Temp: <b class="${tc}">${L.temp}</b>${x ? ` <span class="d">(${s.fever >= 0 ? '+' : ''}${s.fever.toFixed(2)}/move)</span>` : ''}</div>` +
      `<div>Operation site: <b class="${col[L.site]}">${L.site}</b>${x ? ` <span class="d">(${s.site.toFixed(1)})</span>` : ''}</div>` +
      `<div>Incisions: <b>${s.inc}</b><span class="d">${need}</span></div>` +
      `<div>${L.bones ? esc(L.bones) : ''}${x ? ` <span class="d">dirt ${s.mess.toFixed(1)} (hard 5, blind 10), bleeding ${s.bleed.toFixed(1)}</span>` : ''}</div>`;
    let al = '';
    if (L.vis) al += `<div class="${S.blind(s) ? 'r' : 'a'}">${L.vis}</div>`;
    if (s.flail) al += '<div class="r">The patient screams and flails!</div>';
    if (L.bleed) al += `<div class="${s.bleed >= S.RULES.bleedFast ? 'r' : s.bleed >= S.RULES.bleedLosing ? 'a' : 'b'}">${L.bleed}</div>`;
    if (L.fever) al += `<div class="${s.fever >= 1.2 ? 'r' : s.fever >= 0.6 ? 'a' : 'b'}">${L.fever}</div>`;
    $('alerts').innerHTML = al;
    $('toolmsg').textContent = ses.msg; $('toolmsg').className = ses.lastFail ? 'fail' : '';
    const e = $('end');
    e.style.display = s.end ? 'block' : 'none'; e.className = s.end || '';
    e.textContent = s.end ? s.endText + (ses.mode === 'live' ? ' (model prediction)' : ` The patient was: ${s.d.name}${s.cond !== 'none' ? ', ' + S.CONDITIONS[s.cond].name.toLowerCase() : ''}.`) : '';
    $('modeNote').textContent = ses.mode === 'live'
      ? 'Live assist: do the move in the game yourself, then click the same tool here and report what happened. If the readout here drifts from the game, the rule settings above are off for your game.'
      : 'Practice: the tray works like the real one. Unusable tools are greyed out; the Scalpel is never greyed out, so do not cut an awake patient.';
    $('log').innerHTML = ses.log.slice().reverse().map((l) => `<div>${l}</div>`).join('');
    renderTray(); renderFacts(); renderStats(); renderOutcomePrompt();
  }
  function renderTray() {
    const s = view(), show = $('coach').value === 'always' && ses.eval && !s.end;
    $('tray').innerHTML = S.TOOLS.map((t) => {
      const ok = S.available(s, t) && !pending;
      const r = show && ses.eval.find((q) => q.tool === t);
      const best = show && ses.eval[0].tool === t;
      return `<button data-t="${t}" ${ok ? '' : 'disabled'} class="${best ? 'best' : ''}">${S.TOOL_NAMES[t]}<small>${r ? pct(r.win) : '&nbsp;'}</small></button>`;
    }).join('');
  }
  function renderAdvisor() {
    const s = view(), el = $('advisor');
    if (s.end) { el.innerHTML = '<span class="d">Surgery over. Start a new one.</span>'; return; }
    if ($('coach').value !== 'always') { el.innerHTML = '<span class="d">Hidden. Set Coach to “Show best move” to see the ranking.</span>'; return; }
    if (!ses.eval) return;
    el.innerHTML = '<table><tr><th>Tool</th><th>Win chance</th><th></th><th>Skill-fail now</th></tr>' + ses.eval.map((r, i) =>
      `<tr class="${i === 0 ? 'top' : ''}"><td>${S.TOOL_NAMES[r.tool]}</td><td>${pct(r.win)}</td>` +
      `<td><div class="bar"><i style="width:${(100 * r.win).toFixed(1)}%"></i></div></td><td>${pct(r.pFail)}</td></tr>`).join('') + '</table>';
  }
  function renderFacts() {
    const s = view(), R = S.RULES, f = [];
    const drain = S.pulseDrain(s), grow = s.inc + Math.max(0, s.bleed);
    const U = R.feverUnit, unsan = S.siteLabel(s.site) === 'Unsanitary' ? U : 0;
    const nextRate = (s.fever < 0 ? -Math.floor(-s.fever / U / 2 + 1e-9) * U : s.fever) + unsan;
    f.push(['Skill-fail chance now', S.blind(s) ? `Sponge ${pct(S.failChance(s, 'sponge'))}; nothing else can be used`
      : `Sponge ${pct(S.failChance(s, 'sponge'))}, every other tool ${pct(S.failChance(s, 'stitches'))}`]);
    f.push(['Heart-stop chance this move', s.heart > 0 ? 'stopped: ' + (R.heartDeath - s.heart) + ' move(s) left to defibrillate' : pct(S.heartStopChance(s))]);
    f.push(['Blind in', S.blind(s) ? 'now: only the Sponge works' : grow > 0 ? Math.ceil((R.blindDirt - s.mess) / grow) + ' move(s) (each move adds 1 per open cut plus the bleeding)' : 'never at this rate']);
    f.push(['Pulse lost per move', drain ? drain.toFixed(1) + ` (bleeds out in ${Math.ceil(s.pulse / drain)} moves)` : '0']);
    f.push(['Temperature next move', Math.max(98.6, s.temp + nextRate).toFixed(2) + (nextRate > 0 ? ` (fatal above ${R.deathTemp}° in about ${Math.max(1, Math.floor((R.deathTemp - s.temp) / nextRate) + 1)} moves at this rate)` : s.fever < 0 ? ' (falling, the fall halves each move)' : '')]);
    f.push(['Sleep moves left', s.sleep === 0 ? 'awake' : String(s.sleep)]);
    f.push(['Wins if temp ≤', R.winTemp + '°, no incisions, bleeding or bones' + (s.d.nofix && knowsDiag() ? '' : ', problem fixed')]);
    if ($('xray').value !== '1') { f.splice(3, 3); f.unshift(['Hidden numbers', 'off: turn on “Hidden numbers” to see pulse, sleep and fever maths']); }
    $('facts').innerHTML = f.map(([a, b]) => `<span>${a}</span><span>${esc(b)}</span>`).join('');
  }
  function renderStats() {
    const t = totals;
    $('stats').innerHTML = [['Surgeries finished', t.played], ['Won', t.played ? `${t.won} (${pct(t.won / t.played)})` : '0'],
      ['Moves matching the best move', t.moves ? `${t.best}/${t.moves} (${pct(t.best / t.moves)})` : '—'],
      ['Average win chance given up per move', t.moves ? pct(t.lost / t.moves) : '—']]
      .map(([a, b]) => `<span>${a}</span><span>${b}</span>`).join('');
  }
  function renderOutcomePrompt() {
    const el = $('outcome');
    if (!pending) { el.style.display = 'none'; return; }
    const t = pending.tool, b = belief();
    const diags = [...new Set(b.map((c) => c.s.d.key))], conds = [...new Set(b.map((c) => c.s.cond))];
    let h = `<b>${S.TOOL_NAMES[t]}</b> — what did the game do?`;
    if ((t === 'ultrasound' || t === 'labkit') && diags.length > 1)
      h += `<label>It revealed <select id="oDiag">${diags.map((k) => `<option value="${k}">${esc(S.DIAGNOSES[k].name)}</option>`).join('')}</select></label>`;
    if ((t === 'ultrasound' || t === 'labkit') && conds.length > 1)
      h += `<label>Extra condition shown <select id="oCond">${conds.map((k) => `<option value="${k}">${S.CONDITIONS[k].name}</option>`).join('')}</select></label>`;
    const pv = view(), guess = S.labels(pv).visKey;
    h += `<label title="Leave on the model's guess if the game agrees">View after the move <select id="oVis"><option value="">as predicted (${guess === 'blind' ? "can't see" : guess === 'hard' ? 'hard to see' : 'clear'})</option>` +
      '<option value="clear">clear</option><option value="hard">hard to see</option><option value="blind">can’t see</option></select></label>' +
      (t !== 'sponge' ? '<label title="Only if it failed: the number in [Skill Fail (N%)]. It tells the trainer exactly how dirty the view was.">Fail % shown <input id="oPct" type="number" min="0" max="100" style="width:70px"></label>' : '');
    h += '<label style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" id="oHeart"> heart stopped this move</label>' +
      '<button class="primary" id="oOk">It worked</button><button id="oFail">Skill fail</button><button id="oCancel">Cancel</button>';
    el.innerHTML = h; el.style.display = 'flex';
    $('oOk').onclick = () => confirmLive(false);
    $('oFail').onclick = () => confirmLive(true);
    $('oCancel').onclick = () => { pending = null; totals.moves--; render(); };
  }

  // ---- wiring ----
  $('tray').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && b.dataset.t) clickTool(b.dataset.t); });
  $('new').onclick = newSession;
  $('mode').onchange = () => {
    const live = $('mode').value === 'live';
    $('diagWrap').classList.toggle('hidden', live); $('sigWrap').classList.toggle('hidden', !live);
    newSession();
  };
  for (const id of ['diag', 'sig', 'cond', 'role', 'boost', 'shown', 'heart']) $(id).onchange = newSession;
  $('coach').onchange = () => { render(); renderAdvisor(); };
  $('xray').onchange = render;
  fillSelects();
  $('role').innerHTML = STEADY.map((p, i) => `<option value="${i}">${i}${p ? ` (−${p} pts)` : ''}</option>`).join('');
  $('role').value = '1'; // this player's Surgeon role level
  newSession();
})();
