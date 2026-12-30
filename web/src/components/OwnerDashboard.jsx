import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createOwnerPageData, OwnerPageData, useOwnerSchoolDirectory } from '../ownerPageData';

const sections = [
  { id: 'dashboard', label: 'Dashboard', title: 'Welcome, Admin', description: 'Manage schools, support and enquiries across AcademiX.' },
  { id: 'register-school', label: 'Register school', title: 'Register a school', description: 'Create a school account and verify its administrator’s contact details.', action: 'Add a school' },
  { id: 'registered-schools', label: 'Registered schools', title: 'Registered schools', description: 'Manage school profiles and administrator contact details.' },
  { id: 'curriculum-upload', label: 'Curriculum Upload', title: 'Curriculum Upload', description: 'Publish shared Units to every school using the selected syllabus.' },
  { id: 'visual-learning', label: 'Visual Learning', title: 'Visual Learning', description: 'Generate, review and approve animated Unit videos for each syllabus.' },
  { id: 'support-inbox', label: 'Support Inbox', title: 'Support Inbox', description: 'Review and respond to technical support requests.', action: 'Open support inbox' },
  { id: 'school-enquiries', label: 'School enquiries', title: 'School enquiries', description: 'Follow up with prospective schools that contacted AcademiX.', action: 'Review enquiries' },
];

const icons = {
  dashboard: 'm3 10 9-7 9 7v10h-6v-6H9v6H3z',
  'register-school': 'M5 3h10l4 4v14H5z M14 3v5h5 M9 14h6m-3-3v6',
  'registered-schools': 'M3 21h18M5 21V10l7-5 7 5v11M12 5V2h5v3h-5M10 21v-5h4v5M8 12h1m6 0h1',
  'curriculum-upload': 'M3 4h6a3 3 0 0 1 3 3v14a3 3 0 0 0-3-3H3z M12 7a3 3 0 0 1 3-3h6v14h-6a3 3 0 0 0-3 3',
  'visual-learning': 'M3 5h18v12H3z M10 9v4l4-2z M8 21h8M12 17v4',
  'support-inbox': 'M4 13v-1a8 8 0 0 1 16 0v5a4 4 0 0 1-4 4h-3M4 12h3v6H4a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2zm13 0h3a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-3z',
  'school-enquiries': 'M3 5h18v12H9l-6 4z M7 9h10M7 13h7',
  students: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4m-3-12a4 4 0 0 1 0 8 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
  teachers: 'M9 21h6m-3-4v4M3 3h18v14H3z M7 8h10m-10 4h6',
  shield: 'M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z m-3-10 2 2 4-4',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  logout: 'M10 17l5-5-5-5m5 5H3m9-9h8v18h-8',
};

function OwnerIcon({ name }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>;
}

function OwnerOverview({ token, onSessionExpired, onNavigate }) {
  const [schools, refreshSchools] = useOwnerSchoolDirectory(token);
  const [error, setError] = useState('');
  const [request, setRequest] = useState(0);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        await refreshSchools();
      } catch (e) {
        if (!active) return;
        if (e.status === 401 || e.status === 403) await onSessionExpired(e.message);
        else setError(e.message || 'Could not load the school overview.');
      }
    }
    load();
    return () => { active = false; };
  }, [refreshSchools, onSessionExpired, request]);

  const stats = [
    { icon: 'registered-schools', label: 'Registered schools', value: schools?.length, detail: 'Schools on AcademiX' },
    { icon: 'students', label: 'Total students', value: schools?.reduce((total, school) => total + Number(school.studentCount || 0), 0), detail: 'Across registered schools' },
    { icon: 'teachers', label: 'Total teachers', value: schools?.reduce((total, school) => total + Number(school.teacherCount || 0), 0), detail: 'Across registered schools' },
  ];

  return (
    <>
      {error && <div className="eg-owner-dash-error" role="alert">
        <span>{error}</span>
        <button type="button" className="eg-owner-dash-link" onClick={() => { setError(''); setRequest((value) => value + 1); }}>Retry overview</button>
      </div>}
      <section className="eg-owner-dash-stats" aria-label="School statistics" aria-busy={!schools && !error}>
        {stats.map(({ icon, label, value, detail }) => (
          <div className="eg-owner-dash-stat eg-owner-dash-card" key={icon}>
            <span className={`eg-owner-dash-icon is-${icon}`}><OwnerIcon name={icon} /></span>
            <dl><dt>{label}</dt><dd>{Number.isFinite(value) ? value.toLocaleString() : '—'}</dd></dl>
            <small>{detail}</small>
          </div>
        ))}
      </section>
      <section className="eg-owner-dash-card eg-owner-dash-quick" aria-labelledby="owner-quick-heading">
        <div className="eg-owner-dash-section-head"><div><h2 id="owner-quick-heading">Quick actions</h2><p>Get straight to the tools you use most.</p></div></div>
        <div className="eg-owner-dash-tiles">
          {sections.filter(({ action }) => action).map(({ id, action, description }) => (
            <button type="button" key={id} onClick={() => onNavigate(id)}>
              <span className="eg-owner-dash-icon"><OwnerIcon name={id} /></span>
              <span><strong>{action}</strong><small>{description}</small></span>
              <OwnerIcon name="arrow" />
            </button>
          ))}
        </div>
      </section>
      <section className="eg-owner-dash-card" aria-labelledby="owner-recent-heading" aria-busy={!schools && !error}>
        <div className="eg-owner-dash-section-head">
          <div><h2 id="owner-recent-heading">Recently registered schools</h2><p>The latest additions to your school directory.</p></div>
          <button type="button" className="eg-owner-dash-link" onClick={() => onNavigate('registered-schools')}>View all schools <OwnerIcon name="arrow" /></button>
        </div>
        {schools?.length > 0 ? (
          <div className="eg-owner-dash-table-wrap" role="region" aria-label="Recently registered schools table" tabIndex={0}>
            <table className="eg-owner-dash-table">
              <thead><tr><th scope="col">School</th><th scope="col">Location</th><th scope="col">Students</th><th scope="col">Teachers</th></tr></thead>
              <tbody>{schools.slice(0, 5).map((school) => (
                <tr key={school.id}>
                  <th scope="row"><span className="eg-owner-dash-school-cell"><span className="eg-owner-dash-icon"><OwnerIcon name="registered-schools" /></span><span>{school.schoolName || 'Unnamed school'}<small>{school.branch || '—'}</small></span></span></th>
                  <td>{school.location || '—'}</td>
                  <td>{Number(school.studentCount || 0).toLocaleString()}</td>
                  <td>{Number(school.teacherCount || 0).toLocaleString()}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : schools ? <p className="eg-owner-dash-empty">No schools have been registered yet.</p> : error ? null : <div className="eg-owner-dash-placeholder" aria-hidden="true" />}
      </section>
    </>
  );
}

const sectionFromHash = () => sections.find(({ id }) => window.location.hash === `#${id}`)?.id || 'dashboard';

export default function OwnerDashboard({ token, email, onSignOut, renderSection }) {
  const pageData = useMemo(createOwnerPageData, [token]);
  const [activeSection, setActiveSection] = useState(sectionFromHash);
  // Sections stay mounted once opened so switching back keeps their state.
  const [visited, setVisited] = useState(() => [sectionFromHash()]);
  const scrollPositions = useRef({});
  const restoreScroll = useRef(false);
  const section = sections.find(({ id }) => id === activeSection);

  useEffect(() => {
    const sync = () => setActiveSection(sectionFromHash());
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  useEffect(() => {
    setVisited((ids) => (ids.includes(activeSection) ? ids : [...ids, activeSection]));
    if (restoreScroll.current) {
      restoreScroll.current = false;
      window.scrollTo(0, scrollPositions.current[activeSection] || 0);
    }
  }, [activeSection]);

  function navigate(id) {
    if (id === activeSection) return;
    scrollPositions.current[activeSection] = window.scrollY;
    restoreScroll.current = true;
    window.location.hash = id;
    setActiveSection(id);
  }

  return (
    <OwnerPageData.Provider value={pageData}><div className="eg-owner-dash">
      <aside className="eg-owner-dash-sidebar">
        <div className="eg-owner-dash-brand">
          <span className="eg-owner-dash-brand-mark"><svg viewBox="0 0 40 40" fill="none" aria-hidden="true"><path d="m3 15 17-8 17 8-17 8z" fill="#fff"/><path d="M10 20v8c6 5 14 5 20 0v-8l-10 5z" fill="#cdb7ff"/><path d="M35 17v12" stroke="#fff" strokeWidth="2" strokeLinecap="round"/></svg></span>
          <span><strong>AcademiX</strong><small>Owner workspace</small></span>
        </div>
        <nav className="eg-owner-dash-nav" aria-label="Owner tools">
          {sections.map(({ id, label }) => (
            <button type="button" key={id} aria-current={id === activeSection ? 'page' : undefined} onClick={() => navigate(id)}>
              <OwnerIcon name={id} />{label}
            </button>
          ))}
        </nav>
        <div className="eg-owner-dash-sidebar-foot"><OwnerIcon name="shield" /><span>Private owner access<br /><small>Authenticator verified</small></span></div>
      </aside>
      <main className="eg-owner-dash-main">
        <header className="eg-owner-dash-top">
          <div><p className="eg-owner-dash-eyebrow">Owner workspace</p><h1>{section.title}</h1><p className="eg-owner-dash-description">{section.description}</p></div>
          <div className="eg-owner-dash-account">
            <span className="eg-owner-dash-avatar" aria-hidden="true">A</span>
            <div><strong>AcademiX Admin</strong><small>{email}</small></div>
            <button type="button" aria-label="Owner sign out" title="Owner sign out" onClick={() => onSignOut()}><OwnerIcon name="logout" /></button>
          </div>
        </header>
        {visited.map((id) => (id === 'dashboard'
          ? <div key={id} className="eg-owner-dash-view" hidden={id !== activeSection}><OwnerOverview token={token} onSessionExpired={onSignOut} onNavigate={navigate} /></div>
          : <div key={id} className={`eg-owner-dash-card eg-owner-dash-panel is-${id}`} hidden={id !== activeSection}>{renderSection(id)}</div>))}
      </main>
    </div></OwnerPageData.Provider>
  );
}
