import { useEffect, useState, type FormEvent } from 'react';
import type { User } from '../types';

interface Props {
  user: User;
  documentCount: number;
  conversationCount: number;
  theme: 'light' | 'dark';
  onThemeChange: (theme: 'light' | 'dark') => void;
  onSaveName: (name: string) => Promise<void>;
  onSignOut: () => void;
}

export default function ProfilePage({
  user,
  documentCount,
  conversationCount,
  theme,
  onThemeChange,
  onSaveName,
  onSignOut,
}: Props) {
  const [name, setName] = useState(user.name);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(user.name);
  }, [user.name]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy || trimmed === user.name) return;
    setBusy(true);
    try {
      await onSaveName(trimmed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="page-content">
      <div className="page-title-row">
        <div>
          <span className="eyebrow">ACCOUNT &amp; PREFERENCES</span>
          <h1>Profile &amp; Settings</h1>
          <p>Manage your profile, workspace stats, and appearance.</p>
        </div>
      </div>

      <div className="settings-card">
        <div className="profile-hero">
          <span className="profile-hero-avatar">
            {user.name.slice(0, 1).toUpperCase()}
          </span>
          <div className="profile-hero-meta">
            <h2>{user.name}</h2>
            <p>{user.email}</p>
          </div>
          <div className="profile-hero-stats">
            <span>
              <b>{documentCount}</b>
              <small>Documents</small>
            </span>
            <span>
              <b>{conversationCount}</b>
              <small>Chats</small>
            </span>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="profile-form">
          <div className="settings-section setting-divider">
            <span className="settings-icon">◉</span>
            <div>
              <h2>Profile details</h2>
              <p>Update your display name</p>
            </div>
          </div>
          <div className="settings-fields">
            <label>
              Full name
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={80}
                required
              />
            </label>
            <label>
              Email address
              <input readOnly value={user.email} />
            </label>
          </div>
          <div className="profile-save-row">
            <button
              type="submit"
              className="secondary-action"
              disabled={busy || !name.trim() || name.trim() === user.name}
            >
              {busy ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </form>

        <div className="settings-section setting-divider">
          <span className="settings-icon">◐</span>
          <div>
            <h2>Appearance</h2>
            <p>Choose how this application looks.</p>
          </div>
        </div>
        <div className="appearance-row">
          <span>
            <b>Theme</b>
            <small>Your preference is saved in this browser.</small>
          </span>
          <div className="segmented">
            <button
              type="button"
              className={theme === 'light' ? 'selected' : ''}
              onClick={() => onThemeChange('light')}
            >
              ☼ Light
            </button>
            <button
              type="button"
              className={theme === 'dark' ? 'selected' : ''}
              onClick={() => onThemeChange('dark')}
            >
              ☾ Dark
            </button>
          </div>
        </div>

        <div className="settings-footer">
          <button type="button" className="danger-button" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </div>
    </section>
  );
}
