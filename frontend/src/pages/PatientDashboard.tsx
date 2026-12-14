import React, { useCallback, useEffect, useState } from 'react';
import api from '../api';
import { Info, Calendar as CalendarIcon, Clock } from 'lucide-react';

// Today's date as YYYY-MM-DD in the browser's local timezone (toISOString would give the UTC date).
const todayLocal = () => new Date().toLocaleDateString('en-CA');

// "14:30" -> "2:30 PM"
const formatTime = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
};

const EMPTY_FORM = {
  date: '', time: '', symptoms: '',
  patientName: '', patientAge: '', patientGender: '', patientPhone: '',
  allergies: '', currentMedications: '', emergencyContactName: '', emergencyContactPhone: ''
};

const PatientDashboard = () => {
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [booking, setBooking] = useState(false);
  const [msg, setMsg] = useState({ text: '', type: '' });
  const [slots, setSlots] = useState<string[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);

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
        allergies: form.allergies,
        currentMedications: form.currentMedications,
        emergencyContactName: form.emergencyContactName,
        emergencyContactPhone: form.emergencyContactPhone
      });
      
      const assignedDoctorName = res.data.appointment?.doctor?.name || 'an available specialist';
      const aiSpecialization = res.data.specialization || 'specialist';
      
      const emailNote = res.data.notifications?.patientEmailQueued === false
        ? ' We could not queue your confirmation email, so please note these details.'
        : ' A confirmation email is on its way.';
      setMsg({ text: `Success! Our AI analyzed your symptoms, categorized you under ${aiSpecialization}, and booked you with Dr. ${assignedDoctorName}.${emailNote}`, type: 'success' });
      setForm({ ...EMPTY_FORM });
      setSlots([]);
    } catch (err: any) {
      setMsg({ text: err.response?.data?.error || 'Booking failed. Please try again.', type: 'error' });
      loadSlots(form.date); // the slot may have just been taken; show what is free now
    } finally {
      setBooking(false);
    }
  };

  return (
    <div className="px-gutter-md md:px-margin-container max-w-[1140px] mx-auto w-full py-8 fade-in">
      <div style={{ marginBottom: 28 }}>
        <h1 className="page-title">Book an Appointment</h1>
        <p className="page-subtitle">Describe your symptoms, and our AI will automatically assign you the right specialist.</p>
      </div>

      <div className="card" style={{ maxWidth: '800px', margin: '0 auto', padding: '32px' }}>
        {msg.text && <div className={`alert alert-${msg.type}`}>{msg.text}</div>}

        <form onSubmit={handleBook}>
          {/* Basic Details */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 24 }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label>Full Legal Name</label>
              <input className="form-control" type="text" required
                value={form.patientName} onChange={e => setForm({ ...form, patientName: e.target.value })} />
            </div>
            <div className="form-group" style={{ margin: 0 }}>
              <label>Active Phone Number</label>
              <input className="form-control" type="tel" required
                pattern="[0-9]{10}" title="Phone number must be exactly 10 digits" maxLength={10}
                value={form.patientPhone} onChange={e => setForm({ ...form, patientPhone: e.target.value })} />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 24 }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label>Age</label>
              <input className="form-control" type="number" required min="0" max="150"
                value={form.patientAge} onChange={e => setForm({ ...form, patientAge: e.target.value })} />
            </div>
            <div className="form-group" style={{ margin: 0 }}>
              <label>Gender</label>
              <select className="form-control" required
                value={form.patientGender} onChange={e => setForm({ ...form, patientGender: e.target.value })}>
                <option value="">Select...</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
              </select>
            </div>
          </div>

          {/* Appointment Details */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 24 }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <CalendarIcon size={16} /> Date
              </label>
              <input className="form-control" type="date" required
                min={todayLocal()}
                value={form.date} onChange={e => setForm({ ...form, date: e.target.value, time: '' })} />
            </div>
            <div className="form-group" style={{ margin: 0 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Clock size={16} /> Time
              </label>
              <select className="form-control" required disabled={!form.date || slotsLoading || slots.length === 0}
                value={form.time} onChange={e => setForm({ ...form, time: e.target.value })}>
                <option value="">
                  {!form.date ? 'Pick a date first' : slotsLoading ? 'Checking availability...' : slots.length === 0 ? 'No doctors available' : 'Select a time'}
                </option>
                {/* Only times when at least one doctor is working, not on leave and free */}
                {slots.map(t => <option key={t} value={t}>{formatTime(t)}</option>)}
              </select>
              {form.date && !slotsLoading && slots.length === 0 && (
                <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: 6 }}>
                  No doctors are available on this date. Please choose another day.
                </p>
              )}
            </div>
          </div>

          <div className="form-group" style={{ marginBottom: 24 }}>
            <label>Describe your symptoms</label>
            <textarea className="form-control" required rows={5} style={{ resize: 'none' }}
              placeholder="E.g. I have had a persistent headache and slight fever for 3 days..."
              value={form.symptoms} onChange={e => setForm({ ...form, symptoms: e.target.value })} />
          </div>

          {/* Optional clinical context, shown to your treating doctor */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 24 }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label>Known allergies <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional)</span></label>
              <input className="form-control" type="text" maxLength={500}
                placeholder="E.g. Penicillin, peanuts"
                value={form.allergies} onChange={e => setForm({ ...form, allergies: e.target.value })} />
            </div>
            <div className="form-group" style={{ margin: 0 }}>
              <label>Current medications <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional)</span></label>
              <input className="form-control" type="text" maxLength={500}
                placeholder="E.g. Metformin 500mg"
                value={form.currentMedications} onChange={e => setForm({ ...form, currentMedications: e.target.value })} />
            </div>
          </div>

          {/* Optional emergency contact: kept private, only revealed to your doctor in an emergency (and logged) */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 8 }}>
            <div className="form-group" style={{ margin: 0 }}>
              <label>Emergency contact name <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional)</span></label>
              <input className="form-control" type="text" maxLength={100}
                required={form.emergencyContactPhone !== ''}
                value={form.emergencyContactName} onChange={e => setForm({ ...form, emergencyContactName: e.target.value })} />
            </div>
            <div className="form-group" style={{ margin: 0 }}>
              <label>Emergency contact phone <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional)</span></label>
              <input className="form-control" type="tel"
                pattern="[0-9]{10}" title="Phone number must be exactly 10 digits" maxLength={10}
                required={form.emergencyContactName !== ''}
                value={form.emergencyContactPhone} onChange={e => setForm({ ...form, emergencyContactPhone: e.target.value })} />
            </div>
          </div>
          <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: 24 }}>
            Your emergency contact is hidden from doctors by default. They can only open it in a real emergency, and every look-up is recorded.
          </p>

          <div className="alert alert-info" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 24 }}>
            <Info size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <span style={{ fontSize: '0.9rem' }}>
              <strong>How this works:</strong> Just describe your symptoms and pick a time. Our AI will deduce the correct medical specialization for you, and securely assign you to the first available doctor in that field!
            </span>
          </div>

          <button type="submit" className="btn btn-primary" style={{ width: '100%', justifyContent: 'center', padding: '14px', fontSize: '1.05rem' }} disabled={booking}>
            {booking ? <><span className="spinner" /> Analyzing symptoms & booking...</> : 'Book Appointment'}
          </button>
        </form>
      </div>
    </div>
  );
};

export default PatientDashboard;
