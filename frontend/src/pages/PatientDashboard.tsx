import React, { useCallback, useEffect, useState } from 'react';
import api from '../api';
import { Info, Calendar as CalendarIcon, Clock, Mic, Square } from 'lucide-react';
import { useI18n } from '../i18n/LanguageContext';
import { useSpeechToText, type SpeechError } from '../hooks/useSpeechToText';

// Today's date as YYYY-MM-DD in the browser's local timezone (toISOString would give the UTC date).
const todayLocal = () => new Date().toLocaleDateString('en-CA');

const MAX_SYMPTOMS = 2000;

const EMPTY_FORM = {
  date: '', time: '', symptoms: '',
  patientName: '', patientAge: '', patientGender: '', patientPhone: '',
  allergies: '', allergiesNA: false, medicalHistory: '', medicalHistoryNA: false,
  currentMedications: '', emergencyContactName: '', emergencyContactPhone: ''
};

const VOICE_ERROR_KEY: Record<SpeechError, 'voice.denied' | 'voice.noSpeech' | 'voice.network' | 'voice.language' | 'voice.error'> = {
  denied: 'voice.denied',
  'no-speech': 'voice.noSpeech',
  network: 'voice.network',
  language: 'voice.language',
  other: 'voice.error',
};

const mutedLabel: React.CSSProperties = { color: 'var(--text-muted)', fontWeight: 400 };

// A text field that must be answered: either describe it, or tick N/A (not applicable).
const NoteField = ({ label, placeholder, value, na, naLabel, onValue, onNa }: {
  label: string; placeholder: string; value: string; na: boolean; naLabel: string;
  onValue: (v: string) => void; onNa: (v: boolean) => void;
}) => (
  <div className="form-group" style={{ margin: 0 }}>
    <label>{label}</label>
    <input className="form-control" type="text" maxLength={500}
      placeholder={placeholder} disabled={na} required={!na}
      value={na ? '' : value} onChange={e => onValue(e.target.value)} />
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, fontWeight: 400, fontSize: '0.85rem', cursor: 'pointer' }}>
      <input type="checkbox" checked={na} onChange={e => onNa(e.target.checked)} />
      {naLabel}
    </label>
  </div>
);

const PatientDashboard = () => {
  const { t, formatTime, doctorName, speechLang } = useI18n();
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [booking, setBooking] = useState(false);
  const [msg, setMsg] = useState({ text: '', type: '' });
  const [slots, setSlots] = useState<string[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);

  const voice = useSpeechToText(speechLang, (text) =>
    setForm(f => ({ ...f, symptoms: text.slice(0, MAX_SYMPTOMS) }))
  );
  const stopVoice = voice.stop;
  // The microphone follows the site language: stop if it changes mid-sentence.
  useEffect(() => { stopVoice(); }, [speechLang, stopVoice]);

  const loadSlots = useCallback(async (date: string) => {
    if (!date) { setSlots([]); return; }
    setSlotsLoading(true);
    try {
      const res = await api.get('/patient/availability', { params: { date } });
      setSlots(res.data.slots);
    } catch {
      setSlots([]);
    } finally {
      setSlotsLoading(false);
    }
  }, []);

  useEffect(() => { loadSlots(form.date); }, [form.date, loadSlots]);

  const handleBook = async (e: React.FormEvent) => {
    e.preventDefault();
    stopVoice();

    setBooking(true);
    setMsg({ text: '', type: '' });

    try {
      // The server derives the end time from the assigned doctor's slot duration.
      const res = await api.post('/patient/appointments', {
        appointmentDate: form.date,
        startTime: form.time,
        symptoms: form.symptoms,
        patientName: form.patientName,
        patientAge: form.patientAge,
        patientGender: form.patientGender,
        patientPhone: form.patientPhone,
        allergies: form.allergiesNA ? 'N/A' : form.allergies,
        medicalHistory: form.medicalHistoryNA ? 'N/A' : form.medicalHistory,
        currentMedications: form.currentMedications,
        emergencyContactName: form.emergencyContactName,
        emergencyContactPhone: form.emergencyContactPhone
      });

      const assignedDoctorName = res.data.appointment?.doctor?.name;
      const emailNote = res.data.notifications?.patientEmailQueued === false ? t('book.emailFail') : t('book.emailOk');
      setMsg({
        text: `${t('book.success', {
          specialization: res.data.specialization || '',
          doctor: assignedDoctorName ? doctorName(assignedDoctorName) : '',
        })} ${emailNote}`,
        type: 'success',
      });
      setForm({ ...EMPTY_FORM });
      setSlots([]);
    } catch (err: any) {
      setMsg({ text: err.response?.data?.error || t('book.failed'), type: 'error' });
      loadSlots(form.date); // the slot may have just been taken; show what is free now
    } finally {
      setBooking(false);
    }
  };

  return (
    <div className="px-gutter-md md:px-margin-container max-w-[1140px] mx-auto w-full py-8 fade-in">
      <div style={{ marginBottom: 28 }}>
        <h1 className="page-title">{t('book.title')}</h1>
        <p className="page-subtitle">{t('book.subtitle')}</p>
      </div>

      <div className="card" style={{ maxWidth: '800px', margin: '0 auto', padding: '32px' }}>
        {msg.text && <div className={`alert alert-${msg.type}`}>{msg.text}</div>}

        <form onSubmit={handleBook}>
          {/* Basic Details */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 24 }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label>{t('book.fullName')}</label>
              <input className="form-control" type="text" required
                value={form.patientName} onChange={e => setForm({ ...form, patientName: e.target.value })} />
            </div>
            <div className="form-group" style={{ margin: 0 }}>
              <label>{t('book.phone')}</label>
              <input className="form-control" type="tel" required
                pattern="[0-9]{10}" title={t('book.phoneHint')} maxLength={10}
                value={form.patientPhone} onChange={e => setForm({ ...form, patientPhone: e.target.value })} />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 24 }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label>{t('book.age')}</label>
              <input className="form-control" type="number" required min="0" max="150"
                value={form.patientAge} onChange={e => setForm({ ...form, patientAge: e.target.value })} />
            </div>
            <div className="form-group" style={{ margin: 0 }}>
              <label>{t('book.gender')}</label>
              <select className="form-control" required
                value={form.patientGender} onChange={e => setForm({ ...form, patientGender: e.target.value })}>
                <option value="">{t('book.select')}</option>
                {(['Male', 'Female', 'Other'] as const).map(g => (
                  <option key={g} value={g}>{t(`gender.${g}`)}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Appointment Details */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 24 }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <CalendarIcon size={16} /> {t('book.date')}
              </label>
              <input className="form-control" type="date" required
                min={todayLocal()}
                value={form.date} onChange={e => setForm({ ...form, date: e.target.value, time: '' })} />
            </div>
            <div className="form-group" style={{ margin: 0 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Clock size={16} /> {t('book.time')}
              </label>
              <select className="form-control" required disabled={!form.date || slotsLoading || slots.length === 0}
                value={form.time} onChange={e => setForm({ ...form, time: e.target.value })}>
                <option value="">
                  {!form.date ? t('book.pickDateFirst') : slotsLoading ? t('book.checking') : slots.length === 0 ? t('book.noDoctors') : t('book.selectTime')}
                </option>
                {/* Only times when at least one doctor is working, not on leave and free */}
                {slots.map(s => <option key={s} value={s}>{formatTime(s)}</option>)}
              </select>
              {form.date && !slotsLoading && slots.length === 0 && (
                <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: 6 }}>
                  {t('book.noDoctorsDate')}
                </p>
              )}
            </div>
          </div>

          {/* Symptoms, typed or spoken */}
          <div className="form-group" style={{ marginBottom: 24 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 6 }}>
              <label style={{ margin: 0 }}>{t('book.symptoms')}</label>
              <button type="button"
                className={`btn btn-sm ${voice.listening ? 'btn-danger-ghost' : 'btn-ghost'}`}
                disabled={!voice.supported}
                title={voice.supported ? undefined : t('voice.unsupported')}
                aria-pressed={voice.listening}
                onClick={() => (voice.listening ? voice.stop() : voice.start(form.symptoms))}>
                {voice.listening ? <><Square size={13} /> {t('voice.stop')}</> : <><Mic size={14} /> {t('voice.start')}</>}
              </button>
            </div>
            <textarea className="form-control" required rows={5} maxLength={MAX_SYMPTOMS} style={{ resize: 'none' }}
              lang={speechLang}
              placeholder={t('book.symptomsPlaceholder')}
              value={form.symptoms} onChange={e => setForm({ ...form, symptoms: e.target.value })} />
            {voice.listening && (
              <p style={{ fontSize: '0.8rem', color: 'var(--red, #b91c1c)', marginTop: 6 }}>● {t('voice.listening')}</p>
            )}
            {voice.error && !voice.listening && (
              <p style={{ fontSize: '0.8rem', color: 'var(--red, #b91c1c)', marginTop: 6 }}>{t(VOICE_ERROR_KEY[voice.error])}</p>
            )}
            {!voice.supported && (
              <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: 6 }}>{t('voice.unsupported')}</p>
            )}
            {voice.supported && (
              <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 6 }}>{t('voice.privacy')}</p>
            )}
          </div>

          {/* Clinical context, shown to your treating doctor: allergies and history need an answer or N/A */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 24 }}>
            <NoteField label={t('book.allergies')} placeholder={t('book.allergiesPlaceholder')} naLabel={t('book.na')}
              value={form.allergies} na={form.allergiesNA}
              onValue={v => setForm({ ...form, allergies: v })} onNa={v => setForm({ ...form, allergiesNA: v })} />
            <NoteField label={t('book.history')} placeholder={t('book.historyPlaceholder')} naLabel={t('book.na')}
              value={form.medicalHistory} na={form.medicalHistoryNA}
              onValue={v => setForm({ ...form, medicalHistory: v })} onNa={v => setForm({ ...form, medicalHistoryNA: v })} />
          </div>

          <div className="form-group" style={{ marginBottom: 24 }}>
            <label>{t('book.meds')} <span style={mutedLabel}>{t('book.optional')}</span></label>
            <input className="form-control" type="text" maxLength={500}
              placeholder={t('book.medsPlaceholder')}
              value={form.currentMedications} onChange={e => setForm({ ...form, currentMedications: e.target.value })} />
          </div>

          {/* Optional emergency contact: kept private, only revealed to your doctor in an emergency (and logged) */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 8 }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label>{t('book.contactName')} <span style={mutedLabel}>{t('book.optional')}</span></label>
              <input className="form-control" type="text" maxLength={100}
                required={form.emergencyContactPhone !== ''}
                value={form.emergencyContactName} onChange={e => setForm({ ...form, emergencyContactName: e.target.value })} />
            </div>
            <div className="form-group" style={{ margin: 0 }}>
              <label>{t('book.contactPhone')} <span style={mutedLabel}>{t('book.optional')}</span></label>
              <input className="form-control" type="tel"
                pattern="[0-9]{10}" title={t('book.phoneHint')} maxLength={10}
                required={form.emergencyContactName !== ''}
                value={form.emergencyContactPhone} onChange={e => setForm({ ...form, emergencyContactPhone: e.target.value })} />
            </div>
          </div>
          <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: 24 }}>
            {t('book.contactNote')}
          </p>

          <div className="alert alert-info" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 24 }}>
            <Info size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <span style={{ fontSize: '0.9rem' }}>
              <strong>{t('book.howTitle')}</strong> {t('book.howText')}
            </span>
          </div>

          <button type="submit" className="btn btn-primary" style={{ width: '100%', justifyContent: 'center', padding: '14px', fontSize: '1.05rem' }} disabled={booking}>
            {booking ? <><span className="spinner" /> {t('book.submitting')}</> : t('book.submit')}
          </button>
        </form>
      </div>
    </div>
  );
};

export default PatientDashboard;
