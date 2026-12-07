"""Saves one picture of the game and prints what the reader makes of it. Usage: python bot/peek.py [out.png]"""
import os, sys
import cv2
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import win, vision, world, grid

h = win.find_window()
f = win.grab_screen(h)
out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'runs', 'peek.png')
os.makedirs(os.path.dirname(out), exist_ok=True)
cv2.imwrite(out, f)
z = f.shape[1] / 1024
t = grid.find_tray(f, z)
print('picture', f.shape[1], 'x', f.shape[0], '| tray', 'yes, rows seen %d' % t['rows_seen'] if t else 'no', '| wrench held', world.wrench_selected(f))
o = vision.read(f)
if o:
    print({k: v for k, v in o.items() if k not in ('click', 'busy', 'key')})
