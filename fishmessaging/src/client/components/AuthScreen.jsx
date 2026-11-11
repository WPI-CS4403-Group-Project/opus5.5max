import { useState } from 'react';
import { LuEye, LuEyeOff } from 'react-icons/lu';
import { displayNameError, passwordError, PASSWORD_MIN, usernameError } from '../../shared/rules.ts';
import { api, ApiError } from '../api.js';
import { enterApp } from '../store.js';
import { Brand, Field } from './ui.jsx';

/** A tiny conversation that plays once on load: the product, explaining itself. */
function DemoConversation() {
  return (
    <div className="demo" aria-hidden="true">
      <div className="demo-row demo-theirs">
        <span className="demo-avatar">D</span>
        <p className="demo-bubble">Are you coming to the reef later?</p>
      </div>
      <div className="demo-row demo-mine">
        <p className="demo-bubble">Leaving in five minutes</p>
      </div>
      <div className="demo-row demo-mine">
        <p className="demo-bubble">
          Make that ten <span className="demo-edited">Edited</span>
        </p>
      </div>
      <div className="demo-receipt">
        <span className="demo-avatar demo-avatar-small">D</span>
        Read 9:41 AM
      </div>
    </div>
  );
}

export function AuthScreen() {
  const [mode, setMode] = useState('signin');
  const [values, setValues] = useState({ username: '', displayName: '', password: '' });
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const isSignup = mode === 'signup';

  const update = (key) => (event) => {
    const { value } = event.target;
    setValues((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };

  const switchMode = () => {
    setMode(isSignup ? 'signin' : 'signup');
    setErrors({});
    setFormError('');
  };

  const submit = async (event) => {
    event.preventDefault();
    setFormError('');
    const username = values.username.trim();
    const problems = {};
    if (isSignup) {
      const usernameProblem = usernameError(username);
      if (usernameProblem) problems.username = usernameProblem;
      if (values.displayName.trim()) {
        const displayNameProblem = displayNameError(values.displayName);
        if (displayNameProblem) problems.displayName = displayNameProblem;
      }
      const passwordProblem = passwordError(values.password, username);
      if (passwordProblem) problems.password = passwordProblem;
    } else {
      if (!username) problems.username = 'Enter your username.';
      if (!values.password) problems.password = 'Enter your password.';
    }
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;

    setBusy(true);
    try {
      const { user } = isSignup
        ? await api.signup({ username, password: values.password, displayName: values.displayName.trim() || undefined })
        : await api.login({ username, password: values.password });
      await enterApp(user);
    } catch (error) {
      if (error instanceof ApiError && error.fields) setErrors(error.fields);
      else setFormError(error instanceof ApiError ? error.message : 'Something went wrong. Please try again.');
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <section className="auth-hero">
        <Brand size={40} />
        <div className="auth-pitch">
          <h1 className="auth-headline">Your friends, one chat at a time.</h1>
          <p className="auth-lede">Add friends by username, message them one-on-one, and see the moment they’ve read it.</p>
        </div>
        <DemoConversation />
      </section>

      <main className="auth-panel">
        <form className="auth-form" onSubmit={submit} noValidate>
          <h2 className="auth-title">{isSignup ? 'Create your account' : 'Sign in'}</h2>

          <Field label="Username" htmlFor="auth-username" error={errors.username} hint={isSignup ? 'Letters, numbers, dots and underscores. Friends find you with this.' : undefined}>
            <input
              id="auth-username"
              className="input"
              value={values.username}
              onChange={update('username')}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={40}
              aria-invalid={Boolean(errors.username)}
              aria-describedby={errors.username ? 'auth-username-error' : undefined}
              autoFocus
            />
          </Field>

          {isSignup && (
            <Field label="Display name" htmlFor="auth-display-name" error={errors.displayName} hint="Optional. The name your friends see.">
              <input
                id="auth-display-name"
                className="input"
                value={values.displayName}
                onChange={update('displayName')}
                autoComplete="nickname"
                maxLength={60}
                aria-invalid={Boolean(errors.displayName)}
              />
            </Field>
          )}

          <Field label="Password" htmlFor="auth-password" error={errors.password} hint={isSignup ? `At least ${PASSWORD_MIN} characters.` : undefined}>
            <div className="input-with-button">
              <input
                id="auth-password"
                className="input"
                type={showPassword ? 'text' : 'password'}
                value={values.password}
                onChange={update('password')}
                autoComplete={isSignup ? 'new-password' : 'current-password'}
                maxLength={200}
                aria-invalid={Boolean(errors.password)}
                aria-describedby={errors.password ? 'auth-password-error' : undefined}
              />
              <button type="button" className="icon-button" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>
                {showPassword ? <LuEyeOff /> : <LuEye />}
              </button>
            </div>
          </Field>

          {formError && (
            <p className="form-error" role="alert">
              {formError}
            </p>
          )}

          <button type="submit" className="button button-primary button-block" disabled={busy}>
            {busy ? (isSignup ? 'Creating your account…' : 'Signing in…') : isSignup ? 'Create account' : 'Sign in'}
          </button>

          <p className="auth-switch">
            {isSignup ? 'Already have an account?' : 'New to FishMessaging?'}{' '}
            <button type="button" className="link-button" onClick={switchMode}>
              {isSignup ? 'Sign in' : 'Create an account'}
            </button>
          </p>
        </form>
      </main>
    </div>
  );
}
