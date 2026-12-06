'use client';

import Header from '@/components/Header';
import AvatarDialog from '@/components/profile/AvatarDialog';
import {
  Activity, ArrowLeft, ArrowRight, Briefcase, Camera, Check, KeyRound, Loader2, Mail, MapPin,
  Phone, Save, ShieldCheck, User, X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { PageSkeleton } from '@/components/ui/Skeleton';
import { useUI } from '@/providers/UIProvider';
import {
  activityLabel, fieldErrorsFrom, initials, isDirty, isPasswordComplete,
  passwordProblems, passwordStrength, relativeTime, roleLabel, toDraft, toPayload, toProfile, validateDraft, validateAvatar, validateAvatarContent, memberSince,
  type ActivityEntry, type FieldErrors, type Profile, type ProfileDraft,
} from '@/lib/profile';

type Banner = { kind: 'ok' | 'error'; text: string } | null;

const inputClass =
  'w-full rounded-xl border border-[var(--border)] bg-[var(--bg-input)] min-h-11 py-2.5 pl-11 pr-3 text-sm outline-none transition-all focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)] disabled:opacity-60';

function Field({
  id, label, icon: Icon, error, children,
}: {
  id: string; label: string; icon: typeof User; error?: string; children: React.ReactNode;
}) {
  const errorId = `${id}-error`;
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm font-medium text-[var(--text-muted)]">
        {label}
      </label>
      <div className="relative">
        <Icon size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" aria-hidden="true" />
        {children}
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-xs text-[var(--danger)]">
          {error}
        </p>
      )}
    </div>
  );
}

function Section({
  title, icon: Icon, children,
}: {
  title: string; icon: typeof User; children: React.ReactNode;
}) {
  return (
    <section className="card overflow-hidden">
      <div className="border-b border-[var(--border)] bg-[var(--bg-input)] px-4 py-4 sm:px-6">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Icon size={16} className="text-[var(--accent)]" aria-hidden="true" />
          {title}
        </h2>
      </div>
      <div className="p-4 sm:p-6">{children}</div>
    </section>
  );
}

export default function ProfilePage() {
  const { isDarkMode, setTheme } = useUI();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const [saved, setSaved] = useState<ProfileDraft | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [savingPreferences, setSavingPreferences] = useState(false);
  const [banner, setBanner] = useState<Banner>(null);

  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [activityState, setActivityState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [activityPage, setActivityPage] = useState(0);
  const [activityAttempt, retryActivity] = useState(0);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordErrors, setPasswordErrors] = useState<FieldErrors>({});
  const [changingPassword, setChangingPassword] = useState(false);

  // Avatar dialog state
  const [showAvatarDialog, setShowAvatarDialog] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [avatarError, setAvatarError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const photoButtonRef = useRef<HTMLButtonElement>(null);

  const showBanner = useCallback((next: Banner) => {
    setBanner(next);

  }, []);

  useEffect(() => {
    let cancelled = false;

    api.getProfile()
      .then((raw) => {
        if (cancelled) return;
        const next = toProfile(raw);
        setProfile(next);
        try {
          if (window.localStorage.getItem('theme') === null) setTheme(next.is_dark_mode);
        } catch {
          // The account remains editable when browser storage is restricted.
        }
        setDraft(toDraft(next));
        setSaved(toDraft(next));
      })
      .catch(() => {
        if (!cancelled) setLoadError('We could not load your profile. Check your connection and try again.');
      });

    return () => { cancelled = true; };
  }, [setTheme]);

  useEffect(() => {
    let cancelled = false;
    api.getProfileActivity(20).then((body) => {
      if (cancelled) return;
      setActivity(Array.isArray(body?.data) ? body.data : []);
      setActivityPage(0);
      setActivityState('ready');
    }).catch(() => {
      if (!cancelled) setActivityState('failed');
    });
    return () => { cancelled = true; };
  }, [activityAttempt]);

  useEffect(() => {
    if (banner?.kind !== 'ok') return;
    const timer = window.setTimeout(() => setBanner(null), 4000);
    return () => window.clearTimeout(timer);
  }, [banner]);

  const dirty = useMemo(
    () => (draft && saved ? isDirty(draft, saved) : false),
    [draft, saved]
  );

  const ACTIVITY_PER_PAGE = 5;
  const paginatedActivity = useMemo(
    () => activity.slice(activityPage * ACTIVITY_PER_PAGE, (activityPage + 1) * ACTIVITY_PER_PAGE),
    [activity, activityPage]
  );

  const totalActivityPages = Math.ceil(activity.length / ACTIVITY_PER_PAGE);

  const strength = useMemo(() => passwordStrength(newPassword), [newPassword]);

  const savePreferences = async (patch: { is_dark_mode?: boolean; email_alerts?: boolean }) => {
    if (!profile || savingPreferences) return;
    const previousTheme = isDarkMode;
    const previousAlerts = profile.email_alerts;
    const values = {
      is_dark_mode: patch.is_dark_mode ?? isDarkMode,
      email_alerts: patch.email_alerts ?? previousAlerts,
      timezone: profile.timezone,
      locale: profile.locale,
    };
    if (patch.is_dark_mode !== undefined) setTheme(patch.is_dark_mode);
    setProfile(current => current && { ...current, ...values });
    setSavingPreferences(true);
    try {
      await api.updatePreferences(values);
      showBanner({ kind: 'ok', text: 'Preferences saved.' });
    } catch {
      if (patch.is_dark_mode !== undefined) setTheme(previousTheme);
      setProfile(current => current && { ...current, is_dark_mode: previousTheme, email_alerts: previousAlerts });
      showBanner({ kind: 'error', text: 'Could not save preferences. Try again.' });
    } finally {
      setSavingPreferences(false);
    }
  };

  const handleField = (field: keyof ProfileDraft) => (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setDraft((prev) => (prev ? { ...prev, [field]: value } : prev));
    setErrors((prev) => ({ ...prev, [field]: undefined }));
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft || !dirty || saving || savingPreferences || uploading) return;

    const local = validateDraft(draft);
    if (Object.keys(local).length > 0) {
      setErrors(local);
      return;
    }

    setSaving(true);
    setErrors({});
    try {
      const body = await api.updateProfile(toPayload(draft));
      const next = toProfile(body?.user);
      setProfile(next);
      setDraft(toDraft(next));
      setSaved(toDraft(next));
      showBanner({ kind: 'ok', text: 'Profile saved.' });
    } catch (error) {
      const fields = fieldErrorsFrom(error);
      if (Object.keys(fields).length > 0) {
        setErrors(fields);
        showBanner({ kind: 'error', text: 'Some details could not be saved.' });
      } else {
        showBanner({ kind: 'error', text: 'We could not save your profile. Please try again.' });
      }
    } finally {
      setSaving(false);
    }
  };

  const handlePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (changingPassword) return;

    if (!isPasswordComplete(newPassword, confirmPassword, currentPassword)) {
      setPasswordErrors({ password: 'Your new password does not meet the requirements yet.' });
      return;
    }
    if (currentPassword.length === 0) {
      setPasswordErrors({ current_password: 'Enter your current password to confirm this change.' });
      return;
    }

    setChangingPassword(true);
    setPasswordErrors({});
    try {
      const body = await api.changePassword({
        current_password: currentPassword,
        password: newPassword,
        password_confirmation: confirmPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      showBanner({
        kind: 'ok',
        text: body?.revoked_sessions
          ? `Password changed. ${body.revoked_sessions} other session was signed out.`
          : 'Password changed.',
      });
    } catch (error) {
      const fields = fieldErrorsFrom(error);
      if (Object.keys(fields).length > 0) {
        setPasswordErrors(fields);
      } else {
        showBanner({ kind: 'error', text: 'We could not change your password. Please try again.' });
      }
    } finally {
      setChangingPassword(false);
    }
  };

  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const problem = validateAvatar(file);
    if (problem) {
      showBanner({ kind: 'error', text: problem });
      return;
    }

    validateAvatarContent(file).then((contentProblem) => {
      if (contentProblem) {
        showBanner({ kind: 'error', text: contentProblem });
        return;
      }
      const url = URL.createObjectURL(file);
      setAvatarError('');
      setSelectedFile(file);
      setPreviewUrl(url);
      setShowAvatarDialog(true);
    });
  };

  const handleAvatarSave = async () => {
    if (!selectedFile || uploading) return;
    setUploading(true);
    setAvatarError('');
    try {
      const body = await api.uploadAvatar(selectedFile);
      setProfile((prev) => (prev ? { ...prev, avatar_url: body?.avatar_url ?? prev.avatar_url } : prev));
      showBanner({ kind: 'ok', text: 'Photo updated.' });
      setShowAvatarDialog(false);
      setSelectedFile(null);
      setPreviewUrl(null);
      photoButtonRef.current?.focus();
    } catch {
      setAvatarError('Could not upload this photo. Try again.');
    } finally {
      setUploading(false);
    }
  };

  const handleAvatarCancel = () => {
    if (uploading) return;
    setShowAvatarDialog(false);
    setSelectedFile(null);
    setPreviewUrl(null);
    photoButtonRef.current?.focus();
  };

  if (loadError) {
    return (
      <>
        <Header title="Profile" subtitle="Manage your account" />
        <main className="mx-auto w-full max-w-3xl p-4 md:p-6">
          <div className="card p-10 text-center" role="alert">
            <X size={32} className="mx-auto mb-4 text-[var(--danger)]" />
            <h2 className="font-display text-lg font-bold">Profile unavailable</h2>
            <p className="mx-auto mt-2 max-w-sm text-sm text-[var(--text-muted)]">{loadError}</p>
            <button type="button" className="btn btn-primary mx-auto mt-6" onClick={() => window.location.reload()}>
              Try again
            </button>
          </div>
        </main>
      </>
    );
  }

  if (!profile || !draft) {
    return (
      <>
        <Header title="Profile" subtitle="Manage your account" />
        <PageSkeleton label="Loading your profile…" />
      </>
    );
  }

  return (
    <>
      <Header title="Profile" subtitle="Manage your identity, sign-in and preferences" />

      <main className="mx-auto w-full max-w-6xl p-3 pb-24 sm:p-5 lg:p-8">
        <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">

          {/* Identity header */}
          <div className="xl:col-span-12">
            <section className="card overflow-hidden">
              <div className="p-5 sm:p-6">
                <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:text-left">
                  <div className="relative group">
                    {profile.avatar_url ? (
                      <img
                        src={profile.avatar_url}
                        alt={`${profile.full_name} profile photo`}
                        className="h-20 w-20 sm:h-24 sm:w-24 rounded-full border-2 border-[var(--accent)] object-cover shadow-lg"
                      />
                    ) : (
                      <div className="flex h-20 w-20 sm:h-24 sm:w-24 items-center justify-center rounded-full border-2 border-[var(--accent)] bg-[var(--accent-glow)]">
                        <span className="font-display text-3xl font-bold text-[var(--accent)]" aria-hidden="true">
                          {initials(profile.full_name)}
                        </span>
                      </div>
                    )}

                    <button
                      type="button"
                      ref={photoButtonRef}
                      onClick={() => fileRef.current?.click()}
                      disabled={uploading || saving}
                      aria-label="Change profile photo"
                      className="absolute bottom-0 right-0 min-h-9 min-w-9 rounded-full bg-[var(--accent)] p-2 text-[var(--bg-base)] shadow-xl transition-transform hover:scale-110 disabled:opacity-60"
                    >
                      {uploading ? <Loader2 size={18} className="animate-spin" /> : <Camera size={18} />}
                    </button>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={handleFileSelect}
                      className="sr-only"
                      tabIndex={-1}
                    />
                  </div>

                  <div className="min-w-0">
                  <h2 className="break-words font-display text-2xl font-bold">{profile.full_name}</h2>
                  <p className="break-all text-sm text-[var(--text-muted)]">{profile.email}</p>

                  <div className="mt-3 flex flex-wrap justify-center gap-2 sm:justify-start">
                    <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-[var(--border)] bg-[var(--bg-input)] text-xs font-medium">
                      <span className="w-2 h-2 rounded-full bg-[var(--success)]" />
                      {roleLabel(profile.role)}
                    </span>
                    {profile.facility_name && (
                      <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-[var(--border)] bg-[var(--bg-input)] text-xs font-medium">
                        <MapPin size={12} className="text-[var(--text-muted)]" aria-hidden="true" />
                        {profile.facility_name}
                      </span>
                    )}
                  </div>
                  </div>
                </div>

                <dl className="mt-5 grid grid-cols-2 gap-x-8 gap-y-4 border-t border-[var(--border)] pt-6">
                  <div className="flex flex-col">
                    <dt className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-mono">Last sign-in</dt>
                    <dd className="text-sm font-medium">{relativeTime(profile.last_login_at)}</dd>
                  </div>
                  <div className="flex flex-col">
                    <dt className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-mono">Member since</dt>
                    <dd className="text-sm font-medium">{memberSince(profile.created_at)}</dd>
                  </div>
                </dl>
              </div>
            </section>
          </div>

          {/* Account details */}
          <div className="space-y-5 xl:col-span-7">
            <Section title="Account details" icon={User}>
              <form onSubmit={handleSave} noValidate>
                <fieldset disabled={saving} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field id="profile-name" label="Full name" icon={User} error={errors.full_name}>
                    <input
                      id="profile-name"
                      name="full_name"
                      type="text"
                      className={inputClass}
                      value={draft.full_name}
                      onChange={handleField('full_name')}
                      aria-invalid={Boolean(errors.full_name)}
                      aria-describedby={errors.full_name ? 'profile-name-error' : undefined}
                      autoComplete="name"
                    />
                  </Field>

                  <Field id="profile-email" label="Email address" icon={Mail} error={errors.email}>
                    <input
                      id="profile-email"
                      name="email"
                      type="email"
                      className={inputClass}
                      value={draft.email}
                      onChange={handleField('email')}
                      aria-invalid={Boolean(errors.email)}
                      aria-describedby={errors.email ? 'profile-email-error' : undefined}
                      autoComplete="email"
                      spellCheck={false}
                    />
                  </Field>

                  <Field id="profile-phone" label="Phone number" icon={Phone} error={errors.phone}>
                    <input
                      id="profile-phone"
                      name="phone"
                      type="tel"
                      className={inputClass}
                      value={draft.phone}
                      onChange={handleField('phone')}
                      aria-invalid={Boolean(errors.phone)}
                      aria-describedby={errors.phone ? 'profile-phone-error' : undefined}
                      autoComplete="tel"
                      placeholder="+63 9XX XXX XXXX"
                    />
                  </Field>

                  <Field id="profile-designation" label="Designation" icon={Briefcase} error={errors.designation}>
                    <input
                      id="profile-designation"
                      name="designation"
                      type="text"
                      className={inputClass}
                      value={draft.designation}
                      onChange={handleField('designation')}
                      aria-invalid={Boolean(errors.designation)}
                      aria-describedby={errors.designation ? 'profile-designation-error' : undefined}
                      autoComplete="organization-title"
                      placeholder="Facility Manager"
                    />
                  </Field>
                </fieldset>

                {dirty && (
                  <p className="mt-4 text-xs text-[var(--text-muted)]">
                    You have unsaved changes.
                  </p>
                )}

                <div className="mt-8 pt-6 border-t border-[var(--border)] flex justify-end">
                  <button
                    type="submit"
                    className="btn btn-primary flex items-center gap-2 px-5 py-2.5 text-xs font-black uppercase tracking-widest"
                    disabled={!dirty || saving || savingPreferences || uploading}
                  >
                    {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                    {saving ? 'Saving' : 'Save changes'}
                  </button>
                </div>
              </form>
            </Section>

            {/* Preferences */}
            <Section title="Preferences" icon={ShieldCheck}>
              <div className="divide-y divide-[var(--divider)]">
                <label className="flex cursor-pointer items-center justify-between gap-4 px-2 py-4 hover:bg-[var(--bg-hover)] transition-colors">
                  <span>
                    <span className="block text-sm font-bold">Email alerts</span>
                    <span className="block text-xs text-[var(--text-muted)]">Save your email alert preference.</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={profile.email_alerts}
                    disabled={savingPreferences || saving}
                    onChange={e => void savePreferences({ email_alerts: e.target.checked })}
                    className="h-5 w-5 shrink-0 accent-[var(--accent)]"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between gap-4 px-2 py-4 hover:bg-[var(--bg-hover)] transition-colors">
                  <span>
                    <span className="block text-sm font-bold">Dark theme</span>
                    <span className="block text-xs text-[var(--text-muted)]">Switch between light and dark appearance.</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={isDarkMode}
                    disabled={savingPreferences || saving}
                    onChange={e => void savePreferences({ is_dark_mode: e.target.checked })}
                    className="h-5 w-5 shrink-0 accent-[var(--accent)]"
                  />
                </label>
              </div>
            </Section>
          </div>

          {/* Password + Activity */}
          <div className="space-y-5 xl:col-span-5">
            <Section title="Password" icon={KeyRound}>
              <form onSubmit={handlePassword} noValidate className="space-y-4">
                <Field id="current-password" label="Current password" icon={KeyRound} error={passwordErrors.current_password}>
                  <input
                    id="current-password"
                    type="password"
                    className={inputClass}
                    value={currentPassword}
                    onChange={(e) => {
                      setCurrentPassword(e.target.value);
                      setPasswordErrors((p) => ({ ...p, current_password: undefined }));
                    }}
                    aria-invalid={Boolean(passwordErrors.current_password)}
                    aria-describedby={passwordErrors.current_password ? 'current-password-error' : undefined}
                    autoComplete="current-password"
                  />
                </Field>

                <Field id="new-password" label="New password" icon={KeyRound} error={passwordErrors.password}>
                  <input
                    id="new-password"
                    type="password"
                    className={inputClass}
                    value={newPassword}
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      setPasswordErrors((p) => ({ ...p, password: undefined }));
                    }}
                    aria-invalid={Boolean(passwordErrors.password)}
                    aria-describedby={[newPassword && 'password-requirements', passwordErrors.password && 'new-password-error'].filter(Boolean).join(' ') || undefined}
                    autoComplete="new-password"
                  />
                </Field>

                <Field id="confirm-password" label="Confirm new password" icon={KeyRound}>
                  <input
                    id="confirm-password"
                    type="password"
                    className={inputClass}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    aria-invalid={confirmPassword.length > 0 && newPassword !== confirmPassword}
                    autoComplete="new-password"
                  />
                </Field>

                {newPassword && (
                  <div className="space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span style={{ color: strength.colour }}>{strength.label}</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{ width: `${(strength.score / 4) * 100}%`, background: strength.colour }}
                      />
                    </div>
                    <ul id="password-requirements" className="space-y-1 text-[var(--text-muted)]">
                      {passwordProblems(newPassword, confirmPassword, currentPassword).map((problem) => (
                        <li key={problem}>Needs: {problem}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <button
                  type="submit"
                  className="btn btn-primary flex w-full items-center justify-center gap-2 py-3 text-xs font-black uppercase tracking-widest"
                  disabled={changingPassword || !isPasswordComplete(newPassword, confirmPassword, currentPassword) || currentPassword.length === 0}
                >
                  {changingPassword ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
                  {changingPassword ? 'Changing' : 'Change password'}
                </button>

                <p className="text-xs text-[var(--text-muted)]">
                  Changing your password signs out every other device.
                </p>
              </form>
            </Section>

            <Section title="Recent activity" icon={Activity}>
              {activityState === 'loading' ? (
                <div className="h-32 flex items-center justify-center">
                  <Loader2 size={20} className="animate-spin text-[var(--text-muted)]" />
                </div>
              ) : activityState === 'failed' ? (
                <p role="alert" className="text-sm">Could not load activity. <button className="min-h-11 px-2 underline" onClick={() => { setActivityState('loading'); retryActivity(value => value + 1); }}>Retry</button></p>
              ) : activity.length === 0 ? (
                <div className="h-32 flex items-center justify-center">
                  <p className="text-sm text-[var(--text-muted)]">No account activity recorded yet.</p>
                </div>
              ) : (<>
                <ul className="space-y-3">
                  {paginatedActivity.map((entry) => (
                    <li
                      key={entry.id}
                      className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] p-4"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold">{activityLabel(entry.action)}</p>
                        <p className="truncate text-[11px] text-[var(--text-muted)]">
                          {entry.details}
                          {entry.ip ? ` · ${entry.ip}` : ''}
                        </p>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)]">
                        {relativeTime(entry.time)}
                      </span>
                    </li>
                  ))}
                </ul>
                {totalActivityPages > 1 && (
                  <div className="mt-4 flex items-center justify-between px-2">
                    <button
                      type="button"
                      onClick={() => setActivityPage((p) => Math.max(p - 1, 0))}
                      disabled={activityPage === 0}
                      className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-input)] text-xs font-medium disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      <ArrowLeft size={14} className="shrink-0" />
                      Previous
                    </button>
                    <span className="text-xs text-[var(--text-muted)]">
                      Page {activityPage + 1} of {totalActivityPages}
                    </span>
                    <button
                      type="button"
                      onClick={() => setActivityPage((p) => Math.min(p + 1, totalActivityPages - 1))}
                      disabled={activityPage >= totalActivityPages - 1}
                      className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg-input)] text-xs font-medium disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      Next
                      <ArrowRight size={14} className="shrink-0" />
                    </button>
                  </div>
                )}
                </>
              )}
            </Section>
          </div>
        </div>

        {banner && (
          <div
            role="status"
            aria-live="polite"
            className="fixed inset-x-3 bottom-4 z-50 flex items-start gap-3 rounded-xl border bg-[var(--bg-elevated)] px-4 py-3 text-sm shadow-xl sm:left-auto sm:right-6 sm:max-w-sm"
            style={{
              borderColor: banner.kind === 'ok' ? 'var(--success)' : 'var(--danger)',
              color: 'var(--text-primary)',
            }}
          >
            {banner.kind === 'ok' ? <Check size={16} className="mt-0.5 shrink-0" /> : <X size={16} className="mt-0.5 shrink-0" />}
            <span className="flex-1">{banner.text}</span>
            <button type="button" onClick={() => setBanner(null)} aria-label="Dismiss profile message" className="rounded-md p-1"><X size={16} aria-hidden="true" /></button>
          </div>
        )}

        {showAvatarDialog && (
          <AvatarDialog
            file={selectedFile}
            previewUrl={previewUrl}
            uploading={uploading}
            onSave={handleAvatarSave}
            onCancel={handleAvatarCancel}
            onClose={handleAvatarCancel}
            error={avatarError}
          />
        )}
      </main>
    </>
  );
}
