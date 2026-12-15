import React, { useEffect, useState } from 'react';
import api from '../api';
import { Calendar, Clock, User as UserIcon, ChevronDown, ChevronUp, Send } from 'lucide-react';

interface Appointment {
  id: string;
  appointmentDate: string;
  startTime: string;
  endTime: string;
  status: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';
  symptoms: string;
  urgencyLevel: string | null;
  chiefComplaint: string | null;
  suggestedQuestions: string[] | null;
  clinicalNotes: string | null;
  patientAge: number | null;
  patientGender: string | null;
  allergies: string | null;
  medicalHistory: string | null;
  currentMedications: string | null;
  patient: { id: string; name: string };
}

interface EmergencyContact {
  patientName: string;
  phone: string | null;
  email: string;
  emergencyContact: { name: string; phone: string } | null;
}

const URGENCY_BADGE: Record<string, string> = {
  High: 'badge-red', Medium: 'badge-orange', Low: 'badge-green',
};

const STATUS_BADGE: Record<string, string> = {
  SCHEDULED: 'badge-blue', COMPLETED: 'badge-green', CANCELLED: 'badge-red',
};

const DoctorDashboard = () => {
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [notesForm, setNotesForm] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [msg, setMsg] = useState<Record<string, { text: string; type: string }>>({});
  const [emergency, setEmergency] = useState<Record<string, EmergencyContact | 'error'>>({});
  const [calendar, setCalendar] = useState<{ hasProfile: boolean; connected: boolean } | null>(null);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [calendarNotice, setCalendarNotice] = useState<{ text: string; type: string } | null>(null);

  useEffect(() => {
    api.get('/doctor/appointments')
      .then(r => setAppointments(r.data.appointments))
      .catch(() => {})
      .finally(() => setLoading(false));

    api.get('/calendar/status').then(r => setCalendar(r.data)).catch(() => {});

    // Google redirects back here with ?calendar=connected|error&reason=...
    const params = new URLSearchParams(window.location.search);
    const result = params.get('calendar');
    if (result) {
      const reasons: Record<string, string> = {
        access_denied: 'Access was denied on the Google consent screen.',
        no_refresh_token: 'Google did not return a refresh token. Remove MediLink from your Google account permissions and try again.',
        no_profile: 'Your doctor profile has not been set up yet. Ask an admin to create it, then connect again.',
        invalid_state: 'The connection link expired. Please try again.',
      };
      setCalendarNotice(result === 'connected'
        ? { text: 'Google Calendar connected. New appointments will appear in your calendar.', type: 'success' }
        : { text: reasons[params.get('reason') || ''] || 'Could not connect Google Calendar. Please try again.', type: 'error' });
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  // Patient phone/email are private; this lookup is written to an audit log on the server.
  const revealEmergencyContact = async (apptId: string) => {
    if (!window.confirm('Show this patient\'s emergency contact details? This access is recorded in an audit log and should only be used in an emergency.')) return;
    try {
      const res = await api.get(`/doctor/appointments/${apptId}/emergency-contact`);
      setEmergency(prev => ({ ...prev, [apptId]: res.data }));
    } catch {
      setEmergency(prev => ({ ...prev, [apptId]: 'error' }));
    }
  };

  const connectCalendar = async () => {
    setCalendarBusy(true);
    try {
      const res = await api.get('/calendar/auth');
      window.location.href = res.data.url;
    } catch {
      setCalendarNotice({ text: 'Could not start Google sign-in. Please try again.', type: 'error' });
      setCalendarBusy(false);
    }
  };

  const disconnectCalendar = async () => {
    setCalendarBusy(true);
    try {
      await api.delete('/calendar/disconnect');
      setCalendar(c => (c ? { ...c, connected: false } : c));
      setCalendarNotice({ text: 'Google Calendar disconnected.', type: 'success' });
    } catch {
      setCalendarNotice({ text: 'Could not disconnect. Please try again.', type: 'error' });
    } finally { setCalendarBusy(false); }
  };

  const submitNotes = async (apptId: string) => {
    const notes = notesForm[apptId];
    if (!notes?.trim()) return;
    setSubmitting(apptId);
    setMsg(prev => ({ ...prev, [apptId]: { text: '', type: '' } }));
    try {
      const res = await api.post(`/doctor/appointments/${apptId}/post-visit`, { clinicalNotes: notes });
      const queued = res.data.notifications?.patientEmailQueued !== false;
      setMsg(prev => ({ ...prev, [apptId]: {
        text: queued ? 'Notes submitted. The AI summary is being emailed to the patient.' : 'Notes submitted, but the summary email could not be queued. Ask an admin to check email delivery.',
        type: queued ? 'success' : 'error',
      } }));
      setAppointments(prev => prev.map(a => a.id === apptId ? { ...a, status: 'COMPLETED', clinicalNotes: notes } : a));
    } catch (err: any) {
      setMsg(prev => ({ ...prev, [apptId]: { text: err.response?.data?.error || 'Submission failed', type: 'error' } }));
    } finally { setSubmitting(null); }
  };

  const scheduled = appointments.filter(a => a.status === 'SCHEDULED');
  const past = appointments.filter(a => a.status !== 'SCHEDULED');

  if (loading) return <p style={{ color: 'var(--text-muted)', marginTop: 40 }}>Loading schedule...</p>;

  const AppointmentRow = ({ appt }: { appt: Appointment }) => {
    const open = expanded === appt.id;
    const date = new Date(appt.appointmentDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

    return (
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div
          style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '16px 20px', cursor: 'pointer' }}
          onClick={() => setExpanded(open ? null : appt.id)}
        >
          <div style={{ width: 38, height: 38, borderRadius: '50%', background: 'var(--blue-light)', color: 'var(--blue)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, flexShrink: 0 }}>
            {appt.patient.name[0]}
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>{appt.patient.name}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, color: 'var(--text-muted)', fontSize: '0.8rem' }}>
              <Calendar size={13} /> {date}
              <Clock size={13} style={{ marginLeft: 4 }} /> {appt.startTime}–{appt.endTime}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className={`badge ${STATUS_BADGE[appt.status] || 'badge-blue'}`}>
              {appt.status.charAt(0) + appt.status.slice(1).toLowerCase()}
            </span>
            {appt.urgencyLevel && (
              <span className={`badge ${URGENCY_BADGE[appt.urgencyLevel] || 'badge-blue'}`}>
                {appt.urgencyLevel}
              </span>
            )}
            {open ? <ChevronUp size={16} color="var(--text-muted)" /> : <ChevronDown size={16} color="var(--text-muted)" />}
          </div>
        </div>

        {open && (
          <div style={{ borderTop: '1px solid var(--border)', padding: '16px 20px', background: 'var(--bg)', display: 'flex', flexDirection: 'column', gap: 14 }}>

            {/* Patient symptoms */}
            <div>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 4 }}>Patient Symptoms</div>
              <p style={{ fontSize: '0.875rem' }}>{appt.symptoms}</p>
              {(appt.patientAge != null || appt.patientGender) && (
                <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: 4 }}>
                  {[appt.patientAge != null && `${appt.patientAge} yrs`, appt.patientGender].filter(Boolean).join(' · ')}
                </p>
              )}
              {(appt.allergies || appt.medicalHistory || appt.currentMedications) && (
                <div style={{ fontSize: '0.85rem', marginTop: 8 }}>
                  {appt.allergies && <div><strong>Allergies:</strong> {appt.allergies}</div>}
                  {appt.medicalHistory && <div><strong>Previous medical history:</strong> {appt.medicalHistory}</div>}
                  {appt.currentMedications && <div><strong>Current medications:</strong> {appt.currentMedications}</div>}
                </div>
              )}
            </div>

            {/* Emergency contact (private, audited) */}
            {appt.status !== 'CANCELLED' && (
              <div>
                {emergency[appt.id] && emergency[appt.id] !== 'error' ? (
                  <div className="alert alert-info" style={{ fontSize: '0.85rem' }}>
                    <div><strong>Patient:</strong> {(emergency[appt.id] as EmergencyContact).phone || 'no phone on file'} · {(emergency[appt.id] as EmergencyContact).email}</div>
                    <div>
                      <strong>Emergency contact:</strong>{' '}
                      {(emergency[appt.id] as EmergencyContact).emergencyContact
                        ? `${(emergency[appt.id] as EmergencyContact).emergencyContact!.name} · ${(emergency[appt.id] as EmergencyContact).emergencyContact!.phone}`
                        : 'none on file'}
                    </div>
                    <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem', marginTop: 2 }}>This access has been recorded.</div>
                  </div>
                ) : (
                  <>
                    <button className="btn btn-ghost btn-sm" onClick={() => revealEmergencyContact(appt.id)}>
                      Emergency contact details
                    </button>
                    {emergency[appt.id] === 'error' && (
                      <span style={{ color: 'var(--red, #b91c1c)', fontSize: '0.8rem', marginLeft: 8 }}>Could not load contact details.</span>
                    )}
                  </>
                )}
              </div>
            )}

            {/* AI pre-visit summary */}
            {appt.chiefComplaint && (
              <div style={{ background: 'var(--orange-light)', border: '1px solid #FED7AA', borderRadius: 8, padding: '12px 14px' }}>
                <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--orange)', marginBottom: 8 }}>AI Pre-Visit Summary</div>
                <div style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                  <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-sub)' }}>Chief Complaint:</span>
                  <span style={{ fontSize: '0.875rem' }}>{appt.chiefComplaint}</span>
                </div>
                {appt.suggestedQuestions && appt.suggestedQuestions.length > 0 && (
                  <>
                    <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-sub)', marginBottom: 4 }}>Suggested Questions:</div>
                    <ol style={{ paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 3 }}>
                      {appt.suggestedQuestions.map((q: string, i: number) => (
                        <li key={i} style={{ fontSize: '0.8rem', color: 'var(--text-sub)' }}>{q}</li>
                      ))}
                    </ol>
                  </>
                )}
              </div>
            )}

            {/* Post-visit notes form */}
            {appt.status === 'SCHEDULED' && (
              <div>
                <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 6 }}>Submit Post-Visit Notes</div>
                {msg[appt.id]?.text && (
                  <div className={`alert alert-${msg[appt.id].type}`} style={{ marginBottom: 10 }}>{msg[appt.id].text}</div>
                )}
                <textarea
                  className="form-control"
                  rows={4}
                  style={{ resize: 'none', marginBottom: 10 }}
                  placeholder="Enter clinical notes, diagnosis, and prescription..."
                  value={notesForm[appt.id] || ''}
                  onChange={e => setNotesForm(prev => ({ ...prev, [appt.id]: e.target.value }))}
                />
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => submitNotes(appt.id)}
                  disabled={submitting === appt.id || !notesForm[appt.id]?.trim()}
                >
                  {submitting === appt.id ? <span className="spinner" /> : <><Send size={13} /> Submit & Generate Summary</>}
                </button>
              </div>
            )}

            {appt.clinicalNotes && appt.status === 'COMPLETED' && (
              <div>
                <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 4 }}>Clinical Notes Submitted</div>
                <p style={{ fontSize: '0.875rem', color: 'var(--text-sub)' }}>{appt.clinicalNotes}</p>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="fade-in">
      <div style={{ marginBottom: 28 }}>
        <h1 className="page-title">My Schedule</h1>
        <p className="page-subtitle">View patient appointments and submit post-visit notes</p>
      </div>

      {/* Google Calendar sync */}
      {calendarNotice && <div className={`alert alert-${calendarNotice.type}`} style={{ marginBottom: 16 }}>{calendarNotice.text}</div>}
      {calendar && (
        <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 28 }}>
          <Calendar size={20} color="var(--blue)" />
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>Google Calendar</div>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
              {calendar.connected
                ? 'Connected. New appointments are added to your calendar automatically.'
                : 'Connect to have new appointments added to your calendar automatically.'}
            </div>
          </div>
          {calendar.connected ? (
            <button className="btn btn-ghost btn-sm" onClick={disconnectCalendar} disabled={calendarBusy}>Disconnect</button>
          ) : (
            <button className="btn btn-primary btn-sm" onClick={connectCalendar} disabled={calendarBusy || !calendar.hasProfile}
              title={calendar.hasProfile ? undefined : 'An admin must set up your doctor profile first'}>
              {calendarBusy ? <span className="spinner" /> : 'Connect'}
            </button>
          )}
        </div>
      )}

      {/* Upcoming */}
      <div className="section-head"><h2>Upcoming ({scheduled.length})</h2></div>
      {scheduled.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: '32px 24px', marginBottom: 28 }}>
          <p style={{ color: 'var(--text-muted)' }}>No upcoming appointments.</p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 32 }}>
          {scheduled.map(a => <AppointmentRow key={a.id} appt={a} />)}
        </div>
      )}

      {/* Past */}
      {past.length > 0 && (
        <>
          <div className="section-head"><h2>Past ({past.length})</h2></div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {past.map(a => <AppointmentRow key={a.id} appt={a} />)}
          </div>
        </>
      )}
    </div>
  );
};

export default DoctorDashboard;
