# Gait Tracker

Walking analysis from video, for prosthetics follow-up. It is one self-contained web page. It
measures a patient's walk from a video file, from a camera connected to the computer, or from a
phone used as a wireless camera, and it keeps each patient's sessions so that changes between
visits can be followed.

Besides walking on the level it measures going up and down stairs, and pedalling on an exercise
bike. See [Stairs and cycling](#stairs-and-cycling) below.

Gait Tracker is a tool and can make mistakes. It is not a medical device, and it has not been
validated against a gait laboratory. Check its numbers against the video and your own judgement
before relying on them. The page says so on every screen, and so does every file it saves.

## Using it

There are two ways to run it. They are the same tool and look the same.

- **In a browser:** open <https://arbies9.github.io/Gait-Tracker/> in a current browser (Chrome,
  Edge, Safari or Firefox), or open `index.html` from a copy of this repository. Nothing has to be
  installed, and it works on phones.
- **As a desktop app, for Windows and Mac:** download the installer from the repository's
  [Releases page](https://github.com/arbies9/Gait-Tracker/releases/latest). The body-tracking
  engine is built into the app, so it measures a walk with no internet connection. See
  [The desktop app](#the-desktop-app) below.

### Using a phone as the camera

The computer runs Gait Tracker. The phone is only the camera, and nothing is installed on it.

1. In Gait Tracker on the computer, press **Phone as camera**. A code appears.
2. Open the Camera app on the phone, point it at the code and tap the link.
3. On the phone, tap **Start the camera**. Its picture appears on the computer.

It is the same whether the computer runs the desktop app or the web page. The link opens the web
page in the phone's browser as a camera, and the picture travels straight from the phone to the
computer. Both need the internet to find each other. The web page is published to GitHub Pages by
the workflow in this repository (the `gh-pages` branch), so there is nothing to set up.

To find each other, the two devices pass a few sealed set-up messages through public message
brokers that other people run: `test.mosquitto.org` (port 8081), `broker.hivemq.com` (8884),
`broker.emqx.io` (8084) and `public.cloud.shiftr.io` (443). All four are used at once and any one
of them is enough, so one that is down, or blocked on a network, does not stop the pairing, and a
message that one of them loses arrives by another. They are free services with no promise of
staying up; a clinic that depends on the phone link can add a broker of its own to the list in
`src/wire.js`. If a device says that no pairing service can be reached, a VPN, a content blocker
or a firewall on that device or its network is blocking all four. To see whether the services
themselves are up, run **Pairing services** from the repository's Actions tab, or
`node test/services.mjs` on any computer with Node 22.

Version 0.2.0 used the public PeerJS server instead, and no phone could pair through it: that
server passes on only messages in the PeerJS library's own format and hangs up on anything else.

On a Mac, an iPhone signed in to the same Apple account can also be picked straight from the
Camera list, with no code to scan and no pairing service. Turn off Center Stage and other video effects first: they move
and reframe the picture.

A phone can also run Gait Tracker by itself: open the web page on the phone, record the walk and
read the results there.

The first time a walk is measured, the page downloads its body-tracking software (MediaPipe Pose
Landmarker) from public servers. The video is analysed in the browser and is not uploaded. The
Filming guide and the Privacy section inside the page say more.

## Stairs and cycling

Under **What is measured**, choose **Walking on the level**, **Stairs** or **Cycling** before
choosing the video or recording. The page's Filming guide says how to film each.

**Stairs.** Going up and coming down are measured apart. From the side: the number of steps, the
pace in steps a minute, the stepping pattern (one foot to a step, or both feet to every step and
which leg leads), how long each foot stands on a step, knee and hip bend, and trunk lean. From the
foot of the stairs: the steps and the balance (trunk sway, pelvic tilt, the width between the
feet). Enter the height of one step to get the climbing speed.

The steps are counted twice: from the feet, and from the way the trunk rises one step at a time.
Nothing may stand between the camera and the legs. Through a railing, even one that can be seen
through, the tracking model does not keep the skeleton's legs on the patient's legs. The page then
gives the steps and the pace from the trunk alone, gives nothing for either leg, and says so.

**Cycling.** On an exercise bike filmed from the side: the pedalling rate and how even it is, the
knee, hip and ankle through a turn of the pedals, and trunk lean. One recording measures the leg
toward the camera, so film from each side to have both legs. Save the two rides under the same
patient code and date, and the History page lays the legs side by side: how many degrees each
joint differs, and the curves through a turn drawn over one another. Ride both at the same
resistance and about the same rate. The page says so when the rates were far apart, because part
of a difference between the legs can then come from the rides.

Both have been checked on simulated figures with known answers and on real recordings: one on
stairs, and two on an exercise bike, one from each side. On the stairs recording the number of
steps and the pace matched a count made by hand. On both bike recordings the turns counted matched
a count made from the picture alone, without the body tracking. Timing for each foot on stairs,
and the joint angles on stairs and on the bike, have not been compared with another measurement.

## Calibrating the camera

A camera only sees pixels. Calibration tells the page what they mean in the room, and each saved
session records how it was calibrated. Do it once the camera stands where it will stay.

- **Distance (side view):** put two marks on the floor on the line the patient walks along, measure
  between them, press Calibrate and click each mark in the picture. Step length and walking speed
  then come from that measured length instead of an estimate from the patient's height.
- **Level (any view):** click the top and bottom of something that stands straight up, such as a
  door frame. Lean and tilt angles are corrected for however far the picture is turned. A phone
  used as the camera also shows how far off level it is, and the computer says so if the phone is
  moved after calibrating.

Calibration sets the scale and the level. It does not make the body tracking itself more exact, so
the Tracking check still has to be read after every walk. Step timing, the differences between the
legs and the knee and hip angles do not depend on it.

## What a walk leaves

| File | What it is |
|---|---|
| `<code>_<date>_<time>.mp4` | The footage, as it was filmed |
| `<code>_<date>_<time>_tracking.mp4` | The same footage with the skeleton, a bar under each foot on the ground, the calibration marks, a key to the colours and a clock drawn on |
| `<code>_<date>_<time>_data.xlsx` | An Excel workbook: a first sheet that looks like the results page, then sheets with every number |

The History page has its own Excel download: one patient's progress between two visits, a chart of
every measure over time, and a table of every saved session.

Saved sessions stay in the browser's own storage on that computer, separately for each address the
page is opened from. Download a backup from the History page, and restore it after moving the page
to a new address.

## The desktop app

The app in `desktop/` shows the same page in its own window (Electron). What it adds: the tracking
engine is inside the app, files are saved straight to the Downloads folder, and the camera is
allowed for the app's own page only. A phone used as a wireless camera opens the web page, at the
address in `desktop/package.json` under `gaitTracker.phonePage`.

**Installing it.** The apps are not signed with paid certificates, so both systems ask before
opening them the first time:

- **Windows:** open `Gait-Tracker-Setup-<version>.exe`. If Windows says "Windows protected your
  PC", choose More info, then Run anyway. It installs for your own user account.
- **Mac:** open `Gait-Tracker-<version>-mac.dmg` and drag Gait Tracker into Applications. Open it;
  macOS says it cannot verify the app. Then open System Settings, Privacy & Security, scroll to
  Security and click Open Anyway.

**Building it.** GitHub builds both files (`.github/workflows/desktop.yml`): a pull request that
touches the app builds and tests it, and a push to `main` also publishes the two files as a release
named after the version in `desktop/package.json`, and the web page to the `gh-pages` branch. Each packaged app is started on the machine that
built it and tests itself there before anything is published. To build on your own computer:

    cd desktop
    npm install
    npm run prepare-app     # the page, MediaPipe and its model go into desktop/app
    npm run dist            # the installer for the system you are on, in desktop/dist
    npm run self-test       # start the packaged app and have it test itself

To publish a new version, change `version` in `desktop/package.json` and merge to `main`.

## Building it

The page is put together from the files in `src/`:

    node build.mjs

That writes `index.html`, and the same page as `dist/gait-tracker.html` for the tests.

| File | Holds |
|---|---|
| `src/engine.js` | The gait analysis: foot contacts, timing, step length, joint angles, balance, and the calibration arithmetic |
| `src/engine-stairs.js` | Stairs: the steps each way, from the feet and from the rise of the trunk; the stepping pattern, timing and joint angles |
| `src/engine-cycle.js` | Cycling: the turns of the pedals, the pedalling rate, and the joints through a turn |
| `src/synth.js` | A simulated walker, for the built-in examples and the tests |
| `src/synth-stairs.js`, `src/synth-cycle.js` | A simulated walker on stairs and a simulated rider on an exercise bike |
| `src/app-a.js` | Helpers, saved sessions, the pose model, reading a video frame by frame |
| `src/app-b.js` | The skeleton drawn over the video, and the charts |
| `src/wire.js` | The pairing services a phone and the computer find each other through, and the sealing of what they pass |
| `src/link.js` | A phone as a wireless camera, and recording the footage |
| `src/progress.js` | What changed for a patient between two visits |
| `src/xlsx.js` | A small writer for Excel workbooks |
| `src/export.js` | The Excel workbooks, and the video with the tracking drawn on |
| `src/calib.js` | Calibration: the marks on the picture, the panel, what is kept with a session; and the notice |
| `src/app-c.js` | The three screens and what the buttons do |
| `src/vendor-qr.js` | A QR code generator by someone else (see below), minified |
| `src/template.html`, `src/styles.css` | The page itself and how it looks |
| `desktop/main.js` | The desktop app: its window, the built-in tracking engine, saving files, its self-test |
| `desktop/prepare.mjs`, `desktop/self-test.mjs` | What goes inside the app, and the check that the packaged app works |

## Tests

`test/` holds the checks used while the tool was built: the analysis and the calibration on
simulated walkers, stair climbers and riders with known answers, the page in a headless browser, the phone link between two
browser windows, the saved videos, and the Excel files.

The analysis checks run anywhere that has Node:

    node test/engine.test.cjs
    node test/stairs.test.cjs
    node test/cycle.test.cjs

The last two also check real recordings (one on stairs, two on a bike) when their tracked joints
are at hand in `test/data/`. Those files are not kept in this repository, and the checks that need them are
skipped without them.

So does the check of the real pairing services, given Node 22 and the internet. The
**Pairing services** workflow runs it on one of GitHub's machines:

    node test/services.mjs

The others were written for the workspace the tool was built in. They point at fixed paths there
for Chrome, Playwright, a sample walking video, a local copy of MediaPipe and LibreOffice, so those
paths need changing before they run somewhere else. The sample videos, the tracking model and the
Office schema files they use are not kept in this repository.

## Other people's work

- **MediaPipe Tasks Vision and the Pose Landmarker model** (Google, Apache License 2.0) do the body
  tracking. They are not in this repository: the page downloads them when a walk is first measured,
  and the desktop app has them built in when it is made.
  While it runs, MediaPipe reports statistics about its own use to Google; the page's Privacy
  section describes this.
- **Electron** (MIT License) and Chromium are what the desktop app runs on. They are downloaded when
  the app is built and are not in this repository.
- **QR Code Generator for JavaScript** by Kazuhiko Arase (MIT License) draws the code a phone scans.
  It is included, minified, as `src/vendor-qr.js`, with its notice at the top of the file.
- The way foot contacts are timed follows Zeni and colleagues (2008) and Stenum and colleagues
  (2021). The page's Filming guide links to both papers.
