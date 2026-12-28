import { useState, type FormEvent } from 'react';
import { EyeIcon, EyeOffIcon, FileIcon, SparkIcon } from '../components/Icons';

export interface AuthPageProps {
  mode: 'login' | 'signup';
  setMode: (mode: 'login' | 'signup') => void;
  name: string;
  setName: (name: string) => void;
  email: string;
  setEmail: (email: string) => void;
  password: string;
  setPassword: (password: string) => void;
  error: string;
  status?: string;
  busy: boolean;
  onSubmit: (event: FormEvent) => void;
}

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

export default function AuthPage(props: AuthPageProps) {
  const { mode, setMode, name, setName, email, setEmail, password, setPassword, error, status, busy, onSubmit } = props;
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [localError, setLocalError] = useState('');

  const isSignup = mode === 'signup';
  const passwordTooShort = isSignup && password.length > 0 && password.length < MIN_PASSWORD_LENGTH;
  const passwordTooLong = password.length > MAX_PASSWORD_LENGTH;
  const passwordMismatch = isSignup && confirmPassword.length > 0 && confirmPassword !== password;

  const handleModeSwitch = () => {
    if (busy) return;
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
    setLocalError('');
    setMode(isSignup ? 'login' : 'signup');
  };

  const handleSubmit = (event: FormEvent) => {
    if (passwordTooLong) {
      event.preventDefault();
      setLocalError('Password must be 128 characters or fewer.');
      return;
    }
    if (isSignup) {
      if (password.length < MIN_PASSWORD_LENGTH) {
        event.preventDefault();
        setLocalError('Password must be at least 8 characters.');
        return;
      }
      if (confirmPassword !== password) {
        event.preventDefault();
        setLocalError('Passwords do not match.');
        return;
      }
    }
    setLocalError('');
    onSubmit(event);
  };

  const displayError = localError || error;
  const submitDisabled = busy || passwordMismatch;

  return <main className="auth-page">
    <section className="auth-aside">
      <div className="brand"><span className="brand-mark"><FileIcon /></span><span>AI Document Chatbot</span></div>
      <div className="auth-pitch"><span className="eyebrow">YOUR KNOWLEDGE, IN CONTEXT</span><h1>Documents that<br />talk back.</h1><p>Bring your files together and get clear, sourced answers in seconds.</p><div className="auth-proof"><span className="proof-icon"><SparkIcon /></span><span><b>Grounded in your documents</b><small>Every answer points back to its source.</small></span></div></div>
      <small className="aside-foot">A calmer way to work with information</small>
    </section>
    <section className="auth-main"><div className="auth-card">
      <div className="mobile-brand brand"><span className="brand-mark"><FileIcon /></span><span>AI Document Chatbot</span></div>
      <span className="eyebrow">{mode === 'login' ? 'WELCOME BACK' : 'GET STARTED'}</span>
      <h2>{mode === 'login' ? 'Sign in to AI Document Chatbot' : 'Create your account'}</h2>
      <p className="auth-subtitle">{mode === 'login' ? 'Pick up where you left off.' : 'Your documents, organized in one place.'}</p>
      <form onSubmit={handleSubmit} className="auth-form">
        {isSignup && <label>Your name<input autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Alex Morgan" required maxLength={80} /></label>}
        <label>Email address<input autoComplete="email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required /></label>
        <div className="auth-field">
          <label htmlFor="auth-password">Password</label>
          <div className="password-field">
            <input
              id="auth-password"
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                if (localError) setLocalError('');
              }}
              placeholder={isSignup ? 'At least 8 characters' : 'Enter your password'}
              minLength={isSignup ? MIN_PASSWORD_LENGTH : 1}
              maxLength={MAX_PASSWORD_LENGTH}
              required
            />
            <button
              type="button"
              className="password-toggle"
              onClick={() => setShowPassword((visible) => !visible)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              title={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOffIcon /> : <EyeIcon />}
            </button>
          </div>
          {isSignup && <small className="field-hint">Use 8–128 characters. No special character requirements.</small>}
          {passwordTooShort && <div className="field-error" role="alert">Password must be at least 8 characters.</div>}
          {passwordTooLong && <div className="field-error" role="alert">Password must be 128 characters or fewer.</div>}
        </div>
        {isSignup && (
          <div className="auth-field">
            <label htmlFor="auth-confirm-password">Confirm password</label>
            <div className="password-field">
              <input
                id="auth-confirm-password"
                autoComplete="new-password"
                type={showConfirmPassword ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(event) => {
                  setConfirmPassword(event.target.value);
                  if (localError) setLocalError('');
                }}
                placeholder="Re-enter your password"
                minLength={MIN_PASSWORD_LENGTH}
                maxLength={MAX_PASSWORD_LENGTH}
                aria-invalid={passwordMismatch}
                required
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowConfirmPassword((visible) => !visible)}
                aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showConfirmPassword}
                title={showConfirmPassword ? 'Hide password' : 'Show password'}
              >
                {showConfirmPassword ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            </div>
            {passwordMismatch && <div className="field-error" role="alert">Passwords do not match.</div>}
          </div>
        )}
        {busy && status && <div className="form-status" role="status" aria-live="polite"><span className="inline-spinner" aria-hidden="true" /><span>{status}</span></div>}
        {displayError && <div className="form-error" role="alert">{displayError}</div>}
        <button className="primary-action full" type="submit" disabled={submitDisabled} aria-busy={busy}>{busy ? (status || 'Please wait…') : isSignup ? 'Create account' : 'Sign in'}<span>→</span></button>
      </form>
      <p className="auth-switch">{isSignup ? 'Already have an account?' : 'New here?'} <button type="button" disabled={busy} onClick={handleModeSwitch}>{isSignup ? 'Sign in' : 'Create an account'}</button></p>
      <p className="privacy-note">Your documents are private to your account.</p>
    </div></section>
  </main>;
}
