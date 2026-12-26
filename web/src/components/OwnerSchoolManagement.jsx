import React, { useCallback, useEffect, useState } from 'react';
import {
  listOwnerSchoolTokenUsage,
  updateOwnerSchool,
  deleteOwnerSchool,
  requestOwnerSchoolEmailCode,
  verifyOwnerSchoolEmailCode,
  requestSchoolPhoneCode,
  verifySchoolPhoneCode
} from '../api';
import { phoneFieldValue, registrationPhoneNumber, PHONE_COUNTRIES } from './RegistrationContactField';
import SchoolSyllabusField from './SchoolSyllabusField';
import OwnerCurriculum from './OwnerCurriculum';
import { useOwnerSchoolDirectory } from '../ownerPageData';

function isAuthError(error) {
  return error?.status === 401 || error?.status === 403;
}

function deleteConfirmationPhrase(schoolName) {
  const name = String(schoolName || '').trim();
  return `delete ${name} permanently`;
}

export default function OwnerSchoolManagement({ token, onSessionExpired }) {
  const [directory, refreshSchools] = useOwnerSchoolDirectory(token);
  const schools = directory || [];
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [editing, setEditing] = useState(null);
  const [curriculumSchool, setCurriculumSchool] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [confirmation, setConfirmation] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('recent');
  const [usage, setUsage] = useState(null);
  const [usageError, setUsageError] = useState('');
  const [usageRefresh, setUsageRefresh] = useState(0);

  const load = useCallback(async (options) => {
    setLoading(true);
    setError('');
    try {
      await refreshSchools(options);
    } catch (e) {
      if (isAuthError(e)) await onSessionExpired(e.message);
      else setError(e.message || 'Could not load registered schools.');
    } finally {
      setLoading(false);
    }
  }, [refreshSchools, onSessionExpired]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    let active = true;
    async function loadUsage() {
      try {
        const result = await listOwnerSchoolTokenUsage(token);
        if (!Array.isArray(result?.usage)) throw new Error('Invalid token usage response.');
        if (active) setUsage(new Map(result.usage.map((row) => [row.schoolId, row])));
      } catch (e) {
        if (!active) return;
        if (isAuthError(e)) await onSessionExpired(e.message);
        else setUsageError(e.message || 'Could not load token usage.');
      }
    }
    loadUsage();
    return () => { active = false; };
  }, [token, onSessionExpired, usageRefresh]);

  function refreshUsage() {
    setUsageError('');
    setUsageRefresh((value) => value + 1);
  }

  function beginEdit(school) {
    if (editing?.id === school.id) {
      setEditing(null);
      setError('');
      return;
    }
    setDeleting(null);
    setConfirmation('');
    setEditing({
      id: school.id,
      schoolName: school.schoolName || '',
      branch: school.branch || '',
      location: school.location || '',
      syllabus: school.syllabus || '',
      syllabusTouched: false,
      email: school.email || '',
      originalEmail: school.email || '',
      emailChallengeId: '',
      emailCode: '',
      emailVerificationId: '',
      emailExpiresAt: '',
      emailError: '',
      phone: phoneFieldValue(school.phone || ''),
      originalPhone: school.phone || '',
      phoneError: ''
    });
    setConfirmation('');
    setError('');
    setNote('');
  }

  async function sendEmailCode() {
    if (!editing) return;
    const email = String(editing.email || '').trim().toLowerCase();
    setBusy('email-send');
    setError('');
    try {
      const result = await requestOwnerSchoolEmailCode(editing.id, email, token);
      setEditing((value) => ({ ...value, emailChallengeId: result.challengeId, emailCode: '', emailError: '', emailVerificationId: '', emailExpiresAt: '' }));
    } catch (e) {
      if (isAuthError(e)) await onSessionExpired(e.message);
      else setEditing((value) => ({ ...value, emailError: e.message || 'Could not send the email code.' }));
    } finally {
      setBusy('');
    }
  }

  async function verifyEmailCode() {
    if (!editing) return;
    setBusy('email-verify');
    setError('');
    try {
      const email = String(editing.email || '').trim().toLowerCase();
      const result = await verifyOwnerSchoolEmailCode(editing.id, email, editing.emailChallengeId, editing.emailCode, token);
      setEditing((value) => ({
        ...value,
        emailVerificationId: result.verificationId,
        emailExpiresAt: result.expiresAt,
        emailError: ''
      }));
    } catch (e) {
      if (isAuthError(e)) await onSessionExpired(e.message);
      else setEditing((value) => ({ ...value, emailError: e.message || 'Could not verify the email code.' }));
    } finally {
      setBusy('');
    }
  }

  async function sendPhoneCode() {
    if (!editing) return;
    const phone = registrationPhoneNumber(editing.phone);
    if (!phone) {
      setEditing((value) => ({ ...value, phoneError: 'Enter a valid mobile number.' }));
      return;
    }
    setBusy('phone-send');
    setEditing((value) => ({ ...value, phoneError: '' }));
    try {
      const result = await requestSchoolPhoneCode({
        role: 'school',
        accountId: editing.id,
        country: editing.phone.country,
        phone
      }, token);
      setEditing((value) => ({
        ...value,
        phone: { ...value.phone, challengeId: result.challengeId },
        phoneError: ''
      }));
    } catch (e) {
      if (isAuthError(e)) await onSessionExpired(e.message);
      else setEditing((value) => ({ ...value, phoneError: e.message || 'Could not send the SMS code.' }));
    } finally {
      setBusy('');
    }
  }

  async function verifyPhoneCode() {
    if (!editing) return;
    setBusy('phone-verify');
    try {
      const phone = registrationPhoneNumber(editing.phone);
      const result = await verifySchoolPhoneCode({
        role: 'school',
        accountId: editing.id,
        country: editing.phone.country,
        phone,
        challengeId: editing.phone.challengeId,
        code: editing.phone.code
      }, token);
      setEditing((value) => ({
        ...value,
        phone: {
          ...value.phone,
          phone: result.phone,
          verificationId: result.verificationId,
          expiresAt: result.expiresAt,
          code: ''
        },
        phoneError: ''
      }));
    } catch (e) {
      if (isAuthError(e)) await onSessionExpired(e.message);
      else setEditing((value) => ({ ...value, phoneError: e.message || 'Could not verify the SMS code.' }));
    } finally {
      setBusy('');
    }
  }

  async function saveEdit(e) {
    e.preventDefault();
    if (!editing) return;
    if (editing.syllabusTouched && !editing.syllabus.trim()) {
      setError('Select or specify a syllabus before saving.');
      return;
    }
    const emailChanged = String(editing.email).trim().toLowerCase() !== String(editing.originalEmail).trim().toLowerCase();
    const phoneNumber = registrationPhoneNumber(editing.phone);
    const phoneChanged = phoneNumber && phoneNumber !== String(editing.originalPhone || '').trim();
    const phoneCleared = !editing.phone.number.trim() && !!String(editing.originalPhone || '').trim();
    if (emailChanged && !editing.emailVerificationId) {
      setEditing((value) => ({ ...value, emailError: 'Verify the new email address before saving.' }));
      return;
    }
    if (phoneChanged && !editing.phone.verificationId) {
      setEditing((value) => ({ ...value, phoneError: 'Verify the new mobile number before saving.' }));
      return;
    }

    setBusy('save');
    setError('');
    try {
      const payload = {
        schoolName: editing.schoolName,
        branch: editing.branch,
        location: editing.location
      };
      if (editing.syllabus.trim()) payload.syllabus = editing.syllabus.trim();
      if (emailChanged) {
        payload.email = String(editing.email).trim().toLowerCase();
        payload.emailVerificationId = editing.emailVerificationId;
      }
      if (phoneChanged) {
        payload.phone = phoneNumber;
        payload.country = editing.phone.country;
        payload.phoneVerificationId = editing.phone.verificationId;
      } else if (phoneCleared) {
        payload.phone = null;
      }
      const result = await updateOwnerSchool(editing.id, payload, token);
      setNote(`${result.school.schoolName} was updated successfully.`);
      setEditing(null);
      await load({ force: true });
    } catch (e) {
      if (isAuthError(e)) await onSessionExpired(e.message);
      else setError(e.message || 'Could not update the school.');
    } finally {
      setBusy('');
    }
  }

  async function confirmDelete(e) {
    e.preventDefault();
    if (!deleting) return;
    const requiredPhrase = deleteConfirmationPhrase(deleting.schoolName);
    if (confirmation !== requiredPhrase) {
      setError(`Type "${requiredPhrase}" exactly to confirm.`);
      return;
    }
    setBusy('delete');
    setError('');
    try {
      const result = await deleteOwnerSchool(deleting.id, confirmation, token);
      setNote(`${deleting.schoolName} was permanently deleted. ${result.deletedStudentCount} student accounts and ${result.deletedTeacherCount} teacher accounts were removed.`);
      setDeleting(null);
      setConfirmation('');
      await load({ force: true });
    } catch (e) {
      if (isAuthError(e)) await onSessionExpired(e.message);
      else setError(e.message || 'The school could not be deleted.');
    } finally {
      setBusy('');
    }
  }

  const tokenTotal = (schoolId) => {
    const row = usage?.get(schoolId);
    return row ? row.inputTokens + row.outputTokens : 0;
  };
  const visibleSchools = schools.filter((school) =>
    [school.schoolName, school.branch, school.location, school.email]
      .some((value) => value?.toLowerCase().includes(query.trim().toLowerCase())) ||
      school.id === editing?.id || school.id === deleting?.id);
  if (sort === 'usage' && usage) visibleSchools.sort((a, b) => tokenTotal(b.id) - tokenTotal(a.id));
  if (sort === 'name') visibleSchools.sort((a, b) => (a.schoolName || '').localeCompare(b.schoolName || ''));
  const stats = [
    ['Registered schools', schools.length],
    ['Students', schools.reduce((total, school) => total + Number(school.studentCount || 0), 0)],
    ['Teachers', schools.reduce((total, school) => total + Number(school.teacherCount || 0), 0)],
    ['AI tokens · 30 days', usage && !usageError ? schools.reduce((total, school) => total + tokenTotal(school.id), 0) : null],
  ];

  return (
    <section className="eg-owner-school-management">
      <div className="eg-owner-school-header">
        <div>
          <span className="eg-owner-school-eyebrow">Owner administration</span>
          <h2>School directory &amp; usage</h2>
          <p>Manage your schools and compare AI token usage over the last 30 UTC days.</p>
        </div>
        <button type="button" className="eg-owner-school-refresh" disabled={loading || !!busy} onClick={() => { load(); refreshUsage(); }}>
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>
      {note ? <p className="rg-otp-note" role="status">{note}</p> : null}
      {error ? <p className="rg-error" role="alert">{error}</p> : null}
      <dl className="eg-owner-directory-stats" aria-label="School directory totals">
        {stats.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{loading || error || value === null ? '—' : value.toLocaleString()}</dd></div>)}
      </dl>
      <p className="eg-owner-directory-caption">AI token totals cover the current UTC day and the previous 29 days, starting from when tracking was enabled.</p>
      {usageError ? <div className="eg-owner-dash-error" role="alert">
        <span>{usageError}</span><button type="button" className="eg-owner-dash-link" onClick={refreshUsage}>Retry token usage</button>
      </div> : null}
      <div className="eg-owner-directory-filters">
        <label>Search schools<input type="search" placeholder="School, location or email" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <label>Sort by<select value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="recent">Newest registered</option>
          <option value="name">School name</option>
          <option value="usage" disabled={!usage || Boolean(usageError)}>Highest token usage</option>
        </select></label>
      </div>

      {loading ? (
        <div className="eg-owner-school-list" aria-label="Registered schools list">
          <div className="eg-owner-school-skeleton" />
          <div className="eg-owner-school-skeleton" />
        </div>
      ) : error && schools.length === 0 ? null : schools.length === 0 ? (
        <p className="eg-owner-school-empty">No schools are registered yet.</p>
      ) : visibleSchools.length === 0 ? (
        <p className="eg-owner-school-empty">No schools match your search.</p>
      ) : (
        <div className="eg-owner-school-list">
          {visibleSchools.map((school) => (
            <article className="eg-owner-school-card" key={school.id}>
              <div className="eg-owner-school-details">
                <h3>{school.schoolName || 'Unnamed school'}</h3>
                <p><strong>Branch:</strong> {school.branch || 'Not set'}</p>
                <p><strong>Location:</strong> {school.location || 'Not set'}</p>
                <p><strong>Syllabus:</strong> {school.syllabus || 'Not set'}</p>
                <p><strong>Email:</strong> {school.email || 'Not set'}</p>
                <p><strong>Phone:</strong> {school.phone || 'Not set'}</p>
                <p className="eg-owner-school-counts">{Number(school.teacherCount || 0)} teachers · {Number(school.studentCount || 0)} students</p>
              </div>
              <div className="eg-owner-directory-usage" role="group" aria-label={`${school.schoolName || 'School'} token usage`}>
                <span>AI tokens · Last 30 days</span>
                <strong>{usage && !usageError ? tokenTotal(school.id).toLocaleString() : '—'}</strong>
                {usage && !usageError ? <small>{(usage.get(school.id)?.inputTokens ?? 0).toLocaleString()} input · {(usage.get(school.id)?.outputTokens ?? 0).toLocaleString()} output</small> : null}
              </div>
              <div className="eg-owner-school-actions">
                <button type="button" className="eg-owner-school-edit" aria-expanded={curriculumSchool === school.id}
                  onClick={() => setCurriculumSchool((id) => id === school.id ? null : school.id)}>Subjects &amp; curriculum</button>
                <button type="button" className="eg-owner-school-edit" disabled={!!busy} onClick={() => beginEdit(school)}>Edit</button>
                <button type="button" className="eg-owner-school-delete" disabled={!!busy} onClick={() => {
                  if (deleting?.id === school.id) {
                    setDeleting(null);
                    setConfirmation('');
                    setError('');
                    return;
                  }
                  setEditing(null);
                  setDeleting(school);
                  setConfirmation('');
                  setError('');
                  setNote('');
                }}>Delete permanently</button>
              </div>
              {curriculumSchool === school.id && <OwnerCurriculum school={school} token={token} onSessionExpired={onSessionExpired} />}

              {editing?.id === school.id ? (
                <form className="eg-owner-school-inline" aria-label={`Edit ${school.schoolName || 'school'}`} onSubmit={saveEdit}>
                  <div className="eg-owner-school-modal-head">
                    <div>
                      <span className="eg-owner-school-eyebrow">Edit school</span>
                      <h2>{editing.schoolName || 'School details'}</h2>
                    </div>
                    <button type="button" className="eg-owner-school-close" disabled={!!busy} onClick={() => setEditing(null)}>Close</button>
                  </div>
                  <label>School name
                    <input required value={editing.schoolName} onChange={(e) => setEditing({ ...editing, schoolName: e.target.value })} />
                  </label>
                  <label>Branch
                    <input required value={editing.branch} onChange={(e) => setEditing({ ...editing, branch: e.target.value })} />
                  </label>
                  <label>Location
                    <input required value={editing.location} onChange={(e) => setEditing({ ...editing, location: e.target.value })} />
                  </label>
                  <SchoolSyllabusField required={Boolean(school.syllabus)} value={editing.syllabus} disabled={!!busy}
                    onChange={(syllabus) => setEditing((value) => ({ ...value, syllabus, syllabusTouched: true }))} />

                  {String(editing.email).trim().toLowerCase() === String(editing.originalEmail).trim().toLowerCase() ? (
                    <label>School email
                      <input type="email" value={editing.email} onChange={(e) => setEditing({ ...editing, email: e.target.value, emailChallengeId: '', emailCode: '', emailVerificationId: '', emailExpiresAt: '', emailError: '' })} />
                    </label>
                  ) : (
                    <div className="eg-owner-contact-edit">
                      <label>New school email
                        <input type="email" value={editing.email} onChange={(e) => setEditing({ ...editing, email: e.target.value, emailChallengeId: '', emailCode: '', emailVerificationId: '', emailExpiresAt: '', emailError: '' })} />
                      </label>
                      {!editing.emailVerificationId ? (
                        <>
                          <button type="button" disabled={!!busy} onClick={sendEmailCode}>{busy === 'email-send' ? 'Sending...' : 'Send email verification code'}</button>
                          {editing.emailChallengeId ? (
                            <div className="eg-owner-code-row">
                              <label>Email verification code
                                <input inputMode="numeric" maxLength={6} value={editing.emailCode} onChange={(e) => setEditing({ ...editing, emailCode: e.target.value.replace(/\D/g, '').slice(0, 6) })} />
                              </label>
                              <button type="button" disabled={!!busy || editing.emailCode.length !== 6} onClick={verifyEmailCode}>{busy === 'email-verify' ? 'Verifying...' : 'Verify email'}</button>
                            </div>
                          ) : null}
                        </>
                      ) : <p className="sd-phone-verified" role="status">Verified {editing.email}</p>}
                      {editing.emailError ? <p className="rg-error" role="alert">{editing.emailError}</p> : null}
                    </div>
                  )}

                  <div className="eg-owner-contact-edit">
                    <label>Country
                      <select value={editing.phone.country} onChange={(e) => setEditing({
                        ...editing,
                        phone: { ...phoneFieldValue(''), country: e.target.value, number: '' },
                        phoneError: ''
                      })}>
                        {PHONE_COUNTRIES.map(({ country, name, code }) => (
                          <option key={country} value={country}>{name} (+{code})</option>
                        ))}
                      </select>
                    </label>
                    <label>Mobile number
                      <input type="tel" value={editing.phone.number} onChange={(e) => setEditing({
                        ...editing,
                        phone: { ...editing.phone, number: e.target.value, challengeId: '', code: '', verificationId: '', expiresAt: '' },
                        phoneError: ''
                      })} />
                    </label>
                    {editing.phone.verificationId ? (
                      <p className="sd-phone-verified" role="status">Verified {editing.phone.phone}</p>
                    ) : registrationPhoneNumber(editing.phone) !== String(editing.originalPhone || '').trim() ? (
                      <>
                        <button type="button" disabled={!!busy || !registrationPhoneNumber(editing.phone)} onClick={sendPhoneCode}>{busy === 'phone-send' ? 'Sending...' : 'Send SMS verification code'}</button>
                        {editing.phone.challengeId ? (
                          <div className="eg-owner-code-row">
                            <label>SMS verification code
                              <input inputMode="numeric" maxLength={6} value={editing.phone.code || ''} onChange={(e) => setEditing({
                                ...editing,
                                phone: { ...editing.phone, code: e.target.value.replace(/\D/g, '').slice(0, 6) }
                              })} />
                            </label>
                            <button type="button" disabled={!!busy || (editing.phone.code || '').length !== 6} onClick={verifyPhoneCode}>{busy === 'phone-verify' ? 'Verifying...' : 'Verify number'}</button>
                          </div>
                        ) : null}
                      </>
                    ) : <p className="sd-phone-help">Phone unchanged; verification is not required.</p>}
                    {String(editing.originalPhone || '').trim() ? (
                      <button type="button" disabled={!!busy} onClick={() => setEditing({
                        ...editing,
                        phone: { ...phoneFieldValue(''), country: editing.phone.country, number: '', verificationId: '', expiresAt: '', challengeId: '', code: '' },
                        phoneError: ''
                      })}>Clear mobile number</button>
                    ) : null}
                    {editing.phoneError ? <p className="rg-error" role="alert">{editing.phoneError}</p> : null}
                  </div>

                  <div className="eg-owner-school-modal-actions">
                    <button type="button" className="eg-owner-school-close" disabled={!!busy} onClick={() => setEditing(null)}>Cancel</button>
                    <button type="submit" className="eg-owner-school-save" disabled={!!busy}>{busy === 'save' ? 'Saving...' : 'Save changes'}</button>
                  </div>
                </form>
              ) : null}

              {deleting?.id === school.id ? (
                <form className="eg-owner-delete-inline" onSubmit={confirmDelete}>
                  <span className="eg-owner-school-eyebrow">Permanent deletion warning</span>
                  <h2>Delete {deleting.schoolName}?</h2>
                  <p>This permanently removes this school, every linked teacher and student account, and its recorded learning/support data in the database.</p>
                  <p><strong>It does not remove shared provider backups immediately.</strong> Existing backups retain normal expiry (up to seven days). Any older upload not recorded in the asset registry must be handled by manual upload review.</p>
                  <p>School ID: <code>{deleting.id}</code></p>
                  <label>Type <strong>{deleteConfirmationPhrase(deleting.schoolName)}</strong> to confirm
                    <input required autoComplete="off" value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
                  </label>
                  <div className="eg-owner-school-modal-actions">
                    <button type="button" className="eg-owner-school-close" disabled={!!busy} onClick={() => setDeleting(null)}>Cancel</button>
                    <button type="submit" className="eg-owner-school-delete-confirm" disabled={!!busy || confirmation !== deleteConfirmationPhrase(deleting.schoolName)}>{busy === 'delete' ? 'Deleting permanently...' : 'Delete permanently'}</button>
                  </div>
                </form>
              ) : null}
            </article>
          ))}
        </div>
      )}

    </section>
  );
}
