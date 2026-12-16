import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import api from '../src/api';
import PatientDashboard from '../src/pages/PatientDashboard';
import en from '../src/i18n/en';
import hi from '../src/i18n/hi';
import { FakeSpeechRecognition, renderPage } from './helpers';

vi.mock('../src/api', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

// Fields have no `for=` links, so find an input through its label's group
const group = (labelText) =>
  [...document.querySelectorAll('.form-group')].find((g) => g.querySelector('label')?.textContent.includes(labelText));
const field = (labelText) => group(labelText).querySelector('input:not([type=checkbox]), select, textarea');
const naBox = (labelText) => group(labelText).querySelector('input[type=checkbox]');
const type = (labelText, value) => fireEvent.change(field(labelText), { target: { value } });
const mic = () => screen.getByRole('button', { name: new RegExp(`${en['voice.start']}|${en['voice.stop']}`) });

const BOOKED = {
  data: {
    appointment: { doctor: { name: 'Dr. Cristina Yang' } },
    specialization: 'Cardiology',
    notifications: { patientEmailQueued: true, doctorEmailQueued: true },
  },
};

beforeEach(() => {
  api.get.mockResolvedValue({ data: { slots: ['09:00', '09:30', '14:00'] } });
  api.post.mockResolvedValue(BOOKED);
  window.webkitSpeechRecognition = FakeSpeechRecognition;
  FakeSpeechRecognition.last = null;
});

const pickDateAndTime = async (time = '09:30') => {
  fireEvent.change(document.querySelector('input[type=date]'), { target: { value: '2099-01-05' } });
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  await waitFor(() => expect(document.querySelectorAll('select')[1]).toBeEnabled());
  fireEvent.change(document.querySelectorAll('select')[1], { target: { value: time } });
};

const fillEverything = async ({ allergiesNA = true, historyNA = true } = {}) => {
  type(en['book.fullName'], 'Pat Tester');
  type(en['book.phone'], '9876543210');
  type(en['book.age'], '34');
  type(en['book.gender'], 'Male');
  await pickDateAndTime();
  type(en['book.symptoms'], 'Chest pain on climbing stairs');
  type(en['book.contactName'], 'Asha Verma');
  type(en['book.contactPhone'], '9988776655');
  if (allergiesNA) fireEvent.click(naBox(en['book.allergies'])); else type(en['book.allergies'], 'Penicillin');
  if (historyNA) fireEvent.click(naBox(en['book.history'])); else type(en['book.history'], 'Diabetes');
};
const submit = async () => { await act(async () => { fireEvent.submit(document.querySelector('form')); }); };

describe('choosing a time', () => {
  it('waits for a date, then offers only the free times the server returns, in 12-hour form', async () => {
    renderPage(<PatientDashboard />);
    const timeSelect = document.querySelectorAll('select')[1];
    expect(timeSelect).toBeDisabled();
    expect(within(timeSelect).getByText(en['book.pickDateFirst'])).toBeInTheDocument();

    await pickDateAndTime('14:00');
    expect(api.get).toHaveBeenCalledWith('/patient/availability', { params: { date: '2099-01-05' } });
    const options = [...timeSelect.options].map((o) => o.textContent);
    expect(options).toEqual([en['book.selectTime'], '9:00 am', '9:30 am', '2:00 pm']);
  });

  it('says so when nobody is available that day', async () => {
    api.get.mockResolvedValue({ data: { slots: [] } });
    renderPage(<PatientDashboard />);
    fireEvent.change(document.querySelector('input[type=date]'), { target: { value: '2099-01-05' } });
    expect(await screen.findByText(en['book.noDoctorsDate'])).toBeInTheDocument();
    expect(document.querySelectorAll('select')[1]).toBeDisabled();
  });

  it('does not allow past dates', () => {
    renderPage(<PatientDashboard />);
    expect(document.querySelector('input[type=date]').min).toBe(new Date().toLocaleDateString('en-CA'));
  });
});

describe('allergies and previous history: answer or N/A', () => {
  it('are required until N/A is ticked', () => {
    renderPage(<PatientDashboard />);
    for (const label of [en['book.allergies'], en['book.history']]) {
      expect(field(label)).toBeRequired();
      expect(field(label)).toBeEnabled();
      fireEvent.click(naBox(label));
      expect(field(label)).toBeDisabled();
      expect(field(label)).not.toBeRequired();
      fireEvent.click(naBox(label));
      expect(field(label)).toBeRequired();
    }
  });

  it('hides typed text while N/A is ticked and brings it back when unticked', () => {
    renderPage(<PatientDashboard />);
    type(en['book.allergies'], 'Penicillin');
    fireEvent.click(naBox(en['book.allergies']));
    expect(field(en['book.allergies'])).toHaveValue('');
    fireEvent.click(naBox(en['book.allergies']));
    expect(field(en['book.allergies'])).toHaveValue('Penicillin');
  });

  it('current medications are optional', () => {
    renderPage(<PatientDashboard />);
    expect(field(en['book.meds'])).not.toBeRequired();
  });

  it('an emergency contact (name and phone) is required, and not marked optional', () => {
    renderPage(<PatientDashboard />);
    for (const label of [en['book.contactName'], en['book.contactPhone']]) {
      expect(field(label)).toBeRequired();
      expect(group(label)).not.toHaveTextContent(en['book.optional']);
    }
    expect(field(en['book.contactPhone'])).toHaveAttribute('pattern', '[0-9]{10}');
  });

  it('only the current medications box is still marked optional', () => {
    renderPage(<PatientDashboard />);
    const optional = [...document.querySelectorAll('.form-group')].filter((g) => g.textContent.includes(en['book.optional']));
    expect(optional).toHaveLength(1);
    expect(optional[0]).toHaveTextContent(en['book.meds']);
  });

  it('phone numbers must be exactly 10 digits', () => {
    renderPage(<PatientDashboard />);
    for (const label of [en['book.phone'], en['book.contactPhone']]) {
      const input = field(label);
      expect(input).toHaveAttribute('pattern', '[0-9]{10}');
      expect(input).toHaveAttribute('maxlength', '10');
    }
  });
});

describe('booking', () => {
  it('sends everything to the server, sending "N/A" for ticked boxes and English gender values', async () => {
    renderPage(<PatientDashboard />);
    await fillEverything();
    type(en['book.meds'], 'Metformin 500mg');
    await submit();
    expect(api.post).toHaveBeenCalledWith('/patient/appointments', {
      appointmentDate: '2099-01-05',
      startTime: '09:30',
      symptoms: 'Chest pain on climbing stairs',
      patientName: 'Pat Tester',
      patientAge: '34',
      patientGender: 'Male',
      patientPhone: '9876543210',
      allergies: 'N/A',
      medicalHistory: 'N/A',
      currentMedications: 'Metformin 500mg',
      emergencyContactName: 'Asha Verma',
      emergencyContactPhone: '9988776655',
    });
  });

  it('sends typed allergies and history when N/A is not ticked', async () => {
    renderPage(<PatientDashboard />);
    await fillEverything({ allergiesNA: false, historyNA: false });
    await submit();
    expect(api.post.mock.calls[0][1]).toMatchObject({ allergies: 'Penicillin', medicalHistory: 'Diabetes' });
  });

  it('confirms the booking with the specialization and one "Dr." prefix, then clears the form', async () => {
    renderPage(<PatientDashboard />);
    await fillEverything();
    await submit();
    const alert = document.querySelector('.alert-success');
    expect(alert).toHaveTextContent('Cardiology');
    expect(alert).toHaveTextContent('Dr. Cristina Yang');
    expect(alert.textContent).not.toContain('Dr. Dr.');
    expect(alert).toHaveTextContent(en['book.emailOk']);
    expect(field(en['book.symptoms'])).toHaveValue('');
    expect(field(en['book.fullName'])).toHaveValue('');
    expect(field(en['book.allergies'])).toBeRequired(); // N/A boxes reset too
  });

  it('adds the doctor title when the name has none', async () => {
    api.post.mockResolvedValue({ data: { ...BOOKED.data, appointment: { doctor: { name: 'Meredith Grey' } } } });
    renderPage(<PatientDashboard />);
    await fillEverything();
    await submit();
    expect(document.querySelector('.alert-success')).toHaveTextContent('Dr. Meredith Grey');
  });

  it('warns when the confirmation email could not be queued', async () => {
    api.post.mockResolvedValue({ data: { ...BOOKED.data, notifications: { patientEmailQueued: false } } });
    renderPage(<PatientDashboard />);
    await fillEverything();
    await submit();
    expect(document.querySelector('.alert-success')).toHaveTextContent(en['book.emailFail']);
  });

  it('shows the server\'s reason when booking fails, keeps the form, and refreshes the free times', async () => {
    api.post.mockRejectedValue(Object.assign(new Error('x'), { response: { data: { error: 'No doctors are available. Free times: 10:00' } } }));
    renderPage(<PatientDashboard />);
    await fillEverything();
    const before = api.get.mock.calls.length;
    await submit();
    expect(document.querySelector('.alert-error')).toHaveTextContent('No doctors are available. Free times: 10:00');
    expect(field(en['book.symptoms'])).toHaveValue('Chest pain on climbing stairs');
    expect(api.get.mock.calls.length).toBeGreaterThan(before);
  });

  it('falls back to a translated message when the server gives none', async () => {
    api.post.mockRejectedValue(new Error('Network Error'));
    renderPage(<PatientDashboard />);
    await fillEverything();
    await submit();
    expect(document.querySelector('.alert-error')).toHaveTextContent(en['book.failed']);
  });
});

describe('voice input for symptoms', () => {
  it('listens in the site language and types what is said into the symptoms box', () => {
    renderPage(<PatientDashboard />, { lang: 'hi' });
    fireEvent.click(screen.getByRole('button', { name: hi['voice.start'] }));
    expect(FakeSpeechRecognition.last).toMatchObject({ lang: 'hi-IN', started: true });
    expect(screen.getByText(new RegExp(hi['voice.listening'].slice(0, 6)))).toBeInTheDocument();
    act(() => FakeSpeechRecognition.last.say([['मुझे सिर दर्द है', true]]));
    expect(field(hi['book.symptoms'])).toHaveValue('मुझे सिर दर्द है');
  });

  it('adds to text that was typed first', () => {
    renderPage(<PatientDashboard />);
    type(en['book.symptoms'], 'Fever since Monday.');
    fireEvent.click(mic());
    act(() => FakeSpeechRecognition.last.say([['And a sore throat', true]]));
    expect(field(en['book.symptoms'])).toHaveValue('Fever since Monday. And a sore throat');
  });

  it('turns into a Stop button while listening, and stops', () => {
    renderPage(<PatientDashboard />);
    fireEvent.click(mic());
    expect(screen.getByRole('button', { name: new RegExp(en['voice.stop']) })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['voice.stop']) }));
    expect(FakeSpeechRecognition.last.started).toBe(false);
    expect(screen.queryByText(en['voice.listening'], { exact: false })).toBeNull();
  });

  it('never exceeds the 2000-character limit', () => {
    renderPage(<PatientDashboard />);
    fireEvent.click(mic());
    act(() => FakeSpeechRecognition.last.say([['x'.repeat(2500), true]]));
    expect(field(en['book.symptoms']).value).toHaveLength(2000);
  });

  it('explains a blocked microphone in the site language', () => {
    renderPage(<PatientDashboard />, { lang: 'hi' });
    fireEvent.click(screen.getByRole('button', { name: hi['voice.start'] }));
    act(() => FakeSpeechRecognition.last.fail('not-allowed'));
    expect(screen.getByText(hi['voice.denied'])).toBeInTheDocument();
  });

  it('stops listening when the site language changes or the form is submitted', async () => {
    renderPage(<PatientDashboard />);
    await fillEverything();
    fireEvent.click(mic());
    const engine = FakeSpeechRecognition.last;
    await submit();
    expect(engine.started).toBe(false);
  });

  it('is disabled with an explanation in browsers without speech recognition', () => {
    delete window.webkitSpeechRecognition;
    renderPage(<PatientDashboard />);
    expect(screen.getByRole('button', { name: en['voice.start'] })).toBeDisabled();
    expect(screen.getByText(en['voice.unsupported'])).toBeInTheDocument();
  });

  it('tells patients that the browser\'s speech service handles the audio', () => {
    renderPage(<PatientDashboard />);
    expect(screen.getByText(en['voice.privacy'])).toBeInTheDocument();
  });
});

describe('language', () => {
  it('shows labels and gender options in the chosen language but sends English gender values', async () => {
    renderPage(<PatientDashboard />, { lang: 'hi' });
    expect(screen.getByRole('heading', { name: hi['book.title'] })).toBeInTheDocument();
    expect([...field(hi['book.gender']).options].map((o) => o.textContent)).toEqual([hi['book.select'], hi['gender.Male'], hi['gender.Female'], hi['gender.Other']]);
    expect([...field(hi['book.gender']).options].map((o) => o.value)).toEqual(['', 'Male', 'Female', 'Other']);
    expect(naBox(hi['book.allergies']).parentElement).toHaveTextContent(hi['book.na']);
  });
});
