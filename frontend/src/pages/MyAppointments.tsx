import React, { useEffect, useState } from 'react';
import api from '../api';
import { Calendar, CalendarClock, Clock, X, ChevronDown, ChevronUp } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useI18n } from '../i18n/LanguageContext';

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
  patientSummary: string | null;
  medicationSchedule: any[] | null;
  doctor: { id: string; name: string };
  canModify: boolean;
}

const todayLocal = () => new Date().toLocaleDateString('en-CA');


const STATUS_BADGE: Record<string, string> = {
  SCHEDULED: 'badge-blue',
  COMPLETED: 'badge-green',
  CANCELLED: 'badge-red',
};

const URGENCY_BADGE: Record<string, string> = {
  High: 'badge-red', Medium: 'badge-orange', Low: 'badge-green',
};

const MyAppointments = () => {
  const { t, formatTime, formatDate, doctorName } = useI18n();
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [cutoffHours, setCutoffHours] = useState(24);

  // Reschedule panel state (one appointment at a time)
  const [reschedId, setReschedId] = useState<string | null>(null);
  const [reschedDate, setReschedDate] = useState('');
  const [reschedTime, setReschedTime] = useState('');
  const [reschedSlots, setReschedSlots] = useState<string[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [reschedBusy, setReschedBusy] = useState(false);
  const [reschedMsg, setReschedMsg] = useState('');

  const fetchAppointments = async () => {
    try {
      const res = await api.get('/patient/appointments');
      setAppointments(res.data.appointments);
      if (typeof res.data.changeCutoffHours === 'number') setCutoffHours(res.data.changeCutoffHours);
    } catch { } finally { setLoading(false); }
  };

  const openReschedule = (id: string) => {
    setReschedId(id); setReschedDate(''); setReschedTime(''); setReschedSlots([]); setReschedMsg('');
  };

  // Free times for this appointment's specialization on a date (does not touch the panel's message)
  const loadReschedSlots = async (id: string, date: string) => {
    if (!date) { setReschedSlots([]); return; }
    setSlotsLoading(true);
    try {
      const res = await api.get('/patient/availability', { params: { date, appointmentId: id } });
      setReschedSlots(res.data.slots);
    } catch {
      setReschedSlots([]);
    } finally { setSlotsLoading(false); }
  };

  const pickRescheduleDate = (id: string, date: string) => {
    setReschedDate(date); setReschedTime(''); setReschedMsg('');
    return loadReschedSlots(id, date);
  };

  const submitReschedule = async (id: string) => {
    setReschedBusy(true); setReschedMsg('');
    try {
      await api.patch(`/patient/appointments/${id}/reschedule`, { appointmentDate: reschedDate, startTime: reschedTime });
      setReschedId(null);
      await fetchAppointments();
    } catch (err: any) {
      setReschedMsg(err.response?.data?.error || t('appts.rescheduleFailed'));
      // The slot may have just been taken: refresh what is free, but keep the reason on screen
      setReschedTime('');
      loadReschedSlots(id, reschedDate);
    } finally { setReschedBusy(false); }
  };

  useEffect(() => { fetchAppointments(); }, []);

  const cancel = async (id: string) => {
    if (!confirm(t('appts.confirmCancel'))) return;
    setCancelling(id);
    try {
      await api.patch(`/patient/appointments/${id}/cancel`);
      setAppointments(prev => prev.map(a => a.id === id ? { ...a, status: 'CANCELLED' } : a));
    } catch (err: any) {
      alert(err.response?.data?.error || t('appts.cancelFailed'));
    } finally { setCancelling(null); }
  };

  if (loading) return <p style={{ color: 'var(--text-muted)', marginTop: 40 }}>{t('appts.loading')}</p>;

  return (
    <div className="px-gutter-md md:px-margin-container max-w-[1140px] mx-auto w-full py-8 fade-in">
      <div style={{ marginBottom: 28 }}>
        <h1 className="page-title">{t('appts.title')}</h1>
        <p className="page-subtitle">{t('appts.subtitle')}</p>
      </div>

      {appointments.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: '48px 24px' }}>
          <Calendar size={32} color="var(--text-muted)" style={{ margin: '0 auto 12px' }} />
          <p>{t('appts.empty')} <Link to="/patient/search" style={{ color: 'var(--orange)', fontWeight: 600 }}>{t('appts.bookOne')}</Link></p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {appointments.map(appt => {
            const open = expanded === appt.id;
            const date = formatDate(appt.appointmentDate);
            return (
              <div key={appt.id} className="card" style={{ padding: 0, overflow: 'hidden' }}>
                {/* Row header */}
                <div
                  style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '16px 20px', cursor: 'pointer' }}
                  onClick={() => setExpanded(open ? null : appt.id)}
                >
                  <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>{doctorName(appt.doctor.name)}</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                        <Calendar size={13} /> {date}
                        <Clock size={13} style={{ marginLeft: 4 }} /> {formatTime(appt.startTime)} – {formatTime(appt.endTime)}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span className={`badge ${STATUS_BADGE[appt.status] || 'badge-blue'}`}>
                      {t(`status.${appt.status}`)}
                    </span>
                    {appt.urgencyLevel && (
                      <span className={`badge ${URGENCY_BADGE[appt.urgencyLevel] || 'badge-blue'}`}>
                        {URGENCY_BADGE[appt.urgencyLevel] ? t(`urgency.${appt.urgencyLevel}` as 'urgency.High') : appt.urgencyLevel}
                      </span>
                    )}
                    {appt.status === 'SCHEDULED' && appt.canModify && (
                      <>
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={e => { e.stopPropagation(); if (reschedId === appt.id) setReschedId(null); else openReschedule(appt.id); }}
                        >
                          <CalendarClock size={13} /> {t('appts.reschedule')}
                        </button>
                        <button
                          className="btn btn-danger-ghost btn-sm"
                          disabled={cancelling === appt.id}
                          onClick={e => { e.stopPropagation(); cancel(appt.id); }}
                        >
                          {cancelling === appt.id ? <span className="spinner" style={{ borderTopColor: 'var(--danger)' }} /> : <><X size={13} /> {t('appts.cancel')}</>}
                        </button>
                      </>
                    )}
                    {appt.status === 'SCHEDULED' && !appt.canModify && (
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }} title={t('appts.changesClosedTip', { hours: cutoffHours })}>
                        {t('appts.changesClosed')}
                      </span>
                    )}
                    {open ? <ChevronUp size={16} color="var(--text-muted)" /> : <ChevronDown size={16} color="var(--text-muted)" />}
                  </div>
                </div>

                {/* Reschedule panel */}
                {reschedId === appt.id && (
                  <div style={{ borderTop: '1px solid var(--border)', padding: '16px 20px', background: 'var(--bg)' }}>
                    <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 8 }}>
                      {t('appts.chooseNew')}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 12 }}>
                      <input className="form-control" type="date" min={todayLocal()}
                        value={reschedDate} onChange={e => pickRescheduleDate(appt.id, e.target.value)} />
                      <select className="form-control" disabled={!reschedDate || slotsLoading || reschedSlots.length === 0}
                        value={reschedTime} onChange={e => setReschedTime(e.target.value)}>
                        <option value="">
                          {!reschedDate ? t('book.pickDateFirst') : slotsLoading ? t('book.checking') : reschedSlots.length === 0 ? t('book.noDoctors') : t('book.selectTime')}
                        </option>
                        {reschedSlots.map(slot => <option key={slot} value={slot}>{formatTime(slot)}</option>)}
                      </select>
                    </div>
                    {reschedMsg && <div className="alert alert-error" style={{ marginBottom: 12 }}>{reschedMsg}</div>}
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="btn btn-primary btn-sm" disabled={!reschedTime || reschedBusy} onClick={() => submitReschedule(appt.id)}>
                        {reschedBusy ? <span className="spinner" /> : t('appts.confirmNew')}
                      </button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setReschedId(null)}>{t('appts.close')}</button>
                    </div>
                  </div>
                )}

                {/* Expanded detail */}
                {open && (
                  <div style={{ borderTop: '1px solid var(--border)', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 14, background: 'var(--bg)' }}>
                    <div>
                      <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 4 }}>{t('appts.symptoms')}</div>
                      <p style={{ fontSize: '0.875rem', color: 'var(--text)' }}>{appt.symptoms}</p>
                    </div>

                    {appt.chiefComplaint && (
                      <div>
                        <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 4 }}>{t('appts.chiefComplaint')}</div>
                        <p style={{ fontSize: '0.875rem' }}>{appt.chiefComplaint}</p>
                      </div>
                    )}

                    {appt.suggestedQuestions && appt.suggestedQuestions.length > 0 && (
                      <div>
                        <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 6 }}>{t('appts.questions')}</div>
                        <ol style={{ paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {appt.suggestedQuestions.map((q: string, i: number) => (
                            <li key={i} style={{ fontSize: '0.875rem', color: 'var(--text-sub)' }}>{q}</li>
                          ))}
                        </ol>
                      </div>
                    )}

                    {appt.patientSummary && (
                      <div style={{ background: 'var(--blue-light)', border: '1px solid #BFDBFE', borderRadius: 8, padding: '12px 14px' }}>
                        <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--blue)', marginBottom: 6 }}>{t('appts.summary')}</div>
                        <p style={{ fontSize: '0.875rem', color: 'var(--text)', lineHeight: 1.7 }}>{appt.patientSummary}</p>
                      </div>
                    )}

                    {appt.medicationSchedule && appt.medicationSchedule.length > 0 && (
                      <div>
                        <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 6 }}>{t('appts.medSchedule')}</div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {appt.medicationSchedule.map((med: any, i: number) => (
                            <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: '0.875rem' }}>
                              <span style={{ fontWeight: 600 }}>{med.name || med.medication}</span>
                              <span style={{ color: 'var(--text-muted)' }}>{med.dosage} — {med.frequency}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default MyAppointments;
