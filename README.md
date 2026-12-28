# Home and baby

A shared app for Soho and Sousou: today at a glance, to do and to buy lists, a calendar, a baby log, and photos and documents. It runs on Android, iPhone, Windows and Mac from one address.

- **No accounts.** Each person has a private link. Open it once on a device and that device stays connected.
- **Works with no signal.** Changes are saved on the device and sync when it is back online.
- **Koofr holds the files and the backups.** Everything is in one Koofr folder, `Home and baby`:
  - `Files`: photos and documents, in the same folders as in the app
  - `Backups`: one file per day, named by date, such as `2026-12-28.json`. Import any of them from Settings.
  - `Deleted files`: files deleted in the app, kept in case you want them back

## Put it online (once, about 10 minutes)

1. **Koofr:** in the [Koofr web app](https://app.koofr.net), open your profile picture, then **Preferences**, then **Password**. Under **App passwords**, type `Home app` and choose **Generate**. Keep that page open.
2. **Cloudflare:** make a free account at [dash.cloudflare.com](https://dash.cloudflare.com). Go to **Workers & Pages**, **Create application**, **GitHub**, and pick `babymgmt`. Change nothing and choose **Save and Deploy**.
3. When it is done, open the Worker's **Settings**, then **Variables and Secrets**, and add two of type **Secret**:
   - `KOOFR_EMAIL`: the email you use for Koofr
   - `KOOFR_PASSWORD`: the app password from step 1
4. Open the Worker's `workers.dev` address. Paste the same app password once and tap **Soho**.
5. In the app's **Settings**, send Sousou her link, and send yourself the link for your other devices.

On each phone, add the app to the home screen and turn reminders on. On an iPhone, open the link in Safari, tap Share, then **Add to Home Screen**. Reminders only work from the home-screen app there.

Never put the passwords or private links in this repository. It is public.

## Good to know

- **Google Calendar** reads the appointments you switch on from a private address. Google decides how often to look, which can take up to a day. The app's own reminders don't depend on it.
- **Files over 95 MB** have to be added in Koofr itself, because Cloudflare's free plan limits uploads.
- **Lost phone:** Settings, "A device was lost?", makes new links and cuts off every old device.

## For developers

`shared/` holds the data and the day and repeat rules, `worker/` is the server (a Cloudflare Worker with one Durable Object), and `app/` is the interface (Preact).

```sh
npm install
npm test         # rules, calendar feed, notification encryption
npm run check    # types
npm run build && CHROMIUM=/path/to/chromium npm run e2e   # two people, two devices, a stand-in for Koofr
npm run dev      # needs a .dev.vars file with KOOFR_EMAIL and KOOFR_PASSWORD
```
