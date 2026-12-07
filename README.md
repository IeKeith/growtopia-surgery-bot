# Growtopia Surgery Bot

Plays Growtopia surgeries on Surg-E dummies by itself. Runs on Windows, fully offline.

## Setup (once)

Install [Python 3.11+](https://www.python.org/downloads/) and [Node.js](https://nodejs.org/), then in a terminal:

```powershell
git clone https://github.com/IeKeith/growtopia-surgery-bot.git
cd growtopia-surgery-bot
pip install -r requirements.txt
```

## Run

1. Open Growtopia and stand next to your Surg-Es, with the wrench in the first hotbar slot and the surgery tools in your inventory.
2. The odds assume Surgeon skill 100.
3. In the terminal, from the `growtopia-surgery-bot` folder:

```powershell
python bot/surgeon.py -n 10 --fast
```

- `-n 10` is how many surgeries to do.
- Hold **F9** to stop after the current surgery, or **F8** to stop at once.
- Keep the game window uncovered on screen; it does not need to be the active window, and your mouse stays free.
- `--watch` only reads and suggests moves without clicking.

The bot stops by itself after a lost surgery or when the game ends one (Broken Heart).

Automating gameplay may be against Growtopia's rules. Use at your own risk.
