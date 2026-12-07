"""Reads a screen recording of Growtopia surgery and writes one entry per move.

Usage: python tools/read_clip.py clips/surgery-001.mp4 logs/surgery-001.json
Needs opencv-python, numpy and rapidocr_onnxruntime. Runs locally; only reads the video file.
Only the surgery window is kept: chat and other players' names are dropped.
"""
import json, os, re, sys
from concurrent.futures import ProcessPoolExecutor
import cv2
import numpy as np
from rapidocr_onnxruntime import RapidOCR

# message fragment (spaces and punctuation removed, lower case) -> tool
OK = [('moppedup', 'sponge'), ('alreadyclean', 'sponge'), ('shockedthepatient', 'defib'), ('stitchedupan', 'stitches'),
      ('bandagedsome', 'stitches'), ('neatincision', 'scalpel'), ('vitalorgan', 'scalpel'), ('youscannedthepatient', 'ultrasound'),
      ('performedlabwork', 'labkit'), ('usedantibiotics', 'antibiotics'), ('transfusedseveral', 'transfusion'),
      ('splinteda', 'splint'), ('pinnedashattered', 'pins'), ('clampedsome', 'clamp'), ('disinfected', 'antiseptic'),
      ('fallsintoadeepsleep', 'anesthetic')]
FAIL = [('electrocuted', 'defib'), ('eatthesponge', 'sponge'), ('inhalingall', 'anesthetic'), ('tiedyourselfup', 'stitches'),
        ('nastyscar', 'scalpel'), ('scannedthenurse', 'ultrasound'), ('spilledantiseptic', 'antiseptic'), ('screwedit', 'fixit'),
        ('contaminated', 'labkit'), ('wrongmedication', 'antibiotics'), ('spilledblood', 'transfusion'), ('cutthepatient', 'splint'),
        ('jabbed', 'pins'), ('clampfell', 'clamp'), ('clampedyour', 'clamp')]
ICONS = ('sponge', 'anesthetic', 'antiseptic', 'defibrillator')
def squash(t):
    s = re.sub(r'[^a-z0-9%]', '', t.lower().replace('0f', 'of'))
    s = re.sub(r'o[pg][eo][rt][aod][tflia1]{1,3}onsi', 'operationsi', s)     # "Operatlon", "Operafion", "Operalion"...
    s = re.sub(r's[tfl1][ao][tfl1i][uvo]s', 'status', s)                       # "Stafus", "Slatus", "Staius"
    s = re.sub(r'p[uv][il1]se', 'pulse', s)
    # a small game window cuts the left edge of a wide panel: "mp: 105.2", "cisions: 0", "lse: Strong"
    s = re.sub(r'^[a-z]{0,2}mp(?=\d{2,3}(?:\d|operation))', 'temp', s)
    s = re.sub(r'^[a-z]{0,3}sions(?=[0-9oiltz:]|bones|$)', 'incisions', s)
    s = re.sub(r'^[a-z]{0,2}[l1]se(?=strong|steady|weak|extremely)', 'pulse', s)
    return re.sub(r'i[nh]c[il1]?s[il1]?ons', 'incisions', s)          # "ihcisions", "incsions"


def site_of(s):
    """The site word after "Operation site:", allowing for the reader's usual misspellings of the red "Unsanitary"."""
    s = s.split('operationsi', 1)[-1]
    if re.search(r'notsan|san[il1]?[tf][il1]?zed', s):
        return 'Not sanitized'
    if re.search(r'[uvwl][il1]?nclea|uncled|clagn|claan', s):
        return 'Unclean'
    if re.search(r'unsan|[uvwl]n?s[aogbe]n|n[il1]?[tlf]?ary|[il1]ary|[il1]ory|[il1]tery|[il1]any|hary|n[il1]tar', s):
        return 'Unsanitary'
    return 'Clean' if 'clean' in s else '?'


def status_of(s):
    """The word after "Status:", allowing for misreadings of the red "Awake" and "Heart stopped!"."""
    s = s.split('status', 1)[-1]
    for k, n in ((r'he.{0,4}s[thl][oa]p|heartst|h.{1,4}s[thl]opp', 'Heart stopped!'), (r'c[ao]m[il1]ng|coming', 'Coming to'), (r'nearco|coma', 'Near coma'),
                 (r'[uv]n?con|nconsc|consc', 'Unconscious'), (r'^.?a[iw]{1,2}[a-z]{0,3}k|^aw|^awa', 'Awake')):
        if re.search(k, s):
            return n
    return '?'


FIST = cv2.imread(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fist.png'))
FIST_DESKTOP = cv2.resize(FIST, None, fx=1.351, fy=1.351, interpolation=cv2.INTER_CUBIC)


def panel(f):
    """Phone recordings are wide and the surgery window slides around: find its fist icon and move the window to where desktop clips have it."""
    if f is None:
        return f
    if f.shape[1] < 1200:
        # desktop clips: a smaller game window puts the surgery window elsewhere; move it only when it is clearly off (clips 1-6 are within 15 px)
        _, score, _, (x, y) = cv2.minMaxLoc(cv2.matchTemplate(f[:250, :500], FIST_DESKTOP, cv2.TM_CCOEFF_NORMED))
        if score < .8 or abs(x - 130) + abs(y - 55) < 40:
            if f.shape[1] < 950:                      # a small recording with no window open: same canvas size as the moved frames
                return cv2.copyMakeBorder(f, 0, max(0, 768 - f.shape[0]), 0, 1016 - f.shape[1], cv2.BORDER_CONSTANT)[:768]
            return f
        size = (1016, 768) if f.shape[1] < 950 else (f.shape[1], f.shape[0])   # every frame of a clip must come out the same size
        return cv2.warpAffine(f, np.float32([[1, 0, 130 - x], [0, 1, 55 - y]]), size, borderMode=cv2.BORDER_REPLICATE)
    _, score, _, (x, y) = cv2.minMaxLoc(cv2.matchTemplate(f[:200, 100:450], FIST, cv2.TM_CCOEFF_NORMED))
    z = 1.351
    move = (130 - z * (x + 100), 58 - z * y) if score > .8 else (0, 0)
    return cv2.warpAffine(f, np.float32([[z, 0, move[0]], [0, z, move[1]]]), (1480, 768), flags=cv2.INTER_CUBIC)


def keyframes_phone(c, fps):
    """Phone clips: every move redraws the window's text in a burst of 2-4 frames, and moves are at least a second apart.
    Reads two frames between each pair of bursts (the middle and the settled end), and every 0.5 s while no window is open."""
    sig, on = [], []
    while True:
        ok, f = c.read()
        if not ok:
            break
        _, score, _, (x, y) = cv2.minMaxLoc(cv2.matchTemplate(f[:200, 100:450], FIST, cv2.TM_CCOEFF_NORMED))
        g = f[y + 28:y + 250, x + 100:x + 1100].max(2) if score > .8 else np.zeros((222, 1000), np.uint8)
        sig.append(cv2.resize((g > 185).astype(np.uint8) * 255, (250, 111), interpolation=cv2.INTER_AREA).astype(np.int16))
        on.append(score > .8)
    d = [0] + [int((abs(a - b) > 90).sum()) for a, b in zip(sig, sig[1:])]
    cuts, last = [], -99                      # one cut per burst: frames of a burst are less than 0.3 s apart
    for i in range(len(d)):
        if d[i] > 1000:
            if i - last > 8:
                cuts.append(i)
            last = i
    keep = set()
    for a, b in zip([0] + cuts, cuts + [len(d)]):
        if b - a > 6:
            keep |= {(a + b) // 2, b - 2}
    keep |= {i for i in range(0, len(d), int(fps * .5)) if not on[i]}
    return sorted(keep), fps, cuts


def keyframes(src):
    """Frame numbers just before each change of the surgery window."""
    c, prev, d, ms = cv2.VideoCapture(src), None, [], []
    fps = c.get(cv2.CAP_PROP_FPS)
    if c.get(cv2.CAP_PROP_FRAME_WIDTH) >= 1200:
        return keyframes_phone(c, fps)       # frames, fps and the frame numbers where each new screen starts
    while True:
        ok, f = c.read()
        if not ok:
            break
        f = panel(f)
        g = f.max(2)[int(f.shape[0] * .04):int(f.shape[0] * .9)]
        m = cv2.resize((g > 205).astype(np.uint8) * 255, (round(f.shape[1] * .252), 168), interpolation=cv2.INTER_AREA).astype(np.int16)
        d.append(0 if prev is None else int((abs(m - prev) > 90).sum()))
        prev = m
        ms.append(m.astype(np.uint8))
    runs, last = [], -99
    for i in np.where(np.array(d) > 700)[0]:
        if i - last > 8:
            runs.append([i, i])
        else:
            runs[-1][1] = i
        last = i
    out = []
    for k, (a, b) in enumerate(runs):
        e = runs[k + 1][0] if k + 1 < len(runs) else len(d)
        out.append(int(max(b + 3, min(e - 4, len(d) - 2))))
    # quick clicks can merge two changes into one, so also look every 0.4 seconds
    # (skipping those that look the same as the last one read)
    keep, seen, must = [], None, set(out)
    for i in sorted(must | set(range(0, len(d), int(fps * .4)))):
        if i in must or seen is None or int((abs(ms[i].astype(np.int16) - seen) > 90).sum()) > 150:
            keep.append(i)
            seen = ms[i].astype(np.int16)
    return keep, fps, None


def rows_of(ocr, f):
    r, _ = ocr(cv2.resize(f, None, fx=1.5, fy=1.5, interpolation=cv2.INTER_CUBIC))
    rows = []
    for y, x, s in sorted((b[0][0][1], b[0][0][0], b[1]) for b in (r or [])):
        if rows and abs(rows[-1][0] - y) < 18:
            rows[-1][1].append((x, s))
        else:
            rows.append([y, [(x, s)]])
    return [[round(y / 1.5), ' '.join(s for _, s in sorted(q))] for y, q in rows]


def view_of(f, rows):
    """The view line by colour (orange = hard to see, red = blind): the text reader often skips that line."""
    y = next((y for y, s in rows if 'temp' in squash(s) and 'operation' in squash(s)), None)
    if y is None:
        return None
    b, g, r = [f[y + 28:y + 62, 100:700, k].astype(int) for k in range(3)]
    orange, red = int(((r > 190) & (g > 120) & (g < 215) & (b < 130) & (r - b > 90)).sum()), int(((r > 180) & (g < 90) & (b < 110)).sum())
    return 'hard' if orange > 350 and orange > red else 'blind' if red > 350 else 'clear'


def parse(rows):
    sq = [squash(r) for r in rows]
    inc = next((i for i, r in enumerate(sq) if 'incisions' in r), None)
    tmp = next((i for i, r in enumerate(sq) if 'temp' in r and 'operation' in r), None)
    if inc is None or tmp is None:
        return None
    end = next((i for i, r in enumerate(sq) if i > inc and sum(w in r for w in ICONS) and 'operating' not in r and 'mopped' not in r
                and 'skillfa' not in r and 'spilled' not in r and 'eatthe' not in r), len(sq))
    head, body = ''.join(sq[:inc + 1]), ''.join(sq[inc:end])
    sline = next((r for r in sq if 'pulse' in r and 'status' in r), '')
    o = {}
    o['pulse'] = next((n for k, n in (('extremely', 'Extremely weak'), ('strong', 'Strong'), ('steady', 'Steady'), ('weak', 'Weak')) if k in sline), '?')
    if not sline:                               # "Pulse:" read as a separate line: take the status from its own line
        sline = next((r for r in sq[:tmp] if re.match(r'.{0,5}status', r)), '')
        o['pulse'] = next((n for k, n in (('extremely', 'Extremely weak'), ('strong', 'Strong'), ('steady', 'Steady'), ('weak', 'Weak'))
                           if any(k in r for r in sq[:tmp] if 'pulse' in r)), '?')
    o['status'] = status_of(sline) if sline else '?'
    m = re.search(r'(\d{2,3}(?:\.\d+)?)', rows[tmp].split('emp', 1)[-1])
    o['temp'] = float(m.group(1)) if m else None
    o['site'] = site_of(sq[tmp])
    vis = ''.join(sq[tmp + 1:inc])
    o['vis'] = 'blind' if 'cantsee' in vis else 'hard' if 'hardtosee' in vis else 'clear'
    m = re.search(r'incisions[il:]?([0-9])', sq[inc]) or re.search(r'incisions([0-9oiltz])', sq[inc])   # "1" is often read as "l", "I" or "T"
    o['inc'] = int(m.group(1).translate(str.maketrans('oiltz', '01112'))) if m else None if sq[inc].endswith('incisions') else 0   # digit not read: unknown
    # the red counts are often misspelt ("brokcn", "shaffered", "shaitercd") and a "1" read as "T" or "l"
    bones = re.split(r'b[ao0][nm][eao]', sq[inc], maxsplit=1)[1:] or ['']      # no "Bones:" word: no bone counts
    b, s = re.search(r'([0-9ilt])br[o0][kh][eoca]n', sq[inc]), re.search(r'([0-9ilt])(?:sh|ha|sa)[a-z]{2}', bones[0])
    one = str.maketrans('ilt', '111')
    o['broken'], o['shattered'] = (int(x.group(1).translate(one)) if x else 0 for x in (b, s))
    o['bleed'] = ('very quickly' if 'veryquick' in body else 'slowly' if 'bloodslowly' in body else 'losing blood') if 'losingblood' in body else ''
    o['fever'] = ('rapidly' if 'rapidly' in body or 'tapidly' in body else 'slowly rising' if 'slowlyrising' in body else 'climbing') if 'feveris' in body else ''
    o['heart_stopped_now'] = 'hearthasstopped' in body
    o['woke'], o['flail'] = 'wakesup' in body, 'flails' in body
    o['start'] = 'preppedfor' in body
    f = re.search(r'skillfai?l+[^0-9]*(\d+)%', body)
    o['fail'] = int(f.group(1)) if f else None
    o['tool'] = None
    if not o['start']:
        o['tool'] = next((t for k, t in (FAIL if f else OK) if k in body), None)
    o['cond'] = next((n for k, n in (('hyperactive', 'hyper'), ('toughskin', 'tough'), ('resistantinf', 'resistant'),
                                     ('filthy', 'filthy'), ('hemophiliac', 'hemo')) if k in head), None)
    o['msg'] = sum(len(r) for r in sq[inc + 1:end] if 'losingblood' not in r and 'feveris' not in r)
    o['drawn'] = end < len(sq) and o['pulse'] != '?' and o['status'] != '?'
    o['headline'] = next((r for r in rows[:tmp] if re.search(r'patient (has|suff|had)|repaired|yanked|found the|exposed|grafted|access', r, re.I)), '')
    return o


STATE = ('temp', 'inc', 'broken', 'shattered')


def same_move(a, b):
    if any(a[k] != b[k] for k in STATE):
        return False
    if a['tool'] == b['tool']:   # a failed try and its repeat can share a temperature, but not a status
        return a['fail'] == b['fail'] or '?' in (a['status'], b['status']) or a['status'] == b['status']
    if not b['tool'] and not b['start']:          # message not readable: new move only if the whole window is drawn and a message is there
        return not (b['drawn'] and b['msg'] >= 8)
    return not a['tool'] and not a['start']       # the earlier reading was the unreadable one


def read_part(job):
    """Reads the text of one stretch of frames."""
    src, frames, threads = job
    cv2.setNumThreads(1)
    ocr, c, want, i, got = RapidOCR(intra_op_num_threads=threads, inter_op_num_threads=1), cv2.VideoCapture(src), set(frames), 0, []
    while i <= frames[-1]:
        if i in want:
            ok, f = c.read()
            if not ok:
                break
            f = panel(f)
            rows = rows_of(ocr, f)
            got.append((i, view_of(f, rows), [s for _, s in rows]))
        elif not c.grab():
            break
        i += 1
    return got


def read_text(src):
    frames, fps, cuts = keyframes(src)
    n = max(1, (os.cpu_count() or 2) // 2)
    size = max(1, len(frames) // (n * 2) + 1)
    jobs = [(src, frames[k:k + size], 1) for k in range(0, len(frames), size)]
    print(len(frames), 'frames,', n, 'workers', flush=True)
    text = []
    with ProcessPoolExecutor(n) as ex:
        for part in ex.map(read_part, jobs):
            text += part
            print(len(text), 'read', flush=True)
    return fps, text, cuts


def main(src, dst, cache=None):
    """cache: optional file that keeps the raw text, so the rules above can change without reading the video again."""
    if cache and os.path.exists(cache):
        fps, text = json.load(open(cache, encoding='utf8'))[:2]
    else:
        fps, text, cuts = read_text(src)
        if cache:
            json.dump([fps, text] + ([cuts] if cuts else []), open(cache, 'w', encoding='utf8'))
    out, surgery, asked = [], 0, False
    for i, view, rows in text:
        o = parse(rows)
        if o and view:
            o['vis'] = view
        if o and o['inc'] is None:
            o['inc'] = out[-1]['inc'] if out else 0
        if not o:
            asked = asked or any('anatomicaldummy' in squash(r) or 'performsurgeryonthis' in squash(r) for r in rows)
        elif o['temp'] is not None:
            o['t'] = round(i / fps, 1)
            if asked or not out or o['start'] and not out[-1]['start']:
                surgery += 1
                out.append({'surgery': surgery, **o})
            elif same_move(out[-1], o):
                if o['drawn'] or not out[-1]['drawn']:   # the last fully drawn reading wins
                    p = out[-1]
                    keep = {k: p[k] for k in ('tool', 'fail') if p[k] and not o[k]}
                    keep.update({k: p[k] for k in ('pulse', 'status', 'site') if o[k] == '?'})
                    keep.update({k: p[k] for k in ('heart_stopped_now', 'woke', 'flail', 'start', 'cond') if p[k]})
                    p.update({**o, **keep, 't': p['t'], 'msg': max(p['msg'], o['msg'])})
            else:
                out.append({'surgery': surgery, **o})
            asked = False
    for k, o in enumerate(out):
        if not o['tool'] and not o['start']:
            p = out[k - 1] if k and out[k - 1]['surgery'] == o['surgery'] else None
            o['tool'] = 'fixit' if not p else 'splint' if o['broken'] < p['broken'] else 'stitches' if o['inc'] < p['inc'] else 'fixit'
        del o['drawn'], o['msg']
    with open(dst, 'w', encoding='utf8') as h:
        h.write('[' + chr(10) + (',' + chr(10)).join(json.dumps(o) for o in out) + chr(10) + ']' + chr(10))
    print(len(out), 'screens,', surgery, 'surgeries ->', dst)


if __name__ == '__main__':
    main(*sys.argv[1:4])
