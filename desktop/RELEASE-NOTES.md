Gait Tracker as a desktop app for Windows and Mac. It is the same tool as the web page, with the body-tracking engine built in, so a walk can be measured with no internet connection.

**Gait Tracker is a tool and can make mistakes. Check its numbers against the video and your own judgement before relying on them. It is not a medical device.**

## New in 0.3.1

**Both legs on the bike.** A ride measures the leg toward the camera, so the two legs of one visit come from two rides, one filmed from each side. When both are saved under the same patient code and date, the History page now lays them side by side: how many degrees the knee, hip and ankle differ, and each joint's curve through a turn of the pedals with the two legs drawn over one another. It says so when the two rides were at different pedalling rates, because part of a difference between the legs can then come from the rides and not from the legs. After a ride is saved, the page says that the other side is still to film, or offers the comparison. The History's Excel file carries the same section, and a sheet with the numbers behind it.

Cycling has now been checked on a second real recording, filmed from the other side of the bike. As on the first, the turns it counted matched a count made from the picture alone. The joint angles have still not been compared with another measurement.

Fixed: making an Excel file could take a minute or more when the browser had no idle moment, for instance just after scrolling. It now takes about a second.

Also: while a ride is read from a video, the page says it is tracking the rider, not the walker.

## New in 0.3.0

Two more things can be measured besides walking on the level. Choose **Stairs** or **Cycling** under "What is measured" before choosing the video or recording.

**Stairs.** Going up and coming down are measured apart: the number of steps, the pace in steps a minute, the stepping pattern (one foot to a step, or both feet to every step and which leg leads), how long each foot stands on a step, knee and hip bend, and trunk lean. Filmed from the foot of the stairs it gives the steps and the balance: trunk sway, pelvic tilt and the width between the feet. Enter the height of one step to get the climbing speed.

The steps are counted a second time from the way the trunk rises, without the feet. Nothing may stand between the camera and the legs: through a railing the skeleton's legs do not stay on the patient's legs. The page then gives the steps and the pace from the trunk alone, gives nothing for either leg, and says so.

**Cycling.** On an exercise bike filmed from the side: the pedalling rate and how even it is, the knee, hip and ankle through a turn of the pedals, and trunk lean. One recording measures the leg toward the camera. Film from the other side for the other leg.

How far these have been checked: on simulated figures with known answers, and on one real recording each. On the real stairs recording the number of steps and the pace matched a count made by hand. Timing for each foot on stairs, and the joint angles on stairs and on the bike, have not been compared with another measurement. The Filming guide says how to film each.

Sessions on stairs and on the bike are saved like walks. The History page names what each session measured, and the progress between two visits lists stairs and cycling under their own headings. The Excel files follow.

Fixed: a height typed just before pressing **Save this session** made the first press do nothing. The first press now saves.

## New in 0.2.3

The camera is switched off as soon as a walk has been recorded, instead of staying on while the results are looked at. A camera on the computer stops and its light goes out. A phone turns its own camera off and waits, with its page open. **Record another walk** switches the same camera back on with its calibration kept, and calls the phone back with nothing to scan again. If the phone asks first, tap **Turn the camera on** there.

The slider under the picture now moves the replay to the place you drag it to. Until now it only paused it.

## New in 0.2.2

The name at the top is drawn in the two colours the legs are drawn in: "Gait" in one, "Tracker" in the other. Nothing else changes.

## New in 0.2.1

In 0.2.0 a phone could not be used as the camera: it said "No connection to the pairing service" and got no further. The public service that the phone and the computer were meant to find each other through accepts only messages in its own library's format and hung up on the phone every time. They now find each other through four independent public message brokers at once, and any one is enough. A device that cannot reach any of them says whether it is offline, or online with something blocking them.

Install this version over 0.2.0: a phone can only pair with this version. The page a phone opens updates by itself.

## Windows

1. Download `Gait-Tracker-Setup-{version}.exe` from the list below and open it.
2. Windows may say "Windows protected your PC". That appears because the app is not signed with a paid certificate. Choose **More info**, then **Run anyway**.
3. It installs for your own user account, with no administrator password, and opens. A shortcut is put on the desktop and in the Start menu.

## Mac

1. Download `Gait-Tracker-{version}-mac.dmg`, open it, and drag Gait Tracker into Applications. It runs on Apple silicon and Intel Macs.
2. Open it. macOS says it cannot verify the app, because the app is not registered with Apple. Click **Done**.
3. Open System Settings, choose **Privacy & Security**, scroll to **Security** and click **Open Anyway**. That button stays for about an hour after step 2.
4. The first time a camera is used, allow camera access.

## Using a phone as the camera

The computer runs Gait Tracker. The phone is only the camera, and nothing is installed on it.

1. In Gait Tracker on the computer, press **Phone as camera**. A code appears.
2. Open the Camera app on the phone, point it at the code and tap the link.
3. On the phone, tap **Start the camera**. Its picture appears on the computer.

Both need the internet to find each other. On a Mac, an iPhone signed in to the same Apple account can also be picked straight from the Camera list, with no code.

## Phones and tablets on their own

No app is needed. Open the web page in the phone's browser.

## Good to know

- Saved sessions are kept on the computer, in the app's own storage. Download a backup from the History page before moving to another computer.
- Videos and Excel files go to the Downloads folder.
- There is no automatic update. A newer version is installed the same way, over the old one, and keeps the saved sessions.
- Each of these two files was built on GitHub's own Windows or Mac machine. The packaged app was then started there and tested itself: it measured a simulated walk, a simulated flight of stairs and a simulated ride on an exercise bike, saved a session, made an Excel file, started the tracking engine with the network shut off, opened a camera, recorded footage and saved it.
