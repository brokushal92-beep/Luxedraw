# LUXEDRAW — Complete Firebase Setup Guide
## Everything free, all from mobile browser

---

## STEP 1 — Create Firebase Project (5 min)

1. Go to **console.firebase.google.com** on your phone
2. Tap **"Add project"**
3. Name it: `luxedraw` → Continue
4. Disable Google Analytics (not needed) → **Create project**
5. Wait ~30 seconds → **Continue**

---

## STEP 2 — Enable Firestore Database (2 min)

1. In your project, tap **"Build"** in left menu → **Firestore Database**
2. Tap **"Create database"**
3. Choose **"Start in production mode"** → Next
4. Pick your location (closest to your users) → **Enable**

---

## STEP 3 — Enable Firebase Hosting (1 min)

1. In left menu → **"Build"** → **Hosting**
2. Tap **"Get started"** → Skip through (we'll deploy from GitHub)
3. Note your free URL: `https://luxedraw-xxxxx.web.app`

---

## STEP 4 — Create GitHub Repository (5 min)

1. Go to **github.com** on your phone → Sign up / Log in
2. Tap **"+"** → **"New repository"**
3. Name: `luxedraw` → **Public** → **Create repository**
4. Upload these files (tap "uploading an existing file"):
   - `index.html`  ← the tool_fixed.html renamed to index.html
   - `firebase.json`
   - `firestore.rules`
   - `functions/index.js`
   - `functions/package.json`

---

## STEP 5 — Connect GitHub to Firebase (3 min)

1. Back in Firebase → **Hosting** → **"Add custom deploy"** or use GitHub Actions
2. OR go to **app.netlify.com** as an easier alternative:
   - New site → Import from GitHub → Select luxedraw repo → Deploy

---

## STEP 6 — Deploy Cloud Functions (IMPORTANT)

Cloud Functions require the **Blaze (pay-as-you-go) plan** on Firebase.
**Don't worry** — the free tier is very generous:
- 2 million function invocations/month FREE
- You only pay if you go over (unlikely for a new platform)

To upgrade:
1. In Firebase console → bottom left → **"Upgrade"** → Select **Blaze**
2. Add a card (you won't be charged unless you exceed free limits)
3. Set a **spending limit of $0** to be safe → you'll get an alert before any charge

Then deploy from GitHub Actions or Firebase CLI.

---

## STEP 7 — Set Secret Config (1 min from Firebase Console)

In Firebase Console → Functions → **"Configuration"** tab, add:

| Key | Value |
|-----|-------|
| `jwt.secret` | Any random 64-char string (e.g. type random keys) |
| `email.user` | Your Gmail address |
| `email.pass` | Gmail App Password (not your regular password) |
| `admin.ids` | Your username (e.g. `marcus`) |

**How to get Gmail App Password:**
1. Go to myaccount.google.com
2. Security → 2-Step Verification (enable it first)
3. Search "App passwords" → Create one for "Mail"
4. Copy the 16-char password

---

## STEP 8 — Update index.html with Your Firebase URL

Open `index.html`, find this line (~line 1595):

```javascript
API_BASE: '/api',
```

Change it to:

```javascript
API_BASE: 'https://us-central1-YOUR-PROJECT-ID.cloudfunctions.net/api',
```

Replace `YOUR-PROJECT-ID` with your actual Firebase project ID
(visible in Firebase console URL or project settings).

---

## STEP 9 — Set Deposit Wallet Address (Admin step)

In Firestore Console → **Add document**:
- Collection: `settings`
- Document ID: `main`
- Field: `depositWallet` | Value: `your USDT BEP20 wallet address`

---

## STEP 10 — Make Yourself Admin

In Firestore → `users` collection → find your document → edit:
- Set `isAdmin` field to `true`

---

## YOUR FREE STACK SUMMARY

```
Frontend HTML          → Firebase Hosting (FREE)
Backend API            → Firebase Cloud Functions (FREE tier)
Database               → Firestore (FREE tier)
Email (OTP/verify)     → Gmail via Nodemailer (FREE)
Draw execution         → Cloud Scheduler (FREE)
```

**Monthly free limits:**
- Hosting: 10GB bandwidth/month
- Functions: 2M invocations/month
- Firestore: 50K reads, 20K writes/day
- All FREE until you get serious traffic

---

## ADMIN PANEL (After Login)

If your username is in `admin.ids` config, you get admin features:
- Approve/reject withdrawals
- Credit deposits manually
- Issue refunds
- Post announcements

---

## TROUBLESHOOTING

**Login not working?**
→ Check that `API_BASE` URL in index.html matches your Cloud Functions URL exactly

**Emails not sending?**
→ Check Gmail App Password is set correctly in Firebase config

**Functions not deploying?**
→ Make sure you're on Blaze plan

**CORS errors?**
→ Functions have CORS enabled for all origins — should work fine

---

## SUPPORT
Telegram: https://t.me/Luxedrawofficial
