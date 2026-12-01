# Station Alerting

Fire station alerting from IamResponding dispatches. When a call comes in,
every station it belongs to:

- **sounds an alert tone**, chosen by call type, then **reads the dispatch aloud**.
  Tone and voice play twice with a gap, starting quiet and getting louder (gentler and quieter at night).
- **ramps up red station lights** using Shelly Plus RGBW PM devices (4-channel Light mode). The Shelly turns them off automatically.
- **shows the call full screen**: call type, address, units, priority, elapsed time, comments, caller and a map. Between calls it shows a clock and recent calls.

```
IamResponding ──HTTPS POST──▶ Relay (Cloudflare) ──WebSocket──▶ Station PC (Windows) ──▶ tone + voice
                                    │                                │               ──▶ Shelly lights (LAN)
                              admin web page                         └──────────────▶ full-screen display
```

- **Relay** (`server/`): receives IaR webhooks, decides which stations get each call (by **agency**, optionally by unit), and pushes it to them. It keeps a short history so a station that was offline gets missed calls when it reconnects. It also hosts the **admin page** for adding stations and seeing which are online and which acknowledged each call. It runs on Cloudflare (Workers + Durable Objects) and needs no server of your own.
- **Station** (`station/`): a small background program on each station PC. It makes an outbound connection to the relay, so no firewall or router changes are needed at the station. It is installed by double-clicking `Install.cmd`.

---

## 1. Set up the relay on Cloudflare (once, about 15 minutes)

You need a free Cloudflare account and any computer with [Node.js](https://nodejs.org) (LTS) installed.

1. Download this repository (Code ▸ Download ZIP) and unzip it.
2. Open a terminal in the `server` folder and run:
   ```
   npm install
   npx wrangler login          (a browser opens; allow access to your Cloudflare account)
   npx wrangler deploy         (prints your relay address, e.g. https://station-alerting.<you>.workers.dev)
   npm run gen-key             (prints two random keys: use the first for IaR, the second for admin)
   npx wrangler secret put IAR_KEY      (paste the first key)
   npx wrangler secret put ADMIN_KEY    (paste the second key)
   ```
   Keep both keys somewhere safe, such as your password manager.
3. Open `https://<your relay address>/admin` and sign in with the **admin key**.

You can also put the relay on your own domain (e.g. `alerting.yourcounty.gov`) under
*Workers & Pages ▸ station-alerting ▸ Settings ▸ Domains & Routes* in the Cloudflare dashboard.

**Cost:** 10 stations should fit within Cloudflare's free plan. If you ever outgrow it, Workers Paid is $5/month.

## 2. Point IamResponding at the relay

In IamResponding's external integration / webhook settings, set the URL to:

```
https://<your relay address>/webhook/iar?key=<IAR key>
```

The relay accepts the JSON body (as in `samples/iar-test.json`). The key can also be sent as an
`X-Api-Key` header or `Authorization: Bearer <key>` if IaR supports headers.

## 3. Add stations (admin page)

For each station, enter a **name** and how to recognize its calls. A call goes to a station if **any** of these match:

| Field | Matches | Example |
|---|---|---|
| **Agency codes (toned out)** | The CAD's "toned out" comments, e.g. `ACRS toned out.`, `KCFD toned out. [TLHARRIS]`, `CVFD Toned Out`. As a backup, also each unit's `agency` and the agency names in `groupedUnits`. | `ACRS` |
| **Agencies** | IaR's `details.agency` field (our CAD doesn't always send it). `*` = every call. | `*` |
| **Units** | A listed unit is dispatched. | `E14, M22` |

**Agency codes are the main routing method for our CAD**, because it doesn't send `details.agency` reliably.
Codes are not case-sensitive and are stored uppercase. Under the form, **Codes seen recently** lists codes from recent
calls. Click one to add it to the station. A red outline means the code was seen in a "toned out" comment; the others
are unit agencies.

**Updates work per station.** When a later update to the same call adds another "XXXX toned out" comment, that
station gets a full alert with the tone. Stations already alerted for the call only get their screen refreshed. On each
station's display and in its spoken alert, that station's own units are highlighted and read first (for example `M22`
for an `ACRS` station).

After you add a station, the page shows its **setup code** (`SA1.…`). You'll paste it into the station installer.
**New code** replaces a station's code (for example if a PC is replaced). The old code stops working immediately.

## 4. Install a station PC (Windows 10/11)

1. Copy the `station` folder to the PC, e.g. `C:\StationAlerting`.
2. Double-click **`Install.cmd`** and answer four questions:
   - the **setup code** from the admin page
   - the **Shelly IP address(es)**, and the Shelly password if one is set
   - **night hours** (default 22:00–07:00)
   - whether to use the **Piper natural voice** (optional, see [Choosing the voice](#choosing-the-voice))

The installer:

- installs Node.js if needed
- sets Station Alerting to start when the user signs in, and restarts it if it ever stops
- turns off sleep and the screen timeout
- adds an **Alert Display** desktop shortcut
- opens the full-screen display

Press **Test alert** on the display to check tone, voice, lights and screen. **Send test** on the admin page tests the whole path from the relay.

Run `Install.cmd` again at any time to change these settings. `Uninstall.cmd` removes it from startup.

**Recommended:** turn on automatic Windows sign-in for the station account
(`netplwiz` ▸ untick "Users must enter a user name and password"), so alerting comes back by itself after a power outage.
Station Alerting has to run in a signed-in session to play sound and show the display.

### Shelly Plus RGBW PM setup

- In the Shelly web page or app, set **Device profile → Light** (4 separate channels). The installer warns if it isn't.
- Give each Shelly a **fixed IP address** (a DHCP reservation in the router, or a static IP in the Shelly's Wi-Fi settings).
- All 4 channels are switched together. The lights fade up over `rampSeconds` and turn off after `durationSeconds`.
  The off timer runs on the Shelly itself (`toggle_after`), so the lights still go off even if the PC crashes.

## Station settings (`station\config.json`)

The installer writes a short `config.json`. Everything else has sensible defaults. To change something, add it to
`config.json` (see `config.full-example.json` for every option) and restart the PC, or run `Install.cmd` again.

| Setting | Default | What it does |
|---|---|---|
| `night.start` / `night.end` | `22:00` / `07:00` | Quiet hours |
| `lights.durationSeconds` | `300` | Lights turn off after this many seconds |
| `lights.rampSeconds` / `nightRampSeconds` | `3` / `6` | Shelly fade-up time |
| `lights.brightness` / `nightBrightness` | `100` / `50` | Light brightness, in percent |
| `audio.repeat` / `gapSeconds` | `2` / `3` | Play tone + voice this many times, with this gap between them |
| `audio.day` | start 35% → 100% over 4 s | Volume ramp during the day |
| `audio.night` | start 8% → 60% over 10 s | Volume ramp at night |
| `audio.tts.engine` | `windows` | `windows` (built-in voice) or `piper` (natural voice, see below) |
| `audio.voice` / `rate` | Windows default / `0` | Windows voice and speed (−10 to 10) |
| `audio.tts.model` / `lengthScale` / `speaker` | LJ Speech / `1.0` / none | Piper voice file, speed (above 1 is slower), speaker number for multi-speaker voices |
| `tones.rules` | see below | Tone by call type |
| `display.alertTimeoutMinutes` | `20` | Go back to the clock screen after this long (or press **Clear alert**) |
| `display.showCallers` | `false` | Show caller name and phone on the screen |
| `display.showMap` | `true` | Show the map; needs internet for the map tiles |
| `display.commentScroll` | `smooth` | Long comment lists slide smoothly, even with Windows animation effects off. `step` jumps one comment every 8 s instead |
| `speech.includeLocationName` | `true` | Say the location name (e.g. "Maple Ridge Baptist Church") before the address |
| `speech.includeCrossStreet` | `true` | Say "Cross streets Emory Road and Tazewell Pike" after the address |
| `speech.includeSubtype` | `false` | Say the subtype (e.g. "Structure fire, residential") after the call type |

**Tones.** Built-in tones are `hilo` (two-tone), `warble`, `rising`, `beeps` and `chime`. You can also use your own `.wav` file.
Rules are checked in order against the IaR call type (e.g. `FIRE -- STRUCTURE`). If no rule matches the type, the subtype
(e.g. `STRUCTURE FIRE -- RESIDENTIAL`) is checked the same way:

```json
"tones": {
  "default": "hilo",
  "rules": [
    { "match": "medical|ems|breath|cardiac|unconscious", "tone": "beeps" },
    { "match": "mva|mvc|accident|rescue",               "tone": "warble" },
    { "match": "structure|working fire",               "tone": "rising" },
    { "match": "brush|grass",                          "tone": "C:\\StationAlerting\\tones\\brush.wav" }
  ]
}
```

Use **Show raw posts** on the admin page to see the exact call types your CAD sends through IaR. Then adjust the rules.

**Spoken text** example, for the real CAD sample (`samples/iar-real.json`):
*"M22. Fire, structure. Maple Ridge Baptist Church. 4 4 1 7 Maple Ridge Road, Corryton. Cross streets Emory Road and Tazewell Pike. Priority 2."*

- The station's own units come first.
- ` -- ` and `/` in call types become a pause, so `(EMS) SICK/UNKNOWN MEDICAL` is read "E M S, sick, unknown medical", not "slash".
- The state and ZIP are dropped from addresses, with or without commas.
- The CAD unit box after `#` is read after a short pause, never as "hash": `2340 CLINTON HWY #PUMP 16` is "2 3 4 0 Clinton Highway, pump 16", `#4B` is "number 4B", and `#APT 4` / `#STE 200` are "apartment 4" / "suite 200". The screen still shows the address exactly as sent.
- House numbers are read digit by digit.
- The priority is shown and read exactly as the CAD sends it: `PRIORITY 2` is "Priority 2", and a bare `2` is "2".
- Common abbreviations are expanded (`RD` → Road, `MVA` → Motor vehicle accident, …). Add your own with `speech.addressWords` / `speech.typeWords`.
- Unit IDs can be read as names, for speech only (the screen still shows `E14`): `speech.unitWords` maps prefixes to words, so `{ "E": "Engine", "M": "Medic", "BR": "Brush" }` reads `E14` as "Engine 14" and `BR3` as "Brush 3". The longest prefix is tried first, and the rest of the ID must be the number. `speech.unitNames` names exact IDs and is checked first, e.g. `{ "R1": "Rescue One" }`. Both are case-insensitive, and IDs that match neither are read unchanged. `config.full-example.json` has examples under `_unitWords` and `_unitNames`: remove the underscore to use them.
- `speech.unitNumberStyle`: `"whole"` (default) reads `R780` as "Rescue 780" ("seven hundred eighty"). `"pairs"` reads 3–4 digit unit numbers in pairs, like a radio call sign: `R780` "Rescue 7 80" ("seven eighty"), `M105` "Medic 1 oh 5", `E1205` "Engine 12 oh 5", `E700` "Engine 7 hundred". 1–2 digit numbers are unchanged, `unitNames` still wins, and the screen still shows the real ID.

**Times.** IaR's `…ISO` timestamps are UTC and are used whenever present. ISO times without a `Z` are treated as UTC.
The display shows them in the station PC's local time, or in `display.timeZone` if set.

**Toned Out and the elapsed timer.** Each station's timer starts when *that station* was toned out, not at CAD's
dispatch time, because law units are often dispatched before fire is toned. The start time is the earliest
"XXXX toned out" comment for one of the station's agency codes. If there's none, it's the "INITIAL TONEOUT" comment,
and failing that, the time the relay alerted the station. So an agency toned out three minutes later gets a start
time three minutes later. The display shows this time as **Toned Out**.

## Choosing the voice

Stations can read dispatches with either of two voices:

- **Windows voice** (default): built into Windows. Nothing to download.
- **Piper**: a more natural-sounding neural voice that runs on the station PC, with no internet needed once installed.
  On a 4-core PC it takes about 0.8 s to prepare a full dispatch, of which about 0.4 s is loading the voice. Windows
  needs a similar start-up time for its own voice.

**Turning Piper on:** run `Install.cmd` again and answer **Y** to *"Use the Piper natural voice?"*. The installer:

1. downloads Piper (about 22 MB) into `tools\piper\`, and the LJ Speech voice (about 63 MB) into `voices\`;
2. checks every file against a known SHA-256 checksum;
3. does a test run;
4. only then switches the station over.

If any of this fails, it says so in red and keeps the Windows voice.

**Safety net:** if Piper is missing, fails, or takes longer than 10 s (`audio.tts.timeoutSeconds`), that alert is read
with the Windows voice instead, and the reason is written to `data\station.log`. A broken Piper never makes an alert silent.

**Switching back to the Windows voice:** either run `Install.cmd` and answer **N**, or set this in `config.json`:
```json
"audio": { "tts": { "engine": "windows" } }
```
Then restart the PC.

**Trying another Piper voice:**
1. Listen to the voices at <https://rhasspy.github.io/piper-samples/>.
2. Download both files for the voice, the `.onnx` and the `.onnx.json`, from
   <https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US> (for example `en_US-lessac-medium.onnx` and
   `en_US-lessac-medium.onnx.json`).
3. Put both files in the station's `voices` folder.
4. Point `config.json` at the new voice:
   ```json
   "audio": { "tts": { "engine": "piper", "model": "voices/en_US-lessac-medium.onnx", "lengthScale": 1.0 } }
   ```
5. Restart the PC, then press **Test alert**.

Use `lengthScale` to slow the voice down (`1.2`) or speed it up (`0.9`). For voices with several speakers (such as
`libritts_r`), set `"speaker"` to a speaker number. Running `Install.cmd` again keeps a voice you've chosen this way.

**Licences.** Check a voice's licence before using it. The licence is in the `MODEL_CARD` next to each voice on Hugging Face.

| Component | Licence |
|---|---|
| Piper engine, release `2023.11.14-2` from [rhasspy/piper](https://github.com/rhasspy/piper) | MIT |
| eSpeak NG, included in the Piper download for pronunciation | GPL-3.0 |
| **`en_US-ljspeech-medium`** (installer default), [LJ Speech dataset](https://keithito.com/LJ-Speech-Dataset/) | Public domain |
| `en_US-libritts_r-medium` | CC BY 4.0 (credit required) |
| `en_US-lessac-medium` | [Blizzard 2013 Lessac licence](https://www.cstr.ed.ac.uk/projects/blizzard/2013/lessac_blizzard2013/license.html); read its terms before use |
| `en_US-ryan-medium`, `en_US-hfc_female-medium` | CC BY-NC-SA 4.0 (non-commercial) |

The original `rhasspy/piper` repository was archived in October 2025. Development moved to
[OHF-Voice/piper1-gpl](https://github.com/OHF-Voice/piper1-gpl), which is GPL-3.0 and is distributed as a Python
package rather than a standalone Windows program. Station Alerting uses the last standalone `piper.exe` release
(MIT), which needs no Python. The voice files work with both.

## Reliability and safety

- If the connection to the relay drops, the station keeps trying to reconnect, checking at least every 50 seconds.
  While it is offline, the display shows a flashing **NOT CONNECTED** banner, and the admin page shows the station **OFFLINE**.
- Calls sent while a station is offline are delivered when it reconnects. Calls up to 15 minutes old still sound the alert; older ones only appear on the screen.
- Every delivery is acknowledged. The admin page shows **received / not received** for each station.
- IaR retries (same `hash`) are ignored. Updates to a call (new comments or units) refresh the screen without re-toning.
  A unit added later still tones its own station.
- Dispatch text is passed to the speech engine (Windows or Piper) through standard input, never as part of a command line. The display inserts it as plain text.
- Keys and setup codes are compared in constant time. Nothing on a station PC accepts connections from the network:
  the display is served only on `127.0.0.1`.
- Logs are kept in `station\data\station.log` on each PC, and in the Cloudflare dashboard (Workers ▸ station-alerting ▸ Logs) for the relay.

## Development

```
npm install          (from the repository root)
npm test             (server, station and end-to-end tests)
```

- Run the relay locally: `cd server && cp config.example.json config.json` (add keys), then `npm start`. Or run `npx wrangler dev` with a `.dev.vars` file containing `IAR_KEY=…` and `ADMIN_KEY=…`.
- Run a station on any OS: `cd station && node src/index.js config.json`. On non-Windows systems audio is logged instead of played, and the display is at `http://127.0.0.1:8090`.
- Send the sample call: `curl -X POST "http://localhost:8080/webhook/iar?key=<IAR key>" --data-binary @samples/iar-test.json`
- The relay can also be self-hosted with Node or Docker (`server/Dockerfile`) behind any HTTPS reverse proxy.

Layout:

```
server/src/relay.js     relay core: webhook, routing, replay, admin API (shared by both runtimes)
server/src/iar.js       IamResponding payload → normalized incident
server/src/routing.js   which stations get which call
server/src/worker.js    Cloudflare Worker + Durable Object runtime
server/src/node.js      Node.js runtime (self-hosting, tests)
station/src/            connection, alerter, audio (tones/ramp), shelly, speech, display server
station/public/         full-screen display
station/scripts/        Windows installer, runner, text-to-speech/playback helpers
```
