import { useRef, useState } from 'react';
import { LuCamera, LuLogOut } from 'react-icons/lu';
import { displayNameError, passwordError, PASSWORD_MIN } from '../../shared/rules.ts';
import { ApiError } from '../api.js';
import { changePassword, notifyError, removeAvatar, signOut, toast, updateDisplayName, uploadAvatar, useStore } from '../store.js';
import { AvatarCropper } from './AvatarCropper.jsx';
import { Avatar, Dialog, Field } from './ui.jsx';

const MAX_PICK_BYTES = 25 * 1024 * 1024; // the photo is shrunk in the browser before upload

export function SettingsDialog({ onClose }) {
  const me = useStore((s) => s.me);
  const fileInput = useRef(null);
  const [cropping, setCropping] = useState(null);
  const [removingPhoto, setRemovingPhoto] = useState(false);

  const [displayName, setDisplayName] = useState(me.displayName);
  const [nameError, setNameError] = useState('');
  const [savingName, setSavingName] = useState(false);

  const [passwords, setPasswords] = useState({ current: '', next: '' });
  const [passwordErrors, setPasswordErrors] = useState({});
  const [savingPassword, setSavingPassword] = useState(false);

  const pickPhoto = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast('Choose an image file, like a JPG or PNG photo.', { kind: 'error' });
      return;
    }
    if (file.size > MAX_PICK_BYTES) {
      toast('That photo is too large. Choose one under 25 MB.', { kind: 'error' });
      return;
    }
    setCropping(file);
  };

  const saveName = async (event) => {
    event.preventDefault();
    const value = displayName.trim();
    const problem = displayNameError(value);
    if (problem) {
      setNameError(problem);
      return;
    }
    setSavingName(true);
    try {
      await updateDisplayName(value);
      setDisplayName(value);
      toast('Display name saved.', { kind: 'success' });
    } catch (error) {
      if (error instanceof ApiError && error.fields?.displayName) setNameError(error.fields.displayName);
      else notifyError(error);
    } finally {
      setSavingName(false);
    }
  };

  const savePassword = async (event) => {
    event.preventDefault();
    const problems = {};
    if (!passwords.current) problems.currentPassword = 'Enter your current password.';
    const problem = passwordError(passwords.next, me.username);
    if (problem) problems.newPassword = problem;
    setPasswordErrors(problems);
    if (Object.keys(problems).length > 0) return;
    setSavingPassword(true);
    try {
      await changePassword(passwords.current, passwords.next);
      setPasswords({ current: '', next: '' });
      toast('Password changed. You’ve been signed out on your other devices.', { kind: 'success' });
    } catch (error) {
      if (error instanceof ApiError && error.fields) setPasswordErrors(error.fields);
      else notifyError(error);
    } finally {
      setSavingPassword(false);
    }
  };

  const deletePhoto = async () => {
    setRemovingPhoto(true);
    try {
      await removeAvatar();
    } catch (error) {
      notifyError(error);
    } finally {
      setRemovingPhoto(false);
    }
  };

  const nameChanged = displayName.trim() !== me.displayName;

  return (
    <Dialog title="Profile and settings" onClose={onClose} className="dialog-settings">
      <section className="settings-profile" aria-label="Profile photo">
        <Avatar user={me} size={88} />
        <div className="settings-identity">
          <p className="settings-name">{me.displayName}</p>
          <p className="settings-username">@{me.username}</p>
          <div className="button-row">
            <button type="button" className="button button-small button-secondary" onClick={() => fileInput.current?.click()}>
              <LuCamera aria-hidden="true" /> {me.avatarUrl ? 'Change photo' : 'Add a photo'}
            </button>
            {me.avatarUrl && (
              <button type="button" className="button button-small button-quiet" onClick={deletePhoto} disabled={removingPhoto}>
                Remove photo
              </button>
            )}
          </div>
          <input ref={fileInput} type="file" accept="image/*" hidden onChange={pickPhoto} />
        </div>
      </section>

      <form className="settings-section" onSubmit={saveName} noValidate>
        <h3 className="settings-heading">Display name</h3>
        <Field label="Name your friends see" htmlFor="settings-display-name" error={nameError}>
          <div className="input-row">
            <input
              id="settings-display-name"
              className="input"
              value={displayName}
              maxLength={60}
              onChange={(event) => {
                setDisplayName(event.target.value);
                setNameError('');
              }}
              autoComplete="nickname"
            />
            <button type="submit" className="button button-primary" disabled={!nameChanged || savingName}>
              {savingName ? 'Saving…' : 'Save'}
            </button>
          </div>
        </Field>
      </form>

      <form className="settings-section" onSubmit={savePassword} noValidate>
        <h3 className="settings-heading">Password</h3>
        <input type="text" name="username" autoComplete="username" value={me.username} readOnly hidden />
        <Field label="Current password" htmlFor="settings-current-password" error={passwordErrors.currentPassword}>
          <input
            id="settings-current-password"
            className="input"
            type="password"
            autoComplete="current-password"
            value={passwords.current}
            onChange={(event) => setPasswords((p) => ({ ...p, current: event.target.value }))}
          />
        </Field>
        <Field label="New password" htmlFor="settings-new-password" error={passwordErrors.newPassword} hint={`At least ${PASSWORD_MIN} characters. Changing it signs you out everywhere else.`}>
          <input
            id="settings-new-password"
            className="input"
            type="password"
            autoComplete="new-password"
            value={passwords.next}
            onChange={(event) => setPasswords((p) => ({ ...p, next: event.target.value }))}
          />
        </Field>
        <button type="submit" className="button button-secondary" disabled={savingPassword || !passwords.current || !passwords.next}>
          {savingPassword ? 'Changing…' : 'Change password'}
        </button>
      </form>

      <div className="settings-footer">
        <button type="button" className="button button-quiet" onClick={() => void signOut()}>
          <LuLogOut aria-hidden="true" /> Sign out
        </button>
      </div>

      {cropping && (
        <AvatarCropper
          file={cropping}
          onCancel={() => setCropping(null)}
          onSave={async (image) => {
            await uploadAvatar(image);
            setCropping(null);
            toast('Profile photo updated.', { kind: 'success' });
          }}
        />
      )}
    </Dialog>
  );
}
