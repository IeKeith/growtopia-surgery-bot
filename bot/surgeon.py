"""Plays Growtopia surgeries by itself: wrenches a Surg-E in reach, reads the surgery window, picks the tool with the
best odds (app/solver.js, through bot/brain.js) and clicks it. Everything runs on this computer, offline.

    python bot/surgeon.py                 one surgery, careful (every piece of text read fresh, 0.5 s pause a move)
    python bot/surgeon.py -n 20 --fast    twenty surgeries at full speed, using the text pieces learned so far
    python bot/surgeon.py --watch         reads and advises only: no clicks at all

Hold F8 to stop at once, or F9 to finish the surgery in hand and then stop. Clicks go straight to the game window, so the mouse pointer and keyboard stay
free; the game window only has to stay visible on screen (the bot pauses while something covers it).
"""
import argparse, json, os, subprocess, sys, time
import cv2
import numpy as np
import win32con

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import win, vision, world

STOP_KEY = win32con.VK_F8          # hold: stop at once
LAST_KEY = win32con.VK_F9          # hold: finish the surgery in hand, then stop


class Brain:
    def __init__(self):
        self.p = subprocess.Popen(['node', os.path.join(HERE, 'brain.js')], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  text=True, encoding='utf8', bufsize=1)

    def ask(self, **m):
        self.p.stdin.write(json.dumps(m) + '\n')
        self.p.stdin.flush()
        out = json.loads(self.p.stdout.readline())
        if 'error' in out:
            raise RuntimeError(out['error'])
        return out


class Stop(Exception):
    pass


class Bot:
    def __init__(self, a):
        self.a = a
        self.h = win.find_window()
        self.pieces = vision.Pieces()
        self.brain = Brain()
        self.dir = os.path.join(HERE, 'runs', time.strftime('%Y%m%d-%H%M%S'))
        os.makedirs(self.dir, exist_ok=True)
        os.makedirs(os.path.join(HERE, 'learned'), exist_ok=True)
        self.log = open(os.path.join(self.dir, 'moves.jsonl'), 'a', encoding='utf8')
        self.n_frame = 0
        self.last = False
        self.stats = {'surgeries': 0, 'won': 0, 'lost': 0, 'cut off': 0, 'unknown': 0, 'moves': 0, 'read_s': 0.0, 'think_s': 0.0, 'wait_s': 0.0}

    # ---- basics ----
    def say(self, *t):
        print(time.strftime('%H:%M:%S'), *t, flush=True)

    def check(self):
        if win.key_down(STOP_KEY):
            raise Stop('F8 held')
        if win.key_down(LAST_KEY) and not self.last:
            self.last = True
            self.say('F9: this is the last surgery')
        # the same from outside the game: create bot/LAST (deleted when seen), so no key has to reach the game
        last = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'LAST')
        if os.path.exists(last) and not self.last:
            os.remove(last)
            self.last = True
            self.say('bot/LAST found: this is the last surgery')

    def visible(self):
        """Waits while another window covers the game: the picture is copied off the screen."""
        told = False
        while win.covered(self.h):
            if not told:
                self.say('the game window is covered or minimised: waiting (hold F8 to stop)')
                told = True
            self.check()
            time.sleep(0.5)
        if told:
            time.sleep(0.3)
        return told

    def grab(self):
        self.visible()
        return win.grab_screen(self.h)

    def click(self, x, y, what):
        """Clicks by message to the game window: the real mouse pointer is not touched."""
        self.check()
        if self.a.watch:
            self.say(f'   [watch only] would click {what} at {int(x)},{int(y)}')
            return
        win.post_click(self.h, x, y)

    def keep(self, frame, tag):
        self.n_frame += 1
        name = f'{self.n_frame:05d}-{tag}.jpg'
        cv2.imwrite(os.path.join(self.dir, name), frame, [cv2.IMWRITE_JPEG_QUALITY, 88])
        return name

    def note(self, **k):
        self.log.write(json.dumps(k) + '\n')
        self.log.flush()

    # ---- reading ----
    def settled(self, timeout, after_click=False, gone_after=1.6):
        """Waits for a surgery window that is fully drawn and reads it.
        after_click: the game answers every move by closing the window and opening a new one, so the tool tray must
        first be seen to vanish; only a window that comes after that is the answer to the move.
        A window is ready when all three tray rows are drawn and the picture has stopped changing.
        Returns (reading, frame); (None, frame) when no window has been there for gone_after seconds;
        ('stuck', frame) when the tray never vanished (the click did not register); ('timeout', frame)."""
        t0 = time.time()
        self.t_changed = self.t_first = None
        self.trace = []
        vanished = not after_click
        last_small, still_n, first_missing, whole_since, miss = None, 0, None, None, 0
        while time.time() - t0 < timeout:
            self.check()
            f = self.grab()
            now = time.time()
            z = f.shape[1] / 1024.0
            tray = vision.grid.find_tray(f, z)
            if not vanished:
                miss = miss + 1 if tray is None else 0
                if miss >= 3:                              # three looks in a row: one odd frame must not count as the answer
                    vanished = True
                    self.t_changed = now - t0
                    first_missing = now
                elif now - t0 > 4.0:
                    return 'stuck', f
                else:
                    time.sleep(0.01)
                continue
            if tray is None:
                first_missing = first_missing or now
                if now - first_missing > gone_after:
                    return None, f
                last_small, still_n = None, 0
                time.sleep(0.01)
                continue
            first_missing = None
            if self.t_first is None:
                self.t_first = now - t0
            # the text of the window as a black-and-white mask: unlike the picture as a whole it ignores what moves behind
            left, top = tray[(0, 0)][0] - 56 * z, tray[(0, 0)][1] - 34 * z
            sm = f[int(max(0, top - 430 * z)):int(max(1, top)), int(max(0, left)):int(f.shape[1] - left)].max(2) > 186
            dd = 1.0 if last_small is None or last_small.shape != sm.shape else float((sm != last_small).sum()) / max(1, int(sm.sum()))
            last_small = sm
            # a tall window leaves the third row cut by its own bottom edge, which sits about 34 units above the screen's
            whole = tray['rows_seen'] == 3 or tray[(0, 2)][1] + 34 * z > f.shape[0] - 60 * z
            still_n = still_n + 1 if (dd < 0.02 and whole) else 0
            whole_since = (whole_since or now) if whole else None
            if still_n < 2 and not (whole_since and now - whole_since > 0.7):   # things moving behind the window must not hold it up

                time.sleep(0.01)
                continue
            o = vision.read(f, self.pieces)
            if o is None or not o.get('ok'):
                if o and o.get('scrolled') and still_n >= 6:        # scrolled so far the readout is cut: pull it back down
                    win.post_drag(self.h, f.shape[1] * 0.5, f.shape[0] * 0.35, f.shape[0] * 0.8)
                    still_n = 0
                    time.sleep(0.3)
                time.sleep(0.03)
                continue
            return o, f
        return 'timeout', self.grab()

    @staticmethod
    def small(f):
        h, w = f.shape[:2]
        c = f[int(h * 0.04):int(h * 0.96), int(w * 0.1):int(w * 0.9)]
        return cv2.resize(cv2.cvtColor(c, cv2.COLOR_BGR2GRAY), (128, 110), interpolation=cv2.INTER_AREA).astype(np.float32)

    # ---- between surgeries ----
    def open_surgery(self):
        """From the world view to the first surgery window. Returns its reading."""
        o, f = self.settled(1.0, gone_after=0.5)
        if isinstance(o, dict):
            return o, f                                    # a surgery is already open
        o = self.confirm()                                 # an "are you sure" box left open (its yellow Cancel button
        if o is not None:                                  # can pass for the selected wrench slot, 7 December 2026)
            return o
        wrench_tries, bad, closes, blind_walks, covered_right, tag_misses, no_box = 0, set(), 0, 0, 0, 0, 0
        for attempt in range(60):
            self.check()
            f = self.grab()
            held = world.wrench_selected(f)
            slot = world.wrench_slot(f)
            if not held and slot is not None:
                o = self.confirm()                         # a confirm window covers the hotbar too
                if o is not None:
                    return o
                x = world.close_button(self.grab())
                if x:
                    self.say('closing a window that is not the surgery')
                    self.click(x[0], x[1], 'X')
                    time.sleep(0.7)
                    continue
                if not world.surges(f) or wrench_tries >= 2:
                    raise Stop('this does not look like the world view with Surg-Es and the wrench in the first hotbar slot')
                wrench_tries += 1
                self.say('selecting the wrench')
                self.click(*slot, 'wrench')
                time.sleep(0.5)
                continue
            # zoom-proof: the tile size is measured from the dummy grid and the player found by the name tag
            found, pitch = world.surges_over_time(self.grab)
            if slot is None and not any(s[2] for s in found):
                o = self.confirm()
                if o is not None:
                    return o
                x = world.close_button(self.grab())
                if x and closes < 3:                       # the player's own menu, say: it hides the hotbar and the markers
                    closes += 1
                    self.say('closing a window that is not the surgery')
                    self.click(x[0], x[1], 'X')
                    time.sleep(0.7)
                    continue
                # the Surg-Es may only be out of reach (the ones round the player all used): walk toward the nearest a
                # few steps before deciding the wrench is not held
                blind_walks += 1
                if blind_walks > 4:
                    raise Stop('no hotbar on screen and no wrench markers after walking: hold the wrench (or show the hotbar) and start again')
            if not pitch:
                raise Stop('too few Surg-Es on screen to tell the zoom')
            me = self.find_me()
            if me is None:
                o = self.confirm()                         # a late box covers the name tag too
                if o is not None:
                    return o
            if me is None and tag_misses < 2 and not self.a.watch:
                # the sparkles and the held item drawn over the tag can hide it for a few seconds (7 December 2026):
                # a step to the right moves the picture round it
                tag_misses += 1
                self.say("the player's name tag cannot be read: stepping right and looking again")
                win.post_key(self.h, ord('D'), 0.13)
                time.sleep(0.6)
                continue
            if me is None:
                raise Stop("cannot find the player's name tag over the character, so the player's row is unknown")
            H, W = f.shape[:2]
            k = pitch / world.NORMAL_PITCH
            cx, cy = me[0], me[1] + 0.6 * pitch + 22 * k    # click point of the dummy row the player stands in
            # only the three rows the player can face: the player's own level and the two above it, never the rows below
            found = [s for s in found if cy - 2.5 * pitch < s[1] < cy + 0.5 * pitch]
            marked = [s for s in found if s[2] and (round(s[0] / 40), round(s[1] / 40)) not in bad]
            # a click on or beside the player and the name above it opens the player's own menu: leave those dummies alone.
            # The body scales with the zoom but the name tag and its badges do not (about 170 px either side of its
            # centre at any zoom): zoomed out, a dummy 1.8 tiles away still sat under the tag (6 December 2026).
            z = W / 1280.0
            zx = max(1.8 * pitch, 175 * z)
            top = min(cy - 1.8 * pitch, me[1] - 50 * z)
            clear = [s for s in marked if abs(s[0] - cx) > zx or not (top < s[1] < cy + 0.6 * pitch)]
            if clear:
                # of those, the one furthest from the player, on the right side when there is one (the user wants the
                # bot to work its way right, 7 December 2026)
                side = [s for s in clear if s[0] > cx] or clear
                x, y, _, _ = max(side, key=lambda s: abs(s[0] - cx) + 1.5 * abs(s[1] - cy))
                self.say(f'wrenching the Surg-E at {x},{y} ({len(clear)} to choose from; tile {pitch:.0f} px, player row at {cx:.0f},{cy:.0f})')
                self.click(x, y, 'Surg-E')
                # the game can be slow to answer a wrench (7 December 2026: the box came after the bot had given up)
                t_click = time.time()
                o = None
                while o is None and time.time() - t_click < 5.0:
                    time.sleep(0.4)
                    o = self.confirm()
                if o is not None:
                    return o
                self.say('   no confirm window after the click: leaving that one')
                bad.add((round(x / 40), round(y / 40)))
                no_box += 1
                if no_box >= 3:
                    raise Stop('three Surg-Es in a row gave no "are you sure" box: the game is not offering surgery (malpractice or a window in the way?)')
                continue
            if self.a.watch:
                raise Stop('no Surg-E to wrench without walking (watch only)')
            if marked:
                # in reach but covered by the player: step right (new dummies come into reach that way); after two
                # right steps that did not help (a wall, say), step left
                covered_right += 1
                way = 'D' if covered_right <= 2 else 'A'
                self.say(f'the Surg-E in reach is covered by the player: stepping {"left" if way == "A" else "right"}')
            else:
                if not found:
                    o = self.confirm()                     # a box that came late hides the dummies (7 December 2026)
                    if o is not None:
                        return o
                    raise Stop("no Surg-E left on the player's level or the two rows above it")
                right = [s for s in found if s[0] > cx]
                x = min(right or found, key=lambda s: abs(s[0] - cx))[0]
                way = 'D' if x > cx else 'A'
                self.say(f'no Surg-E in reach on these rows: stepping {"right" if way == "D" else "left"}')
            win.post_key(self.h, ord(way), 0.13)
            bad.clear()
            time.sleep(0.4)
        raise Stop('could not open a surgery')

    def find_me(self):
        """The player's name tag (x, y), reading the name off the top-left box the first time."""
        if not getattr(self, 'me_name', None):
            names = [world.player_name(self.grab(), vision.ocr()) for _ in range(3)]
            names = [n for n in names if n]
            if not names:
                return None
            # the box is read short now and then ("AirC"): keep the longest reading, and the full name seen before
            # when this reading is the start of it
            # the box is read with a letter wrong now and then ("AirC", "AirCafcher"): a name seen before wins when the
            # reading is close to it (or the start of it); a new name is kept only when two readings agree
            store = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'learned', 'player_name.txt')
            old = open(store, encoding='utf8').read().strip() if os.path.exists(store) else ''
            best = max(names, key=lambda n: (names.count(n), len(n)))
            if old and any(world.similar(n, old) or old.lower().startswith(n.lower()) for n in names):
                best = old
            elif names.count(best) >= 2 and len(best) >= 3:
                open(store, 'w', encoding='utf8').write(best)
            else:
                return None
            self.me_name = best
            self.say(f'player name: {self.me_name}')
        return world.find_player(self.grab, vision.ocr(), self.me_name)

    def confirm(self):
        """Presses Okay on the "are you sure" window and returns the first surgery reading, or None if it is not there."""
        for _ in range(4):
            f = self.grab()
            okay, text = world.confirm_dialog(f, vision.ocr())
            if okay:
                self.click(okay[0], okay[1], 'Okay')
                o, f = self.settled(6.0, gone_after=5.0)
                return (o, f) if isinstance(o, dict) else None
            if 'performsurgery' not in text and 'anatomicaldummy' not in text:
                return None
            time.sleep(0.25)                               # the window is there but still fading in
        return None

    # ---- one surgery ----
    def surgery(self):
        a = self.a
        o, f = self.open_surgery()
        self.stats['surgeries'] += 1
        n = self.stats['surgeries']
        if not o.get('start'):
            self.say('joined a surgery that is already under way: the hidden numbers are estimates')
        res = self.brain.ask(cmd='start', obs=self.obs(o))
        self.say(f'surgery {n}: {o["pulse"]}, {o["temp"]}, {o["site"]}, bleeding "{o["bleed"]}", fever "{o["fever"]}" -> could be {", ".join(res["possible"])}')
        self.note(surgery=n, event='start', obs=self.obs(o), frame=self.keep(f, f's{n}-start'), possible=res['possible'])
        move, retries = 0, 0
        while True:
            t0 = time.time()
            ch = self.brain.ask(cmd='choose', buttons=o['buttons'])
            self.stats['think_s'] += time.time() - t0
            tool = ch.get('tool')
            if not tool or tool not in o['click']:
                self.keep(f, f's{n}-nochoice')
                raise Stop(f'no usable tool (brain said {tool}, buttons {o["buttons"]})')
            if tool == 'scalpel' and o['status'] in ('Awake', '?'):
                raise Stop('refusing to cut an awake patient')
            top = ', '.join(f'{r["tool"]} {100 * r["win"]:.1f}%' for r in ch.get('ranked', [])[:4] if r.get('win') is not None)
            move += 1
            self.say(f'  {move}. {tool:11s} [{o["status"]}, {o["temp"]}, cuts {o["inc"]}, view {o["vis"]}] {top or ch.get("why", "")}')
            if a.watch:
                raise Stop('watch only: stopping before the first click')
            if not a.fast:
                time.sleep(a.pause)
            before = f
            x, y = o['click'][tool]
            if y + 8 * f.shape[1] / 1024 > f.shape[0] - 36 * f.shape[1] / 1024:   # the button is hidden below the window's edge: scroll to it
                self.say('     scrolling down to reach', tool)
                win.post_drag(self.h, f.shape[1] * 0.5, f.shape[0] * 0.8, f.shape[0] * 0.3)
                o, f = self.settled(3.0)
                if not isinstance(o, dict) or tool not in o['click']:
                    self.keep(f, f's{n}-scroll')
                    raise Stop('could not scroll to the button')
                before = f
                x, y = o['click'][tool]
            self.click(x, y, tool)
            t0 = time.time()
            o2, f2 = self.settled(8.0, after_click=True)
            self.stats['wait_s'] += time.time() - t0
            self.timing = (round(self.t_changed or 0, 2), round(self.t_first or 0, 2), round(time.time() - t0, 2))
            if o2 == 'stuck':
                retries += 1
                move -= 1
                if retries > 3:
                    self.keep(f2, f's{n}-stuck')
                    raise Stop('the click is not registering')
                okey = o['key']
                o, f = self.settled(3.0)
                if not isinstance(o, dict):
                    raise Stop('lost the surgery window after a click that did not register')
                if o['key'] != okey:
                    self.keep(f, f's{n}-changed-unseen')
                    raise Stop('the window changed without the bot seeing the move: stopping rather than guess')
                self.say('     the window did not react: clicking again')
                continue
            retries = 0
            self.stats['moves'] += 1
            if o2 is None:                                 # window gone: the surgery is over, unless it comes back
                # (7 December 2026: the tray went unseen for 1.6 s after a stitch while the surgery went on, and the
                # bot counted one patient as two and lost the hidden numbers)
                o3, f3 = self.settled(2.5, gone_after=2.5)
                if not isinstance(o3, dict):
                    # the heart was stopped going into a move that was not a working Defibrillator: the patient died
                    # even when the death message is missed (7 December 2026: read as "unknown" and the bot went on)
                    dead = 'heart' in str(o.get('status') or '').lower() and 'stop' in str(o.get('status') or '').lower() and tool != 'defib'
                    return self.finish(n, move, tool, f2, dead)
                self.say('     the surgery window came back: the surgery goes on')
                self.note(surgery=n, event='window-back', frame=self.keep(f3, f's{n}-m{move}-back'))
                o2, f2 = o3, f3
            if o2 == 'timeout':
                self.keep(f2, f's{n}-timeout')
                raise Stop('the surgery window never settled')
            # careful mode: read the same picture again with nothing remembered and compare
            if not a.fast:
                fresh = vision.read(f2, None, full=True)
                if fresh and fresh.get('ok') and self.obs(fresh) != self.obs(o2):
                    diff = {k: (v, self.obs(fresh).get(k)) for k, v in self.obs(o2).items() if self.obs(fresh).get(k) != v}
                    self.say('     remembered pieces and a fresh read disagree:', diff)
                    self.note(surgery=n, event='read-mismatch', diff=str(diff), frame=self.keep(f2, f's{n}-mismatch'))
                    o2 = dict(o2, **{k: fresh[k] for k in fresh if k not in ('click', 'busy')})
            done = o2.get('tool') or tool
            if o2.get('tool') and o2['tool'] != tool:
                self.say(f'     the game reports {o2["tool"]}, not {tool}')
            # a number no candidate expects is more likely a misread than a surprise: read the picture again from scratch
            exp = self.brain.ask(cmd='peek', tool=done, failed=o2['failed'], heart=o2['heartStoppedNow'])
            odd_t = o2['temp'] is None or all(abs(o2['temp'] - t) > 0.011 for t in exp['temps'])
            odd_i = o2['inc'] not in exp['incs']
            if (odd_t or odd_i or o2['failed']) and a.fast:
                fresh = vision.read(f2, None, full=True)
                if fresh and fresh.get('ok'):
                    for k in ('temp', 'inc', 'broken', 'shattered', 'fail', 'failed', 'status', 'pulse', 'site'):
                        if fresh.get(k) != o2.get(k):
                            self.say(f'     re-read {k}: {o2.get(k)} -> {fresh.get(k)}')
                            self.note(surgery=n, event='re-read', field=k, was=o2.get(k), now=fresh.get(k))
                            o2[k] = fresh[k]
            res = self.brain.ask(cmd='move', tool=done, obs=self.obs(o2))
            lead = res['lead']
            flags = ('  SKILL FAIL %s%%' % o2['fail'] if o2['failed'] else '') + ('  HEART STOPPED' if o2['heartStoppedNow'] else '')
            if flags or res['notes']:
                self.say(f'    {flags} {"; ".join(res["notes"])}')
            self.note(surgery=n, move=move, tool=done, clicked=tool, choice=ch, obs=self.obs(o2), rows=o2['rows'], lead=lead,
                      notes=res['notes'], timing=self.timing, frame=self.keep(f2, f's{n}-m{move}-{done}'))
            o, f = o2, f2

    def finish(self, n, move, tool, f, dead=False):
        # A win always shows an "awarded you ..." message; a death shows none (the Surg-E blows up with a
        # break sound, per the player), so keep reading for a few seconds and call a silent end a loss.
        t_end = time.time() + 3.0
        time.sleep(0.6)
        while True:
            f = self.grab()
            words = ' '.join(w[0] for w in world.find_words(f[:int(f.shape[0] * 0.5)], vision.ocr())).lower()
            flat = words.replace(' ', '')
            end = 'cut off' if 'brokenheart' in flat or 'letaloneperform' in flat else \
                  'lost' if any(k in flat for k in ('revoked', 'malpractice', 'succumbed', 'bledout', 'resuscitat', 'permanently')) else \
                  'won' if any(k in flat for k in ('yougot', 'caduceus', 'triumph', 'likethat', 'successful', 'recovery', 'savedtheir',
                                                     'theirrobot', 'somebodyleft', 'awardedyou', 'youdeserve', 'giveyou',
                                                     'inthispatient', 'lasttimethey', 'hippocratic', 'deserve')) else 'unknown'
            if end != 'unknown' or time.time() > t_end:
                break
            time.sleep(0.4)
        if end == 'unknown':
            self.say('   no win message after the surgery window closed: counted as a death')
            end = 'lost'
        if dead and end != 'cut off':
            end = 'lost'
        self.stats[end] += 1
        self.say(f'surgery {n} over after {move} moves, last tool {tool}: {end}')
        self.note(surgery=n, event='end', moves=move, last=tool, result=end, text=words[:400], frame=self.keep(f, f's{n}-end-{end}'))
        self.pieces.save()
        return end

    @staticmethod
    def obs(o):
        keys = ('start', 'temp', 'pulse', 'status', 'site', 'vis', 'inc', 'broken', 'shattered', 'bleed', 'fever', 'fail', 'failed',
                'heartStoppedNow', 'woke', 'flail', 'cond', 'diag', 'awakeBlue', 'buttons', 'bonesShown', 'condKnown', 'tool',
                'undiagnosed')
        return {k: o.get(k) for k in keys}

    def run(self):
        a = self.a
        self.say(f'log folder: {self.dir}; {len(self.pieces)} text pieces remembered; hold F8 to stop now, F9 to stop after this surgery')
        try:
            for _ in range(a.n):
                end = self.surgery()
                if end == 'cut off':
                    self.say('the game ended that surgery itself (Broken Heart): stopping, more would only waste Surg-Es')
                    break
                if end == 'unknown' and not a.keep_going:
                    self.say('stopping: the end of that surgery could not be read, so it may have been lost (use --keep-going to carry on)')
                    break
                if end == 'lost' and not a.keep_going:
                    self.say('stopping after a loss (use --keep-going to carry on)')
                    break
                if self.last:
                    break
                time.sleep(1.0)
        except Stop as e:
            self.say('stopped:', e)
        finally:
            self.pieces.save()
            s = self.stats
            m = max(1, s['moves'])
            self.say(f'{s["surgeries"]} surgeries: {s["won"]} won, {s["lost"]} lost, {s["cut off"]} cut off, {s["unknown"]} unknown; {s["moves"]} moves, '
                     f'{s["wait_s"] / m:.2f} s waiting and {s["think_s"] / m:.2f} s thinking a move; '
                     f'text pieces: {self.pieces.hits} remembered, {self.pieces.misses} read fresh ({len(self.pieces)} stored)')
            self.note(event='summary', **s)
            try:
                self.brain.p.kill()
            except Exception:
                pass


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('-n', type=int, default=1, help='how many surgeries')
    ap.add_argument('--fast', action='store_true', help='no pauses, trust the remembered text pieces')
    ap.add_argument('--pause', type=float, default=0.5, help='seconds to wait before each click when not --fast')
    ap.add_argument('--watch', action='store_true', help='read and advise only, never click')
    ap.add_argument('--keep-going', action='store_true', help='do not stop after a lost surgery')
    Bot(ap.parse_args()).run()
