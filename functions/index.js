/**
 * ╔══════════════════════════════════════════════════════════╗
 * ║         LUXEDRAW — Firebase Cloud Functions API          ║
 * ║  Covers every route the frontend (tool_fixed.html) uses  ║
 * ╚══════════════════════════════════════════════════════════╝
 *
 * SETUP STEPS (one time):
 *  1. firebase functions:config:set jwt.secret="YOUR_RANDOM_SECRET_64CHARS"
 *  2. firebase functions:config:set email.user="yourgmail@gmail.com"
 *  3. firebase functions:config:set email.pass="your_gmail_app_password"
 *  4. firebase functions:config:set admin.ids="adminUsername1,adminUsername2"
 */

const functions  = require('firebase-functions');
const admin      = require('firebase-admin');
const express    = require('express');
const cors       = require('cors');
const bcrypt     = require('bcryptjs');
const jwt        = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const { v4: uuidv4 } = require('uuid');

admin.initializeApp();
const db = admin.firestore();

// ─── Config ──────────────────────────────────────────────────────────────────
const cfg         = functions.config();
const JWT_SECRET  = (cfg.jwt && cfg.jwt.secret)   || 'CHANGE_ME_STRONG_SECRET_64_CHARS';
const EMAIL_USER  = (cfg.email && cfg.email.user)  || '';
const EMAIL_PASS  = (cfg.email && cfg.email.pass)  || '';
const ADMIN_IDS   = ((cfg.admin && cfg.admin.ids)  || '').split(',').map(s => s.trim()).filter(Boolean);
const JWT_EXPIRES = '1h';
const REFRESH_EXP = '30d';

// Draw definitions — must match frontend _LANDING_DRAW_DEFS
const DRAW_DEFS = {
  'Golden Hour':  { ticketPrice: 2,  totalTickets: 1000, winnersCount: 50,  category: 'Hourly'  },
  'Daily Power':  { ticketPrice: 4,  totalTickets: 2000, winnersCount: 100, category: 'Daily'   },
  'Weekly Power': { ticketPrice: 6,  totalTickets: 3000, winnersCount: 150, category: 'Weekly'  },
  'Mega Monthly': { ticketPrice: 10, totalTickets: 5000, winnersCount: 200, category: 'Monthly' },
};

// ─── Email helper ─────────────────────────────────────────────────────────────
function mailer() {
  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user: EMAIL_USER, pass: EMAIL_PASS },
  });
}
async function sendMail(to, subject, html) {
  if (!EMAIL_USER) { console.log('Email not configured – skipping send to', to); return; }
  await mailer().sendMail({ from: `"LUXEDRAW" <${EMAIL_USER}>`, to, subject, html });
}

// ─── JWT helpers ─────────────────────────────────────────────────────────────
function signAccess(payload)  { return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES }); }
function signRefresh(payload) { return jwt.sign(payload, JWT_SECRET, { expiresIn: REFRESH_EXP }); }
function verifyToken(token)   { return jwt.verify(token, JWT_SECRET); }

// ─── Auth middleware ──────────────────────────────────────────────────────────
function authMiddleware(req, res, next) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return res.status(401).json({ message: 'Unauthorized' });
  try {
    req.user = verifyToken(h.slice(7));
    next();
  } catch (e) {
    return res.status(401).json({ message: 'Token expired or invalid' });
  }
}

// ─── Utility: generate OTP ───────────────────────────────────────────────────
function genOtp() { return String(Math.floor(100000 + Math.random() * 900000)); }
function gen10()  { return String(Math.floor(1000000000 + Math.random() * 9000000000)); }

// ─── Fisher-Yates shuffle (provably fair winner selection) ───────────────────
function shuffleSeed(arr, seed) {
  // Simple seeded shuffle — deterministic for audit trail
  const a = [...arr];
  let s = 0;
  for (let i = 0; i < seed.length; i++) s = (s * 31 + seed.charCodeAt(i)) >>> 0;
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ─── Express app ─────────────────────────────────────────────────────────────
const app = express();
app.use(cors({ origin: true }));
app.use(express.json({ limit: '5mb' }));

// ════════════════════════════════════════════════════════════════════════════
//  AUTH ROUTES
// ════════════════════════════════════════════════════════════════════════════

// POST /api/auth/register
app.post('/auth/register', async (req, res) => {
  try {
    const { sponsor, fullname, username, email, password } = req.body;
    if (!sponsor || !fullname || !username || !email || !password)
      return res.status(400).json({ message: 'All fields required' });

    const emailLc = email.toLowerCase().trim();
    const userLc  = username.toLowerCase().trim();

    // Check sponsor exists (or is universal)
    const sponsorSnap = await db.collection('users')
      .where('referralCode', '==', sponsor).limit(1).get();
    if (sponsorSnap.empty)
      return res.status(400).json({ message: 'Invalid Sponsor ID' });

    // Check duplicate email/username
    const [dupEmail, dupUser] = await Promise.all([
      db.collection('users').where('email', '==', emailLc).limit(1).get(),
      db.collection('users').where('usernameLc', '==', userLc).limit(1).get(),
    ]);
    if (!dupEmail.empty) return res.status(400).json({ message: 'Email already registered' });
    if (!dupUser.empty)  return res.status(400).json({ message: 'Username already taken' });

    const hash        = await bcrypt.hash(password, 10);
    const referralCode = gen10();
    const uid         = uuidv4();
    const code        = genOtp();

    await db.collection('users').doc(uid).set({
      uid, fullname, username, usernameLc: userLc,
      email: emailLc, passwordHash: hash,
      sponsorId: sponsor, referralCode,
      joinedDate: new Date().toISOString(),
      emailVerified: false,
      verifyCode: code, verifyExpiry: Date.now() + 10 * 60 * 1000,
      cashBalance: 0, drawCredits: 0, prizeBalance: 0,
      commissionBalance: 0, drawShare: 0, rankRewards: 0,
      investmentBalance: 0, roiBalance: 0,
      pinHash: null, emailAuthEnabled: false,
      depositAddress: '', photoBase64: '',
      address: '', cnic: '', phone: '', gender: '', state: '',
      isAdmin: ADMIN_IDS.includes(username),
    });

    await sendMail(emailLc, 'LUXEDRAW — Verify Your Email',
      `<h2>Welcome to LUXEDRAW!</h2><p>Your verification code: <b style="font-size:24px;">${code}</b></p><p>Valid for 10 minutes.</p>`
    );

    res.status(201).json({ message: 'Registered! Check your email for the verification code.' });
  } catch (e) {
    console.error('register:', e);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/auth/verify-email
app.post('/auth/verify-email', async (req, res) => {
  try {
    const { email, code } = req.body;
    const snap = await db.collection('users').where('email', '==', email.toLowerCase()).limit(1).get();
    if (snap.empty) return res.status(400).json({ message: 'User not found' });
    const doc = snap.docs[0];
    const u   = doc.data();
    if (u.verifyCode !== code)         return res.status(400).json({ message: 'Wrong code' });
    if (Date.now() > u.verifyExpiry)   return res.status(400).json({ message: 'Code expired' });
    await doc.ref.update({ emailVerified: true, verifyCode: null, verifyExpiry: null });
    res.json({ message: 'Email verified! You can now login.' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// POST /api/auth/resend-verification
app.post('/auth/resend-verification', async (req, res) => {
  try {
    const { email } = req.body;
    const snap = await db.collection('users').where('email', '==', email.toLowerCase()).limit(1).get();
    if (snap.empty) return res.status(400).json({ message: 'User not found' });
    const code = genOtp();
    await snap.docs[0].ref.update({ verifyCode: code, verifyExpiry: Date.now() + 10 * 60 * 1000 });
    await sendMail(email, 'LUXEDRAW — New Verification Code',
      `<p>Your new code: <b style="font-size:24px;">${code}</b></p><p>Valid 10 minutes.</p>`);
    res.json({ message: 'New code sent' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// POST /api/auth/login
app.post('/auth/login', async (req, res) => {
  try {
    const { loginId, password } = req.body;
    if (!loginId || !password) return res.status(400).json({ message: 'Credentials required' });

    const lc   = loginId.toLowerCase().trim();
    const snap = await db.collection('users')
      .where('email', '==', lc).limit(1).get()
      .then(s => s.empty
        ? db.collection('users').where('usernameLc', '==', lc).limit(1).get()
        : s);

    if (snap.empty) return res.status(401).json({ message: 'User not found' });
    const u = snap.docs[0].data();
    if (!u.emailVerified) return res.status(401).json({ message: 'Please verify your email first' });

    const ok = await bcrypt.compare(password, u.passwordHash);
    if (!ok) return res.status(401).json({ message: 'Wrong password' });

    // 2FA check
    if (u.emailAuthEnabled) {
      const otp = genOtp();
      await snap.docs[0].ref.update({ loginOtp: otp, loginOtpExpiry: Date.now() + 5 * 60 * 1000 });
      await sendMail(u.email, 'LUXEDRAW — Login OTP', `<p>Your login OTP: <b>${otp}</b> (5 min)</p>`);
      return res.json({ requires2fa: true, email: u.email });
    }

    const payload = { uid: u.uid, username: u.username, isAdmin: u.isAdmin || false };
    res.json({
      token: signAccess(payload),
      refreshToken: signRefresh(payload),
      user: { username: u.username, fullname: u.fullname, email: u.email,
              referralId: u.referralCode, sponsorId: u.sponsorId,
              joinedDate: u.joinedDate, depositAddress: u.depositAddress,
              isAdmin: u.isAdmin || false },
    });
  } catch (e) { console.error('login:', e); res.status(500).json({ message: 'Server error' }); }
});

// POST /api/auth/verify-login-otp
app.post('/auth/verify-login-otp', async (req, res) => {
  try {
    const { email, code } = req.body;
    const snap = await db.collection('users').where('email', '==', email.toLowerCase()).limit(1).get();
    if (snap.empty) return res.status(400).json({ message: 'Not found' });
    const u = snap.docs[0].data();
    if (u.loginOtp !== code || Date.now() > u.loginOtpExpiry)
      return res.status(400).json({ message: 'Invalid or expired OTP' });
    await snap.docs[0].ref.update({ loginOtp: null, loginOtpExpiry: null });
    const payload = { uid: u.uid, username: u.username, isAdmin: u.isAdmin || false };
    res.json({
      token: signAccess(payload), refreshToken: signRefresh(payload),
      user: { username: u.username, fullname: u.fullname, email: u.email,
              referralId: u.referralCode, sponsorId: u.sponsorId,
              joinedDate: u.joinedDate, isAdmin: u.isAdmin || false },
    });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// POST /api/auth/refresh
app.post('/auth/refresh', async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) return res.status(401).json({ message: 'No token' });
    const p = verifyToken(refreshToken);
    res.json({ token: signAccess({ uid: p.uid, username: p.username, isAdmin: p.isAdmin }) });
  } catch { res.status(401).json({ message: 'Invalid refresh token' }); }
});

// POST /api/auth/forgot-password
app.post('/auth/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    const snap = await db.collection('users').where('email', '==', email.toLowerCase()).limit(1).get();
    if (snap.empty) return res.status(400).json({ message: 'Email not found' });
    const code = genOtp();
    await snap.docs[0].ref.update({ resetCode: code, resetExpiry: Date.now() + 10 * 60 * 1000 });
    await sendMail(email, 'LUXEDRAW — Password Reset', `<p>Reset code: <b style="font-size:24px;">${code}</b> (10 min)</p>`);
    res.json({ message: 'Reset code sent' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// POST /api/auth/verify-reset-code
app.post('/auth/verify-reset-code', async (req, res) => {
  try {
    const { email, code } = req.body;
    const snap = await db.collection('users').where('email', '==', email.toLowerCase()).limit(1).get();
    if (snap.empty) return res.status(400).json({ message: 'Not found' });
    const u = snap.docs[0].data();
    if (u.resetCode !== code || Date.now() > u.resetExpiry)
      return res.status(400).json({ message: 'Invalid or expired code' });
    res.json({ message: 'Code verified' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// POST /api/auth/reset-password
app.post('/auth/reset-password', async (req, res) => {
  try {
    const { email, newPassword } = req.body;
    const snap = await db.collection('users').where('email', '==', email.toLowerCase()).limit(1).get();
    if (snap.empty) return res.status(400).json({ message: 'Not found' });
    const hash = await bcrypt.hash(newPassword, 10);
    await snap.docs[0].ref.update({ passwordHash: hash, resetCode: null, resetExpiry: null });
    res.json({ message: 'Password reset successfully' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// POST /api/auth/send-otp  (email-only verify page)
app.post('/auth/send-otp', async (req, res) => {
  try {
    const { email } = req.body;
    const snap = await db.collection('users').where('email', '==', email.toLowerCase()).limit(1).get();
    if (snap.empty) return res.status(400).json({ message: 'Not found' });
    const code = genOtp();
    await snap.docs[0].ref.update({ verifyCode: code, verifyExpiry: Date.now() + 10 * 60 * 1000 });
    await sendMail(email, 'LUXEDRAW — OTP', `<p>Your OTP: <b>${code}</b> (10 min)</p>`);
    res.json({ message: 'OTP sent' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// POST /api/auth/verify-otp
app.post('/auth/verify-otp', async (req, res) => {
  try {
    const { email, otp } = req.body;
    const snap = await db.collection('users').where('email', '==', email.toLowerCase()).limit(1).get();
    if (snap.empty) return res.status(400).json({ message: 'Not found' });
    const u = snap.docs[0].data();
    if (u.verifyCode !== otp || Date.now() > u.verifyExpiry)
      return res.status(400).json({ message: 'Invalid or expired OTP' });
    await snap.docs[0].ref.update({ emailVerified: true, verifyCode: null, verifyExpiry: null });
    res.json({ message: 'Verified' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  USER STATE
// ════════════════════════════════════════════════════════════════════════════

// GET /api/user/state
app.get('/user/state', authMiddleware, async (req, res) => {
  try {
    const uDoc = await db.collection('users').doc(req.user.uid).get();
    if (!uDoc.exists) return res.status(404).json({ message: 'User not found' });
    const u = uDoc.data();

    // Fetch tickets
    const tickSnap = await db.collection('tickets')
      .where('uid', '==', req.user.uid).orderBy('createdAt', 'desc').limit(200).get();
    const myTickets = tickSnap.docs.map(d => d.data());

    // Fetch rank legs from sub-collection
    const legsSnap = await db.collection('users').doc(req.user.uid)
      .collection('rankLegs').orderBy('name').get();
    const rankLegs = legsSnap.empty
      ? [
          { name: 'A', memberName: null, levels: [0,0,0,0,0,0,0,0,0,0] },
          { name: 'B', memberName: null, levels: [0,0,0,0,0,0,0,0,0,0] },
          { name: 'C', memberName: null, levels: [0,0,0,0,0,0,0,0,0,0] },
        ]
      : legsSnap.docs.map(d => d.data());

    const rankHistSnap = await db.collection('users').doc(req.user.uid)
      .collection('rankHistory').orderBy('date', 'desc').limit(50).get();
    const rankHistory = rankHistSnap.docs.map(d => d.data());

    res.json({
      cashBalance:       u.cashBalance       || 0,
      drawCredits:       u.drawCredits       || 0,
      prizeBalance:      u.prizeBalance      || 0,
      commissionBalance: u.commissionBalance || 0,
      drawShare:         u.drawShare         || 0,
      rankRewards:       u.rankRewards       || 0,
      investmentBalance: u.investmentBalance || 0,
      roiBalance:        u.roiBalance        || 0,
      pinExists:         !!u.pinHash,
      emailAuthEnabled:  u.emailAuthEnabled  || false,
      depositAddress:    u.depositAddress    || '',
      referralCode:      u.referralCode      || '',
      sponsorId:         u.sponsorId         || '',
      fullName:          u.fullname          || '',
      email:             u.email             || '',
      joinedDate:        u.joinedDate        || '',
      address:           u.address           || '',
      cnic:              u.cnic              || '',
      phone:             u.phone             || '',
      gender:            u.gender            || '',
      state:             u.state             || '',
      photoBase64:       u.photoBase64       || '',
      allTransactions:   [],   // loaded separately via /transactions
      cryptoDeposits:    u.cryptoDeposits    || [],
      receiveDeposits:   [],   // loaded via /transfers/history
      cryptoWithdrawals: [],   // loaded via /withdrawals/history
      userTransfers:     [],   // loaded via /transfers/history
      myTickets,
      rankLegs,
      rankHistory,
      recordedRanks:     u.recordedRanks     || [],
    });
  } catch (e) { console.error('user/state:', e); res.status(500).json({ message: 'Server error' }); }
});

// POST /api/user/profile
app.post('/user/profile', authMiddleware, async (req, res) => {
  try {
    const { fullName, address, cnic, phone, gender, state: st, photoBase64, pin } = req.body;
    const uDoc = await db.collection('users').doc(req.user.uid).get();
    if (!uDoc.exists) return res.status(404).json({ message: 'Not found' });
    const u = uDoc.data();

    // Verify PIN if set
    if (u.pinHash && pin) {
      const ok = await bcrypt.compare(String(pin), u.pinHash);
      if (!ok) return res.status(400).json({ message: 'Wrong PIN' });
    }

    const update = {};
    if (fullName   !== undefined) update.fullname    = fullName;
    if (address    !== undefined) update.address     = address;
    if (cnic       !== undefined) update.cnic        = cnic;
    if (phone      !== undefined) update.phone       = phone;
    if (gender     !== undefined) update.gender      = gender;
    if (st         !== undefined) update.state       = st;
    if (photoBase64!== undefined) update.photoBase64 = photoBase64;

    await uDoc.ref.update(update);
    res.json({ message: 'Profile updated' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  SECURITY
// ════════════════════════════════════════════════════════════════════════════

app.get('/security/status', authMiddleware, async (req, res) => {
  const u = (await db.collection('users').doc(req.user.uid).get()).data();
  res.json({ pinExists: !!u.pinHash, emailAuthEnabled: u.emailAuthEnabled || false });
});

app.post('/security/pin/create', authMiddleware, async (req, res) => {
  try {
    const { pin } = req.body;
    if (!pin || String(pin).length !== 5) return res.status(400).json({ message: '5-digit PIN required' });
    const uDoc = await db.collection('users').doc(req.user.uid).get();
    if (uDoc.data().pinHash) return res.status(400).json({ message: 'PIN already exists. Use update.' });
    const hash = await bcrypt.hash(String(pin), 10);
    await uDoc.ref.update({ pinHash: hash });
    res.json({ message: 'PIN created' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

app.post('/security/pin/update', authMiddleware, async (req, res) => {
  try {
    const { oldPin, newPin } = req.body;
    const uDoc = await db.collection('users').doc(req.user.uid).get();
    const u = uDoc.data();
    if (!u.pinHash) return res.status(400).json({ message: 'No PIN set yet' });
    const ok = await bcrypt.compare(String(oldPin), u.pinHash);
    if (!ok) return res.status(400).json({ message: 'Wrong current PIN' });
    const hash = await bcrypt.hash(String(newPin), 10);
    await uDoc.ref.update({ pinHash: hash });
    res.json({ message: 'PIN updated' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

app.post('/security/pin/send-code', authMiddleware, async (req, res) => {
  try {
    const uDoc = await db.collection('users').doc(req.user.uid).get();
    const u = uDoc.data();
    const code = genOtp();
    await uDoc.ref.update({ pinResetCode: code, pinResetExpiry: Date.now() + 10 * 60 * 1000 });
    await sendMail(u.email, 'LUXEDRAW — PIN Reset Code', `<p>Your PIN reset code: <b>${code}</b> (10 min)</p>`);
    res.json({ message: 'Code sent to your email' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

app.post('/security/pin/reset', authMiddleware, async (req, res) => {
  try {
    const { newPin, code } = req.body;
    const uDoc = await db.collection('users').doc(req.user.uid).get();
    const u = uDoc.data();
    if (u.pinResetCode !== code || Date.now() > u.pinResetExpiry)
      return res.status(400).json({ message: 'Invalid or expired code' });
    const hash = await bcrypt.hash(String(newPin), 10);
    await uDoc.ref.update({ pinHash: hash, pinResetCode: null, pinResetExpiry: null });
    res.json({ message: 'PIN reset successfully' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

app.post('/security/password/change', authMiddleware, async (req, res) => {
  try {
    const { oldPassword, newPassword, pin } = req.body;
    const uDoc = await db.collection('users').doc(req.user.uid).get();
    const u = uDoc.data();
    const pwOk  = await bcrypt.compare(oldPassword, u.passwordHash);
    if (!pwOk) return res.status(400).json({ message: 'Wrong current password' });
    if (u.pinHash) {
      const pinOk = await bcrypt.compare(String(pin), u.pinHash);
      if (!pinOk) return res.status(400).json({ message: 'Wrong PIN' });
    }
    const hash = await bcrypt.hash(newPassword, 10);
    await uDoc.ref.update({ passwordHash: hash });
    res.json({ message: 'Password changed' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

app.post('/security/email-auth/toggle', authMiddleware, async (req, res) => {
  try {
    const { enabled } = req.body;
    await db.collection('users').doc(req.user.uid).update({ emailAuthEnabled: !!enabled });
    res.json({ message: `2FA ${enabled ? 'enabled' : 'disabled'}` });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  TRANSFERS / CONVERSIONS
// ════════════════════════════════════════════════════════════════════════════

// POST /api/transfers/convert  { type, amount, pin }
app.post('/transfers/convert', authMiddleware, async (req, res) => {
  const { type, amount, pin } = req.body;
  const amt = parseFloat(amount);
  if (!amt || amt <= 0) return res.status(400).json({ message: 'Invalid amount' });

  const uRef  = db.collection('users').doc(req.user.uid);
  const txRef = db.collection('transactions').doc();

  try {
    const result = await db.runTransaction(async tx => {
      const uDoc = await tx.get(uRef);
      const u    = uDoc.data();

      // Verify PIN
      if (u.pinHash) {
        const ok = await bcrypt.compare(String(pin), u.pinHash);
        if (!ok) throw new Error('Wrong PIN');
      }

      // Conversion rules
      const update  = {};
      let source = '', dest = '';
      let fee = 0, creditRebate = 0;

      if (type === 'credits') {
        // Cash → Draw Credits (1:1, no fee)
        if ((u.cashBalance || 0) < amt) throw new Error('Insufficient Cash Balance');
        update.cashBalance  = (u.cashBalance  || 0) - amt;
        update.drawCredits  = (u.drawCredits  || 0) + amt;
        source = 'Cash Balance'; dest = 'Draw Credits';
      } else if (type === 'prize') {
        // Prize → Cash (no fee)
        if ((u.prizeBalance || 0) < amt) throw new Error('Insufficient Prize Balance');
        update.prizeBalance = (u.prizeBalance || 0) - amt;
        update.cashBalance  = (u.cashBalance  || 0) + amt;
        source = 'Prize Balance'; dest = 'Cash Balance';
      } else if (type === 'commission') {
        if ((u.commissionBalance || 0) < amt) throw new Error('Insufficient Commission Balance');
        update.commissionBalance = (u.commissionBalance || 0) - amt;
        update.cashBalance       = (u.cashBalance || 0) + amt;
        source = 'Commission Balance'; dest = 'Cash Balance';
      } else if (type === 'rank') {
        if ((u.rankRewards || 0) < amt) throw new Error('Insufficient Rank Rewards');
        update.rankRewards = (u.rankRewards || 0) - amt;
        update.cashBalance = (u.cashBalance || 0) + amt;
        source = 'Rank Rewards'; dest = 'Cash Balance';
      } else if (type === 'share') {
        if ((u.drawShare || 0) < amt) throw new Error('Insufficient Draw Share');
        update.drawShare   = (u.drawShare   || 0) - amt;
        update.cashBalance = (u.cashBalance || 0) + amt;
        source = 'Draw Share'; dest = 'Cash Balance';
      } else if (type === 'roi') {
        // ROI → Cash: 2% fee, 1% draw credits rebate, min $5
        if (amt < 5) throw new Error('Minimum conversion $5');
        if ((u.roiBalance || 0) < amt) throw new Error('Insufficient ROI Balance');
        fee = parseFloat((amt * 0.02).toFixed(2));
        creditRebate = parseFloat((amt * 0.01).toFixed(2));
        const net = amt - fee;
        update.roiBalance  = (u.roiBalance  || 0) - amt;
        update.cashBalance = (u.cashBalance || 0) + net;
        update.drawCredits = (u.drawCredits || 0) + creditRebate;
        source = 'ROI Balance'; dest = 'Cash Balance';
      } else {
        throw new Error('Unknown conversion type');
      }

      tx.update(uRef, update);
      tx.set(txRef, {
        uid: req.user.uid, type: 'Conversion',
        source, destination: dest,
        amount: amt, fee, creditRebate,
        createdAt: new Date().toISOString(),
      });

      return { ...u, ...update };
    });

    res.json({
      cashBalance:       result.cashBalance       || 0,
      drawCredits:       result.drawCredits       || 0,
      prizeBalance:      result.prizeBalance      || 0,
      commissionBalance: result.commissionBalance || 0,
      rankRewards:       result.rankRewards       || 0,
      drawShare:         result.drawShare         || 0,
      roiBalance:        result.roiBalance        || 0,
      transaction:       { type, amount: amt, date: new Date().toISOString() },
    });
  } catch (e) {
    res.status(400).json({ message: e.message || 'Conversion failed' });
  }
});

// GET /api/transfers/history
app.get('/transfers/history', authMiddleware, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    const snap  = await db.collection('userTransfers')
      .where('uid', 'in', [req.user.uid])
      .orderBy('createdAt', 'desc').limit(limit).get();
    // Also get received
    const snap2 = await db.collection('userTransfers')
      .where('receiverUid', '==', req.user.uid)
      .orderBy('createdAt', 'desc').limit(limit).get();
    const sent     = snap.docs.map(d => ({ ...d.data(), direction: 'sent' }));
    const received = snap2.docs.map(d => ({ ...d.data(), direction: 'received' }));
    res.json([...sent, ...received].sort((a, b) =>
      new Date(b.createdAt) - new Date(a.createdAt)).slice(0, limit));
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  WITHDRAWALS
// ════════════════════════════════════════════════════════════════════════════

// POST /api/withdrawals/crypto
app.post('/withdrawals/crypto', authMiddleware, async (req, res) => {
  try {
    const { address, amount, pin } = req.body;
    const amt = parseFloat(amount);
    if (!address || !amt || amt < 5) return res.status(400).json({ message: 'Min withdrawal $5 and valid address required' });

    const uRef = db.collection('users').doc(req.user.uid);
    const wRef = db.collection('withdrawals').doc();

    await db.runTransaction(async tx => {
      const uDoc = await tx.get(uRef);
      const u    = uDoc.data();
      if (u.pinHash) {
        const ok = await bcrypt.compare(String(pin), u.pinHash);
        if (!ok) throw new Error('Wrong PIN');
      }
      const fee = 1.00;
      const total = amt + fee;
      if ((u.cashBalance || 0) < total) throw new Error(`Insufficient balance (need $${total.toFixed(2)} including $1 fee)`);
      tx.update(uRef, { cashBalance: (u.cashBalance || 0) - total });
      tx.set(wRef, {
        uid: req.user.uid, username: u.username,
        amount: amt, fee, wallet: address,
        status: 'pending', network: 'BEP20',
        createdAt: new Date().toISOString(), txid: '', blockHash: '',
      });
    });

    // Notify admin via email
    await sendMail(EMAIL_USER, `LUXEDRAW — Withdrawal Request $${amt}`,
      `<p>User: <b>${req.user.username}</b> | Amount: <b>$${amt} USDT</b> | Address: ${address}</p><p>Approve in Firestore console.</p>`
    ).catch(() => {});

    res.json({ txid: wRef.id, message: 'Withdrawal submitted. Processed within 10 minutes.' });
  } catch (e) {
    res.status(400).json({ message: e.message || 'Withdrawal failed' });
  }
});

// POST /api/withdrawals/transfer (send to user)
app.post('/withdrawals/transfer', authMiddleware, async (req, res) => {
  try {
    const { username, amount, pin } = req.body;
    const amt = parseFloat(amount);
    if (!username || !amt || amt < 1) return res.status(400).json({ message: 'Min $1 and username required' });
    if (username.toLowerCase() === req.user.username.toLowerCase())
      return res.status(400).json({ message: 'Cannot send to yourself' });

    const recipSnap = await db.collection('users')
      .where('usernameLc', '==', username.toLowerCase()).limit(1).get();
    if (recipSnap.empty) return res.status(400).json({ message: 'Recipient not found' });

    const senderRef = db.collection('users').doc(req.user.uid);
    const recipRef  = recipSnap.docs[0].ref;
    const txRef     = db.collection('userTransfers').doc();

    await db.runTransaction(async tx => {
      const [sDoc, rDoc] = await Promise.all([tx.get(senderRef), tx.get(recipRef)]);
      const sender = sDoc.data(), recip = rDoc.data();
      if (sender.pinHash) {
        const ok = await bcrypt.compare(String(pin), sender.pinHash);
        if (!ok) throw new Error('Wrong PIN');
      }
      const fee   = 0.10;
      const total = amt + fee;
      if ((sender.cashBalance || 0) < total) throw new Error(`Insufficient balance (need $${total.toFixed(2)})`);
      tx.update(senderRef, { cashBalance: (sender.cashBalance || 0) - total });
      tx.update(recipRef,  { cashBalance: (recip.cashBalance  || 0) + amt  });
      tx.set(txRef, {
        uid: req.user.uid, receiverUid: recip.uid,
        sender: sender.username, receiver: recip.username,
        amount: amt, fee, status: 'sent',
        createdAt: new Date().toISOString(), txid: txRef.id,
      });
    });

    res.json({ txid: txRef.id, message: `$${amt} sent to ${username}` });
  } catch (e) {
    res.status(400).json({ message: e.message || 'Transfer failed' });
  }
});

// GET /api/withdrawals/validate-user
app.get('/withdrawals/validate-user', authMiddleware, async (req, res) => {
  try {
    const { username } = req.query;
    if (!username) return res.json({ valid: false });
    const snap = await db.collection('users')
      .where('usernameLc', '==', username.toLowerCase()).limit(1).get();
    res.json({ valid: !snap.empty });
  } catch { res.json({ valid: false }); }
});

// GET /api/withdrawals/history
app.get('/withdrawals/history', authMiddleware, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    const snap  = await db.collection('withdrawals')
      .where('uid', '==', req.user.uid)
      .orderBy('createdAt', 'desc').limit(limit).get();
    res.json(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  DRAWS — BUY TICKETS
// ════════════════════════════════════════════════════════════════════════════

// POST /api/draws/buy  { drawName, quantity, pin }
app.post('/draws/buy', authMiddleware, async (req, res) => {
  try {
    const { drawName, quantity, pin } = req.body;
    const qty = parseInt(quantity);
    if (!drawName || !qty || qty < 1 || qty > 50)
      return res.status(400).json({ message: 'Invalid draw or quantity (max 50)' });
    const def = DRAW_DEFS[drawName];
    if (!def) return res.status(400).json({ message: 'Unknown draw' });

    const uRef = db.collection('users').doc(req.user.uid);
    const cost = def.ticketPrice * qty;

    // Get or create active draw slot
    const drawSlotSnap = await db.collection('draws')
      .where('baseName', '==', drawName)
      .where('status', '==', 'upcoming')
      .orderBy('createdAt', 'asc').limit(1).get();

    let drawSlotRef;
    let soldTickets = 0;
    if (drawSlotSnap.empty) {
      drawSlotRef = db.collection('draws').doc();
      await drawSlotRef.set({
        baseName: drawName, status: 'upcoming',
        soldTickets: 0, totalTickets: def.totalTickets,
        ticketPrice: def.ticketPrice, winnersCount: def.winnersCount,
        category: def.category,
        drawTime: new Date(Date.now() + _nextDrawDelay(def.category)).toISOString(),
        createdAt: new Date().toISOString(), proofSeed: uuidv4(),
      });
    } else {
      drawSlotRef = drawSlotSnap.docs[0].ref;
      soldTickets = drawSlotSnap.docs[0].data().soldTickets || 0;
    }

    if (soldTickets + qty > def.totalTickets)
      return res.status(400).json({ message: 'Not enough tickets remaining in this draw' });

    // Run transaction
    const tickets = [];
    const txRef   = db.collection('transactions').doc();

    await db.runTransaction(async tx => {
      const uDoc = await tx.get(uRef);
      const u    = uDoc.data();

      if (u.pinHash && pin) {
        const ok = await bcrypt.compare(String(pin), u.pinHash);
        if (!ok) throw new Error('Wrong PIN');
      }
      if ((u.drawCredits || 0) < cost)
        throw new Error(`Insufficient Draw Credits. Need $${cost}`);

      tx.update(uRef, { drawCredits: (u.drawCredits || 0) - cost });
      tx.update(drawSlotRef, { soldTickets: soldTickets + qty });

      for (let i = 0; i < qty; i++) {
        const tRef = db.collection('tickets').doc();
        const t = {
          id: tRef.id, uid: req.user.uid,
          username: req.user.username, drawName,
          drawSlotId: drawSlotRef.id,
          ticketNumber: soldTickets + i + 1,
          price: def.ticketPrice, status: 'active',
          createdAt: new Date().toISOString(),
        };
        tickets.push(t);
        tx.set(tRef, t);
      }

      tx.set(txRef, {
        uid: req.user.uid, type: 'Draw Credits',
        source: 'Draw Credits', destination: drawName,
        amount: cost, fee: 0,
        createdAt: new Date().toISOString(),
        description: `Purchased ${qty} ticket(s) for ${drawName}`,
      });
    });

    // Credit sponsor commission (3% of ticket cost → commission balance)
    _creditSponsorCommission(req.user.uid, cost).catch(() => {});

    // Check if draw is full → trigger draw
    const updatedSlot = (await drawSlotRef.get()).data();
    if (updatedSlot.soldTickets >= def.totalTickets) {
      executeDraw(drawSlotRef.id, drawName, def).catch(e => console.error('Draw exec error:', e));
    }

    const uUpdated = (await uRef.get()).data();
    res.json({ tickets, drawCredits: uUpdated.drawCredits, transactions: [{ type: 'Draw Credits', amount: cost }] });
  } catch (e) {
    res.status(400).json({ message: e.message || 'Purchase failed' });
  }
});

// Helper: delay until next draw based on category
function _nextDrawDelay(category) {
  const h = 3600000;
  if (category === 'Hourly')  return h;
  if (category === 'Daily')   return 24 * h;
  if (category === 'Weekly')  return 7 * 24 * h;
  if (category === 'Monthly') return 30 * 24 * h;
  return h;
}

// Credit sponsor commission chain
async function _creditSponsorCommission(buyerUid, ticketCost) {
  const rates = [0.06, 0.005, 0.005, 0.004, 0.004, 0.003]; // L0=6%, L1-L5
  let currentUid = buyerUid;
  for (let level = 0; level < rates.length; level++) {
    const uDoc = await db.collection('users').doc(currentUid).get();
    if (!uDoc.exists) break;
    const u = uDoc.data();
    const sponsorSnap = await db.collection('users')
      .where('referralCode', '==', u.sponsorId).limit(1).get();
    if (sponsorSnap.empty) break;
    const sponsorRef = sponsorSnap.docs[0].ref;
    const commission = parseFloat((ticketCost * rates[level]).toFixed(4));
    await sponsorRef.update({
      commissionBalance: admin.firestore.FieldValue.increment(commission),
    });
    currentUid = sponsorSnap.docs[0].id;
  }
}

// Execute a completed draw — select winners, credit prizes
async function executeDraw(drawSlotId, drawName, def) {
  const drawRef  = db.collection('draws').doc(drawSlotId);
  const drawData = (await drawRef.get()).data();
  if (!drawData || drawData.status !== 'upcoming') return;

  // Mark as processing
  await drawRef.update({ status: 'processing' });

  // Get all tickets for this slot
  const tickSnap = await db.collection('tickets')
    .where('drawSlotId', '==', drawSlotId).get();
  const tickets = tickSnap.docs.map(d => ({ id: d.id, ...d.data() }));

  // Provably fair shuffle
  const blockHash  = uuidv4().replace(/-/g, '');
  const proofSeed  = drawData.proofSeed || uuidv4().replace(/-/g, '');
  const shuffled   = shuffleSeed(tickets, proofSeed + blockHash);
  const winners    = shuffled.slice(0, def.winnersCount);

  // Prize per winner (split total pot * 0.7 among winners)
  const totalPot   = def.totalTickets * def.ticketPrice;
  const prizePool  = totalPot * 0.70;
  const prizeEach  = parseFloat((prizePool / def.winnersCount).toFixed(2));

  const batch = db.batch();

  // Credit winners
  for (const w of winners) {
    const uRef = db.collection('users').doc(w.uid);
    batch.update(uRef, { prizeBalance: admin.firestore.FieldValue.increment(prizeEach) });
    batch.update(db.collection('tickets').doc(w.id), { status: 'won', prize: prizeEach });
  }

  // Mark losing tickets
  const winnerIds = new Set(winners.map(w => w.id));
  for (const t of tickets) {
    if (!winnerIds.has(t.id)) {
      batch.update(db.collection('tickets').doc(t.id), { status: 'lost' });
    }
  }

  // Update draw record
  batch.update(drawRef, {
    status: 'completed',
    completedAt: new Date().toISOString(),
    blockHash, proofSeed,
    algorithm: 'Fisher-Yates / Seeded PRNG',
    totalTickets: tickets.length,
    winners: winners.map(w => ({
      username: w.username, ticketNumber: w.ticketNumber, prize: prizeEach,
    })),
  });

  await batch.commit();

  // Credit draw share (10% of pot to all active members equally)
  const drawShareTotal = totalPot * 0.10;
  const membersSnap    = await db.collection('users').get();
  if (!membersSnap.empty) {
    const perMember = parseFloat((drawShareTotal / membersSnap.size).toFixed(4));
    const shareBatch = db.batch();
    membersSnap.docs.forEach(d => {
      shareBatch.update(d.ref, { drawShare: admin.firestore.FieldValue.increment(perMember) });
    });
    await shareBatch.commit();
  }

  console.log(`✅ Draw completed: ${drawName} | ${winners.length} winners | $${prizeEach} each`);
}

// GET /api/draws/:id/verify
app.get('/draws/:id/verify', async (req, res) => {
  try {
    const id = req.params.id;
    let drawSnap;
    if (/^\d+$/.test(id)) {
      // Numeric — find by order
      const snap = await db.collection('draws')
        .where('status', '==', 'completed')
        .orderBy('completedAt', 'asc').get();
      const idx = parseInt(id) - 1;
      if (idx < 0 || idx >= snap.docs.length)
        return res.status(404).json({ message: 'Draw not found' });
      drawSnap = snap.docs[idx];
    } else {
      // Hex seed / block hash
      const snap = await db.collection('draws')
        .where('proofSeed', '==', id).limit(1).get();
      if (snap.empty) {
        const snap2 = await db.collection('draws')
          .where('blockHash', '==', id).limit(1).get();
        if (snap2.empty) return res.status(404).json({ message: 'Draw not found' });
        drawSnap = snap2.docs[0];
      } else {
        drawSnap = snap.docs[0];
      }
    }
    const d = drawSnap.data();
    res.json({
      drawName: d.baseName, completedAt: d.completedAt,
      blockHash: d.blockHash, proofSeed: d.proofSeed,
      algorithm: d.algorithm, totalTickets: d.totalTickets,
      winners: d.winners || [],
    });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// GET /api/draws  (for dashboard upcoming + recent)
app.get('/draws', async (req, res) => {
  try {
    const [upcoming, recent] = await Promise.all([
      db.collection('draws').where('status', '==', 'upcoming')
        .orderBy('drawTime', 'asc').limit(20).get(),
      db.collection('draws').where('status', '==', 'completed')
        .orderBy('completedAt', 'desc').limit(8).get(),
    ]);
    res.json({
      upcoming: upcoming.docs.map(d => ({ id: d.id, ...d.data() })),
      recent:   recent.docs.map(d => ({ id: d.id, ...d.data() })),
    });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  TRANSACTIONS
// ════════════════════════════════════════════════════════════════════════════

app.get('/transactions', authMiddleware, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 200;
    const snap  = await db.collection('transactions')
      .where('uid', '==', req.user.uid)
      .orderBy('createdAt', 'desc').limit(limit).get();
    res.json(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  LEADERBOARD
// ════════════════════════════════════════════════════════════════════════════

app.get('/leaderboard', authMiddleware, async (req, res) => {
  try {
    const duration = req.query.duration || 'daily';
    const daysMap  = { daily: 1, weekly: 7, monthly: 30 };
    const days     = daysMap[duration] || 1;
    const since    = new Date(Date.now() - days * 86400000).toISOString();

    // Winners since cut-off
    const snap = await db.collection('draws')
      .where('status', '==', 'completed')
      .where('completedAt', '>=', since)
      .orderBy('completedAt', 'desc').get();

    const stats = {};
    snap.docs.forEach(d => {
      const data = d.data();
      (data.winners || []).forEach(w => {
        if (!stats[w.username]) stats[w.username] = { totalEarned: 0, drawsWon: 0, ticketsWon: 0 };
        stats[w.username].totalEarned += w.prize || 0;
        stats[w.username].ticketsWon  += 1;
        stats[w.username].drawsWon    += 1;
      });
    });

    const entries = Object.entries(stats)
      .map(([username, s]) => ({ username, ...s }))
      .sort((a, b) => b.totalEarned - a.totalEarned)
      .slice(0, 50);

    const myPos = entries.findIndex(e => e.username === req.user.username) + 1;
    res.json({ entries, myPosition: myPos || null, myStats: stats[req.user.username] || null });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  ANALYTICS
// ════════════════════════════════════════════════════════════════════════════

app.get('/analytics', authMiddleware, async (req, res) => {
  try {
    const uDoc = await db.collection('users').doc(req.user.uid).get();
    const u    = uDoc.data();

    const tickSnap = await db.collection('tickets')
      .where('uid', '==', req.user.uid).get();
    const tickets = tickSnap.docs.map(d => d.data());
    const won  = tickets.filter(t => t.status === 'won').length;
    const lost = tickets.filter(t => t.status === 'lost').length;
    const act  = tickets.filter(t => t.status === 'active').length;

    const totalDeposit  = (u.cryptoDeposits || []).reduce((s, d) => s + (+d.amount || 0), 0);
    const totalWithdraw = 0; // sum from withdrawals collection if needed

    res.json({
      totalDeposit, totalWithdraw,
      netProfit:     u.prizeBalance   || 0,
      activeSales:   0,
      currentRank:   u.currentRank    || 'NO RANK',
      rankProgress:  u.rankProgress   || 0,
      nextRankText:  '',
      activeTickets: act,
      winTickets:    won,
      lossTickets:   lost,
      teamMembers:   0,
      teamDraws:     0,
      teamWins:      0,
      teamEarnings:  0,
      winRate:       tickets.length > 0 ? Math.round((won / tickets.length) * 100) : 0,
      insights:      [],
      teamActivity:  [],
      earningsChartData: { daily: [], weekly: [], monthly: [], labels: [] },
    });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  TEAM
// ════════════════════════════════════════════════════════════════════════════

app.get('/team', authMiddleware, async (req, res) => {
  try {
    const uDoc = await db.collection('users').doc(req.user.uid).get();
    const u    = uDoc.data();
    const directSnap = await db.collection('users')
      .where('sponsorId', '==', u.referralCode).get();
    const directJoined = directSnap.docs.map(d => ({
      username: d.data().username,
      joinedDate: d.data().joinedDate,
      active: (d.data().drawCredits || 0) > 0 || (d.data().cashBalance || 0) > 0,
    }));
    res.json({
      directJoined,
      tree: directJoined,
      totalMembers:  directJoined.length,
      activeMembers: directJoined.filter(m => m.active).length,
      rankSystemData: { legs: u.rankLegs || [], history: [] },
      referralCode: u.referralCode,
      referralBaseURL: 'https://your-project.web.app/ref/',
    });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  SUPPORT / COMPLAINTS
// ════════════════════════════════════════════════════════════════════════════

app.post('/support/complaints', authMiddleware, async (req, res) => {
  try {
    const { topic, message } = req.body;
    if (!topic || !message) return res.status(400).json({ message: 'Topic and message required' });
    const cRef = db.collection('complaints').doc();
    const complaint = {
      id: cRef.id, uid: req.user.uid,
      username: req.user.username, topic, message,
      status: 'pending', createdAt: new Date().toISOString(), reply: '',
    };
    await cRef.set(complaint);
    await sendMail(EMAIL_USER, `LUXEDRAW Support — ${topic}`,
      `<p>From: <b>${req.user.username}</b></p><p>${message}</p>`).catch(() => {});
    res.status(201).json({ complaint });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

app.get('/support/complaints', authMiddleware, async (req, res) => {
  try {
    const snap = await db.collection('complaints')
      .where('uid', '==', req.user.uid)
      .orderBy('createdAt', 'desc').limit(20).get();
    const all     = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const active  = all.find(c => c.status === 'pending') || null;
    const history = all.filter(c => c.status !== 'pending');
    res.json({ active, history });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  ANNOUNCEMENTS
// ════════════════════════════════════════════════════════════════════════════

app.get('/announcements', async (req, res) => {
  try {
    const snap = await db.collection('announcements')
      .orderBy('date', 'desc').limit(10).get();
    if (snap.empty) {
      return res.json([
        { title: '🎉 Welcome to LUXEDRAW!', body: 'Platform is live. Draws run automatically when tickets sell out.', date: new Date().toISOString() },
      ]);
    }
    res.json(snap.docs.map(d => d.data()));
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  ADMIN ROUTES  (isAdmin check)
// ════════════════════════════════════════════════════════════════════════════

function adminOnly(req, res, next) {
  if (!req.user.isAdmin) return res.status(403).json({ message: 'Admin only' });
  next();
}

// GET /api/admin/refund/draws
app.get('/admin/refund/draws', authMiddleware, adminOnly, async (req, res) => {
  try {
    const snap = await db.collection('draws').where('status', '==', 'upcoming').get();
    res.json({ draws: snap.docs.map(d => ({ name: d.data().baseName, key: d.id, tickets: d.data().soldTickets || 0 })) });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// POST /api/admin/refund/preview
app.post('/admin/refund/preview', authMiddleware, adminOnly, async (req, res) => {
  try {
    const { drawName, target, username } = req.body;
    const snap = await db.collection('tickets')
      .where('drawName', '==', drawName).where('status', '==', 'active').get();
    let tickets = snap.docs.map(d => d.data());
    if (target === 'user' && username) tickets = tickets.filter(t => t.username === username);
    const users = new Set(tickets.map(t => t.uid)).size;
    const def   = DRAW_DEFS[drawName] || {};
    res.json({ tickets: tickets.length, users, total: tickets.length * (def.ticketPrice || 0) });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// POST /api/admin/refund/execute
app.post('/admin/refund/execute', authMiddleware, adminOnly, async (req, res) => {
  try {
    const { drawName, target, username, reason } = req.body;
    const snap = await db.collection('tickets')
      .where('drawName', '==', drawName).where('status', '==', 'active').get();
    let tickets = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (target === 'user' && username) tickets = tickets.filter(t => t.username === username);
    const def = DRAW_DEFS[drawName] || {};
    const batch = db.batch();
    tickets.forEach(t => {
      batch.update(db.collection('tickets').doc(t.id), { status: 'refunded' });
      batch.update(db.collection('users').doc(t.uid), {
        drawCredits: admin.firestore.FieldValue.increment(def.ticketPrice || 0),
      });
    });
    const logRef = db.collection('refundLogs').doc();
    batch.set(logRef, {
      drawName, target, username: username || 'all',
      tickets: tickets.length, reason, by: req.user.username,
      createdAt: new Date().toISOString(),
    });
    await batch.commit();
    res.json({ message: `Refunded ${tickets.length} tickets`, refundLog: { id: logRef.id } });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// GET /api/admin/refund/log
app.get('/admin/refund/log', authMiddleware, adminOnly, async (req, res) => {
  try {
    const snap = await db.collection('refundLogs').orderBy('createdAt', 'desc').limit(50).get();
    res.json(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// Admin: approve withdrawal
app.post('/admin/withdrawals/:id/approve', authMiddleware, adminOnly, async (req, res) => {
  try {
    const { txHash, blockHash } = req.body;
    await db.collection('withdrawals').doc(req.params.id).update({
      status: 'completed', txHash: txHash || '', blockHash: blockHash || '',
      completedAt: new Date().toISOString(),
    });
    res.json({ message: 'Withdrawal approved' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// Admin: credit deposit manually (for crypto deposits)
app.post('/admin/deposits/credit', authMiddleware, adminOnly, async (req, res) => {
  try {
    const { username, amount, txHash } = req.body;
    const snap = await db.collection('users')
      .where('usernameLc', '==', username.toLowerCase()).limit(1).get();
    if (snap.empty) return res.status(404).json({ message: 'User not found' });
    const uRef = snap.docs[0].ref;
    const fee  = 0.10;
    const net  = parseFloat(amount) - fee;
    await uRef.update({ cashBalance: admin.firestore.FieldValue.increment(net) });
    await db.collection('transactions').add({
      uid: snap.docs[0].id, type: 'Deposit',
      source: 'USDT BEP20', destination: 'Cash Balance',
      amount: net, fee, txHash: txHash || '',
      createdAt: new Date().toISOString(),
    });
    res.json({ message: `Credited $${net} to ${username}` });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// Admin: post announcement
app.post('/admin/announcements', authMiddleware, adminOnly, async (req, res) => {
  try {
    const { title, body } = req.body;
    await db.collection('announcements').add({ title, body, date: new Date().toISOString() });
    res.json({ message: 'Announcement posted' });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ─── Deposit address (simple unique address per user) ─────────────────────
app.get('/deposit/address', authMiddleware, async (req, res) => {
  try {
    const uDoc = await db.collection('users').doc(req.user.uid).get();
    const u    = uDoc.data();
    if (u.depositAddress) return res.json({ address: u.depositAddress });
    // Admin sets the main wallet address; for demo we return a placeholder
    const settingsSnap = await db.collection('settings').doc('main').get();
    const mainAddr = settingsSnap.exists ? (settingsSnap.data().depositWallet || '') : '';
    await uDoc.ref.update({ depositAddress: mainAddr });
    res.json({ address: mainAddr });
  } catch (e) { res.status(500).json({ message: 'Server error' }); }
});

// ════════════════════════════════════════════════════════════════════════════
//  SCHEDULED: Auto-trigger draws on time (every hour via Cloud Scheduler)
// ════════════════════════════════════════════════════════════════════════════
exports.scheduledDrawCheck = functions.pubsub
  .schedule('every 60 minutes').onRun(async () => {
    const now  = new Date().toISOString();
    const snap = await db.collection('draws')
      .where('status', '==', 'upcoming')
      .where('drawTime', '<=', now).get();
    for (const doc of snap.docs) {
      const d = doc.data();
      if (d.soldTickets > 0) {
        await executeDraw(doc.id, d.baseName, DRAW_DEFS[d.baseName] || {});
      }
    }
  });

// ─── Export ───────────────────────────────────────────────────────────────
exports.api = functions.https.onRequest(app);
