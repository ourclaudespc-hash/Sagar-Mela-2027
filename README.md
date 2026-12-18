# Sagar Mela 2027 – checkpoint tracker

An offline-first phone app for checking 110+ points at Gangasagar Mela 2027. These are the
charging kiosks, outdoor Wi-Fi points and LED screen internet lines. It is a static website
(HTML, CSS and JavaScript), so it needs no server, login or paid service.

## Put it online (choose one)

### Option A – GitHub Pages (free, easy to update later)
1. Sign in at https://github.com. Open the repository that holds these files.
2. Tap **Settings** → **Pages** (left menu).
3. Under "Build and deployment", set **Source** to **Deploy from a branch**.
   Set **Branch** to **main** and the folder to **/ (root)**, then tap **Save**.
4. Wait 1–2 minutes and refresh the page. A link appears at the top:
   `https://YOUR-NAME.github.io/REPO-NAME/`. That is your app's address.

### Option B – Netlify Drop (no GitHub needed)
1. On a computer, download `sagar-mela-2027.zip` and unzip it.
2. Go to https://app.netlify.com/drop and sign up for a free account.
3. Drag the unzipped **sagar-mela-2027** folder onto the page.
4. Netlify gives you a web address such as `https://something.netlify.app`.
   You can rename it under Site settings → Change site name.

## Install on iPhone 15
1. Open the address in **Safari**. Chrome on iPhone cannot add it as an app.
2. Wait until the dashboard shows "Total points 110".
3. Tap the **Share** button (the square with an arrow, at the bottom).
4. Scroll down and tap **Add to Home Screen**, then **Add**.
5. Open it from the new **Sagar Mela 2027** icon. Always use the icon from now on,
   because Safari and the icon keep separate data.
6. Allow Location when asked. It is needed for "Save my current location".

## Check that it works offline
1. Open the app from the icon once while you have internet. Visit the Map tab once too.
2. Close the app (swipe it away).
3. Turn on **Airplane mode**.
4. Open the app from the icon. The dashboard and all points should appear.
   Tick a check, close the app and open it again. The tick should still be there.
5. Turn Airplane mode off.

## Files
- `index.html`, `styles.css`, `app.js`: the app
- `sw.js`: service worker (offline support). Change `VERSION` when you change any file.
- `manifest.webmanifest`, `icons/`: home-screen icon and name
- `help.html`: staff guide (also inside the app: Reports → Staff guide)
- `vendor/leaflet/`: map library (Leaflet 1.9.4, BSD-2 licence)

Map tiles © OpenStreetMap contributors.
