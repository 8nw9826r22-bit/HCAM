# Cam

A 2000s handycam for your iPhone. It's a web app: you put it online for free with GitHub Pages, then add it to your home screen and it behaves like a normal app.

## Put it online (about 5 minutes)

1. Make a free account at https://github.com and sign in.
2. Click the **+** (top right) → **New repository**. Name it `cam`, leave it **Public**, click **Create repository**.
3. On the new empty repo page click **uploading an existing file**.
4. Unzip `cam-app.zip` on your computer. Open the folder and drag **everything inside it** (not the folder itself) into the GitHub upload box. Make sure the `icons` folder goes up too. Click **Commit changes**.
   - If `.nojekyll` doesn't show up on your computer (files starting with a dot are hidden), don't worry, it will still work.
5. Go to **Settings → Pages**. Under *Build and deployment* choose **Deploy from a branch**, branch **main**, folder **/ (root)**, then **Save**.
6. Wait 1–2 minutes and refresh. GitHub shows your link: `https://YOUR-USERNAME.github.io/cam/`

## Put it on your iPhone

1. Open that link in **Safari** (it has to be Safari, not Chrome).
2. Tap **Allow** for camera and microphone.
3. Tap the Share button → **Add to Home Screen** → **Add**.
4. Open Cam from your home screen. Done.

## Using it

- **Red button**: start and stop recording.
- **W / T rocker**: hold T to zoom in, W to zoom out. It starts slow and speeds up like a real handycam. You can also pinch.
- After you stop you can **Save to Camera Roll** or **Discard**. Save opens the iPhone share sheet. Tap **Save Video** and it lands in Photos.
- Flash button only appears on devices where the browser allows controlling the light. If you don't see it, turn your torch on yourself (Control Center) and record as normal.

## Updating later

Change a file on GitHub (or re-upload it), commit, and after a minute the app updates. If your phone shows the old version, close the app fully and open it again. If it still looks old, open `sw.js`, change `cam-v1` to `cam-v2`, commit, and reopen.
