import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { getOwnerAccess, schoolRegisterRequestOtp, schoolRegisterVerifyOtp } from '../api';
import { createOwnerClient } from '../ownerAuthClient';
import TechnicalSupport from './TechnicalSupport';
import SchoolEnquiriesInbox from './SchoolEnquiriesInbox';
import RegistrationContactField, { EMPTY_REGISTRATION_PHONE, isRegistrationVerified, registrationPhoneNumber } from './RegistrationContactField';
import OwnerSchoolManagement from './OwnerSchoolManagement';
import OwnerCurriculum from './OwnerCurriculum';
import OwnerVisualLearning from './OwnerVisualLearning';
import SchoolSyllabusField from './SchoolSyllabusField';
import OwnerDashboard from './OwnerDashboard';

// The MFA-verified owner session survives a page refresh in this browser tab
// only (sessionStorage), and is removed on sign-out, expiry or inactivity.
// While the owner keeps using the portal it is renewed before it expires;
// an hour without activity signs the owner out.
const OWNER_SESSION_KEY = 'AcademiX.ownerSession';
const OWNER_IDLE_LIMIT_MS = 60 * 60 * 1000;
const OWNER_REFRESH_LEAD_MS = 2 * 60 * 1000;
const OWNER_REFRESH_RETRY_MS = 30 * 1000;
const OWNER_EXPIRED_MESSAGE = 'Your owner session expired. Sign in and verify MFA again.';
const OWNER_IDLE_MESSAGE = 'You were signed out after an hour of inactivity. Sign in and verify MFA again.';
const OWNER_ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'];

function readStoredOwnerSession() {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(OWNER_SESSION_KEY) || 'null');
    const now = Date.now();
    const lastActivity = Number.isFinite(stored?.last_activity) ? stored.last_activity : now;
    const usable = stored?.access_token && Number.isFinite(stored.expires_at) &&
      (stored.expires_at * 1000 > now + 5000 || stored.refresh_token);
    if (usable && now - lastActivity < OWNER_IDLE_LIMIT_MS) return { ...stored, last_activity: lastActivity };
  } catch (_) { /* unreadable storage means no stored session */ }
  forgetOwnerSession();
  return null;
}

function rememberOwnerSession(session, lastActivity) {
  try {
    window.sessionStorage.setItem(OWNER_SESSION_KEY, JSON.stringify({
      access_token: session.access_token,
      refresh_token: session.refresh_token || '',
      expires_at: session.expires_at,
      last_activity: lastActivity,
      user: { email: session.user?.email || '' },
    }));
  } catch (_) { /* storage unavailable: the session stays in memory only */ }
}

function rememberOwnerActivity(lastActivity) {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(OWNER_SESSION_KEY) || 'null');
    if (stored) window.sessionStorage.setItem(OWNER_SESSION_KEY, JSON.stringify({ ...stored, last_activity: lastActivity }));
  } catch (_) { /* ignore */ }
}

function isOwnerAuthFailure(failure) {
  return [400, 401, 403].includes(failure?.status) || failure?.name === 'AuthApiError';
}

function forgetOwnerSession() {
  try { window.sessionStorage.removeItem(OWNER_SESSION_KEY); } catch (_) { /* ignore */ }
}

function clearOwnerHash() {
  if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
}

function OwnerPasswordField({ label, ...inputProps }) {
  const id = useId();
  const [visible, setVisible] = useState(false);

  return (
    <label htmlFor={id}>
      {label}
      <div className="rg-password-field">
        <input {...inputProps} id={id} type={visible ? 'text' : 'password'} />
        <button
          type="button"
          className="rg-eye-btn"
          aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          aria-pressed={visible}
          aria-controls={id}
          onClick={() => setVisible((value) => !value)}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
            {visible ? <path d="m3 3 18 18" /> : null}
          </svg>
        </button>
      </div>
    </label>
  );
}

export default function OwnerPortal() {
  const [client] = useState(createOwnerClient);
  const [restored] = useState(() => (client ? readStoredOwnerSession() : null));
  // An expired stored token is renewed before any owner page renders.
  const [restoredFresh] = useState(() => !!restored && restored.expires_at * 1000 > Date.now() + 5000);
  const [phase, setPhase] = useState(restored ? (restoredFresh ? 'register' : 'restoring') : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [session, setSession] = useState(restored);
  const [factorId, setFactorId] = useState('');
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const epoch = useRef(0);
  const sessionRef = useRef(restored);
  const lastActivity = useRef(restored?.last_activity || Date.now());
  const lastActivitySaved = useRef(0);
  const refreshing = useRef(null);
  sessionRef.current = session;

  useEffect(() => () => {
    epoch.current += 1;
    if (client) {
      client.auth.signOut({ scope: 'local' }).then(({ error: signOutError }) => {
        if (signOutError) console.error('Owner sign-out failed:', signOutError.message);
      });
    }
  }, [client]);

  const clearSession = useCallback(() => {
    epoch.current += 1;
    forgetOwnerSession();
    setSession(null);
    setPhase('login');
    setPassword('');
    setFactorId('');
    setQr('');
    setCode('');
    setBusy(false);
    clearOwnerHash();
  }, []);

  const signOut = useCallback(async (message = '') => {
    clearSession();
    setError(message);
    const { error: signOutError } = await client.auth.signOut({ scope: 'local' });
    if (signOutError) setError(message || signOutError.message);
  }, [client, clearSession]);

  // Renews the MFA session with its refresh token. Auth failures (or an
  // already expired token) sign out; transient failures are retried.
  const extendSession = useCallback(() => {
    if (refreshing.current) return refreshing.current;
    const current = epoch.current;
    const previous = sessionRef.current;
    refreshing.current = (async () => {
      try {
        if (!previous?.refresh_token) throw Object.assign(new Error(OWNER_EXPIRED_MESSAGE), { status: 401 });
        const { data, error: refreshError } = await client.auth.refreshSession({ refresh_token: previous.refresh_token });
        if (refreshError) throw refreshError;
        if (!data?.session?.access_token) throw new Error('The owner session could not be renewed.');
        const access = await getOwnerAccess(data.session.access_token);
        if (!access?.mfaVerified) throw Object.assign(new Error(OWNER_EXPIRED_MESSAGE), { status: 403 });
        if (current !== epoch.current) return;
        const next = {
          ...data.session,
          expires_at: data.session.expires_at || Math.floor(Date.now() / 1000) + data.session.expires_in,
        };
        rememberOwnerSession(next, lastActivity.current);
        setSession(next);
        setPhase('register');
      } catch (failure) {
        if (current !== epoch.current) return;
        if (isOwnerAuthFailure(failure) || !previous || previous.expires_at * 1000 <= Date.now()) {
          await signOut(OWNER_EXPIRED_MESSAGE);
        }
      } finally {
        refreshing.current = null;
      }
    })();
    return refreshing.current;
  }, [client, signOut]);

  // A restored session opens immediately; confirm it is still a valid,
  // MFA-verified owner session in the background.
  useEffect(() => {
    if (!restored || !restoredFresh) return undefined;
    let active = true;
    getOwnerAccess(restored.access_token).then((access) => {
      if (active && !access?.mfaVerified) signOut('Verify your authenticator again to continue.');
    }).catch((accessError) => {
      if (active && [401, 403].includes(accessError?.status)) signOut(accessError.message);
    });
    return () => { active = false; };
  }, [restored, restoredFresh, signOut]);

  // Before MFA completes, the password-only session simply expires.
  useEffect(() => {
    if (!session || phase === 'register' || phase === 'restoring') return undefined;
    const timeout = setTimeout(() => {
      signOut(OWNER_EXPIRED_MESSAGE);
    }, Math.max(0, session.expires_at * 1000 - Date.now()));
    return () => clearTimeout(timeout);
  }, [session, phase, signOut]);

  // Verified sessions: renew shortly before expiry while the owner is active;
  // sign out after an hour without activity.
  const verifiedSession = phase === 'register' || phase === 'restoring' ? session : null;
  useEffect(() => {
    if (!verifiedSession) return undefined;
    let timer;
    let cancelled = false;
    const schedule = (minimumDelay = 0) => {
      const idleAt = lastActivity.current + OWNER_IDLE_LIMIT_MS;
      const refreshAt = verifiedSession.expires_at * 1000 - OWNER_REFRESH_LEAD_MS;
      timer = setTimeout(tick, Math.max(minimumDelay, Math.min(idleAt, refreshAt) - Date.now()));
    };
    const tick = async () => {
      const now = Date.now();
      if (now - lastActivity.current >= OWNER_IDLE_LIMIT_MS) {
        signOut(OWNER_IDLE_MESSAGE);
        return;
      }
      if (now >= verifiedSession.expires_at * 1000 - OWNER_REFRESH_LEAD_MS) {
        await extendSession();
        // A successful renewal replaces the session and reschedules.
        if (!cancelled) schedule(OWNER_REFRESH_RETRY_MS);
        return;
      }
      schedule();
    };
    schedule();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [verifiedSession, extendSession, signOut]);

  useEffect(() => {
    if (phase !== 'register') return undefined;
    const markActivity = () => {
      const now = Date.now();
      // Activity after the idle limit (for example on waking a sleeping
      // computer) must not revive the session.
      if (now - lastActivity.current >= OWNER_IDLE_LIMIT_MS) {
        signOut(OWNER_IDLE_MESSAGE);
        return;
      }
      lastActivity.current = now;
      if (now - lastActivitySaved.current > 15000) {
        lastActivitySaved.current = now;
        rememberOwnerActivity(now);
      }
    };
    const options = { capture: true, passive: true };
    OWNER_ACTIVITY_EVENTS.forEach((name) => window.addEventListener(name, markActivity, options));
    return () => OWNER_ACTIVITY_EVENTS.forEach((name) => window.removeEventListener(name, markActivity, options));
  }, [phase, signOut]);

  useEffect(() => {
    if (phase === 'restoring') extendSession();
  }, [phase, extendSession]);

  async function run(action) {
    const current = epoch.current;
    const active = () => current === epoch.current;
    setBusy(true);
    setError('');
    try {
      await action(active);
    } catch (e) {
      if (active()) setError(e.message || 'The owner request failed. Please try again.');
    } finally {
      if (active()) setBusy(false);
    }
  }

  async function prepareMfa(active) {
    const { data, error: factorError } = await client.auth.mfa.listFactors();
    if (factorError) throw factorError;
    if (!active()) return;
    const verified = data.totp.find((factor) => factor.status === 'verified');
    setCode('');
    if (verified) {
      setFactorId(verified.id);
      setPhase('verify');
      return;
    }
    // An interrupted setup leaves an unverified factor. Only remove those,
    // never an already verified authenticator.
    for (const factor of data.all.filter((f) => f.factor_type === 'totp' && f.status === 'unverified')) {
      const { error: removeError } = await client.auth.mfa.unenroll({ factorId: factor.id });
      if (removeError) throw removeError;
      if (!active()) return;
    }
    const { data: enrolled, error: enrollError } = await client.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName: 'AcademiX Owner',
      issuer: 'AcademiX',
    });
    if (enrollError) throw enrollError;
    if (!active()) return;
    setFactorId(enrolled.id);
    const svg = enrolled.totp.qr_code.replace(/^data:image\/svg\+xml;utf-8,/, '');
    setQr(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    setPhase('setup');
  }

  function login(e) {
    e.preventDefault();
    run(async (active) => {
      const { data, error: loginError } = await client.auth.signInWithPassword({ email: email.trim(), password });
      if (loginError) throw loginError;
      if (!active()) return;
      setPassword('');
      try {
        await getOwnerAccess(data.session.access_token);
      } catch (accessError) {
        await signOut(accessError.message);
        return;
      }
      if (!active()) return;
      setSession(data.session);
      await prepareMfa(active);
    });
  }

  function verify(e) {
    e.preventDefault();
    run(async (active) => {
      const { data, error: mfaError } = await client.auth.mfa.challengeAndVerify({ factorId, code });
      if (mfaError) throw mfaError;
      if (!active()) return;
      const access = await getOwnerAccess(data.access_token);
      if (!active()) return;
      if (!access.mfaVerified) throw new Error('MFA verification is required. Please try again.');
      const verified = { ...data, expires_at: Math.floor(Date.now() / 1000) + data.expires_in };
      lastActivity.current = Date.now();
      setSession(verified);
      rememberOwnerSession(verified, lastActivity.current);
      setQr('');
      setCode('');
      clearOwnerHash();
      setPhase('register');
    });
  }

  if (client && phase === 'restoring') return <div className="rg-shell" aria-busy="true" />;

  if (client && phase === 'register') {
    const token = session.access_token;
    return <OwnerDashboard token={token} email={session.user?.email || email.trim()} onSignOut={signOut}
      renderSection={(section) => (
        section === 'support-inbox' ? <TechnicalSupport ownerToken={token} onAuthError={signOut} /> :
          section === 'school-enquiries' ? <SchoolEnquiriesInbox token={token} onAuthError={signOut} /> :
            section === 'registered-schools' ? <OwnerSchoolManagement token={token} onSessionExpired={signOut} /> :
              section === 'curriculum-upload' ? <OwnerCurriculum token={token} onSessionExpired={signOut} /> :
              section === 'visual-learning' ? <OwnerVisualLearning token={token} onSessionExpired={signOut} /> :
              <OwnerSchoolRegistration token={token} onSessionExpired={signOut} />
      )}
    />;
  }

  return (
    <div className="rg-shell">
      <main className="rg-card eg-owner-card">
        <header className="rg-head">
          <img src="/logo.png" alt="AcademiX" className="rg-logo" />
          <p className="rg-kicker">Private owner access</p>
          <h1>AcademiX Owner</h1>
          <p>Only the configured owner can register schools. Authenticator verification is required.</p>
        </header>
        {!client ? (
          <p className="rg-error" role="alert">Owner sign-in is not configured. Set the website Supabase URL and public anon key, then rebuild.</p>
        ) : phase === 'login' ? (
          <form className="rg-form" onSubmit={login}>
            <label>Owner email<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
            <OwnerPasswordField label="Password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            <button type="submit" className="rg-submit" disabled={busy}>{busy ? 'Signing in...' : 'Owner sign in'}</button>
          </form>
        ) : (
          <form className="rg-form" onSubmit={verify}>
            {phase === 'setup' ? (
              <>
                <h2>Set up your authenticator</h2>
                <p>Scan this QR code with your authenticator app, then enter its six-digit code. Keep a secure backup in your authenticator before continuing.</p>
                <img className="eg-owner-qr" src={qr} alt="Scan to set up your owner authenticator" />
              </>
            ) : <h2>Verify your authenticator</h2>}
            <label>Authenticator code<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} /></label>
            <button type="submit" className="rg-submit" disabled={busy || code.length !== 6}>{busy ? 'Verifying...' : 'Verify & continue'}</button>
            <button type="button" className="rg-link-btn" disabled={busy} onClick={() => run(prepareMfa)}>Retry authenticator setup</button>
          </form>
        )}
        {error ? <p className="rg-error" role="alert">{error}</p> : null}
        <div className="eg-owner-actions">
          {phase !== 'login' ? <button type="button" className="rg-link-btn" disabled={busy} onClick={() => signOut()}>Owner sign out</button> : null}
          <a href="/">Back to portal login</a>
        </div>
      </main>
    </div>
  );
}

function OwnerSchoolRegistration({ token, onSessionExpired }) {
  const emptySchool = { schoolName: '', branch: 'Main Branch', location: '', syllabus: '', email: '', password: '' };
  const [school, setSchool] = useState(emptySchool);
  const [step, setStep] = useState('details');
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [phone, setPhone] = useState(EMPTY_REGISTRATION_PHONE);

  async function requestCode() {
    await schoolRegisterRequestOtp({ ...school, country: phone.country, phone: registrationPhoneNumber(phone) }, token);
    setSchool((value) => ({ ...value, password: '' }));
    setOtp('');
    setNote(`A school email verification code was sent to ${school.email}. It expires in 10 minutes.`);
    setStep('otp');
  }

  async function submit(e) {
    e.preventDefault();
    if (step === 'details' && !school.syllabus.trim()) {
      setError('Select a syllabus before continuing.');
      return;
    }
    if (!isRegistrationVerified(phone)) {
      setError('Verify the school mobile number by SMS before continuing.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (step === 'details') {
        await requestCode();
      } else {
        const result = await schoolRegisterVerifyOtp(school.email, otp, token, phone.verificationId);
        setNote(`${result.school.schoolName} was registered successfully. Its administrator can now use School Login with the school email and password you set.`);
        setSchool(emptySchool);
        setPhone(EMPTY_REGISTRATION_PHONE);
        setOtp('');
        setStep('details');
      }
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        await onSessionExpired(e.message);
      } else {
        setError(e.message || 'School registration failed. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="rg-form" onSubmit={submit}>
      <p>Your owner session stays separate from the school account you create.</p>
      {note ? <p className="rg-otp-note" role="status">{note}</p> : null}
      <RegistrationContactField role="school" value={phone} onChange={setPhone} token={token}
        verificationMode="required" disabled={busy || step !== 'details'} onAuthError={onSessionExpired} />
      {step === 'details' ? (
        <>
          {[
            ['schoolName', 'School name', 'text'],
            ['branch', 'Branch', 'text'],
            ['location', 'Location', 'text'],
            ['email', 'School email', 'email'],
            ['password', 'School password', 'password'],
          ].map(([field, label, type]) => (
            field === 'password' ? (
              <OwnerPasswordField key={field} label={label} required autoComplete="new-password" minLength={8} value={school[field]} onChange={(e) => setSchool({ ...school, [field]: e.target.value })} />
            ) : (
              <label key={field}>{label}<input required type={type} autoComplete="off" value={school[field]} onChange={(e) => setSchool({ ...school, [field]: e.target.value })} /></label>
            )
          ))}
          <SchoolSyllabusField required disabled={busy} value={school.syllabus}
            onChange={(syllabus) => setSchool((value) => ({ ...value, syllabus }))} />
          <p className="sd-phone-help">Both mobile and email verification are required. Verify the mobile number above, then send the school email code.</p>
          <button type="submit" className="rg-submit" disabled={busy || !isRegistrationVerified(phone)}>{busy ? 'Sending code...' : 'Send school verification code'}</button>
        </>
      ) : (
        <>
          <label>School email verification code<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} /></label>
          <button type="submit" className="rg-submit" disabled={busy || otp.length !== 6 || !isRegistrationVerified(phone)}>{busy ? 'Creating school...' : 'Verify & register school'}</button>
          <button type="button" className="rg-link-btn" disabled={busy} onClick={() => { setStep('details'); setOtp(''); setNote('Re-enter the school password and submit the details to send a new code.'); setError(''); }}>Change details / request a new code</button>
        </>
      )}
      {error ? <p className="rg-error" role="alert">{error}</p> : null}
    </form>
  );
}
