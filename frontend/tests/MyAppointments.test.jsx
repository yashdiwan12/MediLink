import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import api from '../src/api';
import MyAppointments from '../src/pages/MyAppointments';
import en from '../src/i18n/en';
import hi from '../src/i18n/hi';
import { renderPage } from './helpers';

vi.mock('../src/api', () => ({ default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

const appt = (over = {}) => ({
  id: 'a1',
  appointmentDate: '2099-01-05T00:00:00.000Z',
  startTime: '10:00',
  endTime: '10:30',
  status: 'SCHEDULED',
  symptoms: 'Chest pain',
  urgencyLevel: 'Medium',
  chiefComplaint: 'Chest pain on exertion',
  suggestedQuestions: ['When did it start?'],
  patientSummary: null,
  medicationSchedule: null,
  doctor: { id: 'd1', name: 'Dr. Cristina Yang' },
  canModify: true,
  ...over,
});

const serve = (appointments, cutoff = 24) => {
  api.get.mockImplementation(async (url) => {
    if (url === '/patient/appointments') return { data: { appointments, changeCutoffHours: cutoff } };
    if (url === '/patient/availability') return { data: { slots: ['09:00', '11:30', '14:00'] } };
    throw new Error(`unexpected GET ${url}`);
  });
};
const show = async (appointments, opts) => {
  serve(appointments);
  const view = renderPage(<MyAppointments />, opts);
  await screen.findByText(opts?.lang === 'hi' ? hi['appts.title'] : en['appts.title']);
  return view;
};

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.spyOn(window, 'alert').mockImplementation(() => undefined);
});

describe('the list', () => {
  it('shows an empty state with a link to book', async () => {
    await show([]);
    expect(screen.getByText(en['appts.empty'], { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: en['appts.bookOne'] })).toHaveAttribute('href', '/patient/search');
  });

  it('shows doctor, date, times, status and urgency', async () => {
    await show([appt()]);
    expect(screen.getByText('Dr. Cristina Yang')).toBeInTheDocument();
    expect(screen.getByText(/5 Jan 2099/)).toBeInTheDocument();
    expect(screen.getByText(/10:00 am.*10:30 am/i)).toBeInTheDocument();
    expect(screen.getByText(en['status.SCHEDULED'])).toBeInTheDocument();
    expect(screen.getByText(en['urgency.Medium'])).toBeInTheDocument();
  });

  it('adds "Dr." to a doctor name only when it is missing', async () => {
    await show([appt({ doctor: { id: 'd', name: 'Meredith Grey' } })]);
    expect(screen.getByText('Dr. Meredith Grey')).toBeInTheDocument();
  });

  it('shows everything in the chosen language', async () => {
    await show([appt({ status: 'COMPLETED', urgencyLevel: 'High', canModify: false })], { lang: 'hi' });
    expect(screen.getByText(hi['status.COMPLETED'])).toBeInTheDocument();
    expect(screen.getByText(hi['urgency.High'])).toBeInTheDocument();
  });

  it('expands to show the AI notes, the post-visit summary and the medication schedule', async () => {
    await show([appt({
      status: 'COMPLETED', canModify: false,
      patientSummary: 'Rest and take your medicine.',
      medicationSchedule: [{ name: 'Aspirin', dosage: '75mg', frequency: 'daily' }],
    })]);
    expect(screen.queryByText('Rest and take your medicine.')).toBeNull();
    fireEvent.click(screen.getByText('Dr. Cristina Yang'));
    expect(screen.getByText(en['appts.chiefComplaint'])).toBeInTheDocument();
    expect(screen.getByText('Chest pain on exertion')).toBeInTheDocument();
    expect(screen.getByText('When did it start?')).toBeInTheDocument();
    expect(screen.getByText('Rest and take your medicine.')).toBeInTheDocument();
    expect(screen.getByText('Aspirin')).toBeInTheDocument();
  });
});

describe('who can change what', () => {
  it('offers Reschedule and Cancel while the appointment can still be changed', async () => {
    await show([appt({ canModify: true })]);
    expect(screen.getByRole('button', { name: new RegExp(en['appts.reschedule']) })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: new RegExp(en['appts.cancel']) })).toBeInTheDocument();
  });

  it('shows "Changes closed" (with the cut-off in a tooltip) once it is too late', async () => {
    await show([appt({ canModify: false })]);
    expect(screen.queryByRole('button', { name: new RegExp(en['appts.reschedule']) })).toBeNull();
    expect(screen.queryByRole('button', { name: new RegExp(en['appts.cancel']) })).toBeNull();
    expect(screen.getByText(en['appts.changesClosed'])).toHaveAttribute('title', en['appts.changesClosedTip'].replace('{hours}', '24'));
  });

  it('offers nothing for completed or cancelled appointments', async () => {
    await show([appt({ id: 'a', status: 'COMPLETED' }), appt({ id: 'b', status: 'CANCELLED' })]);
    expect(screen.queryByRole('button', { name: new RegExp(en['appts.reschedule']) })).toBeNull();
    expect(screen.queryByText(en['appts.changesClosed'])).toBeNull();
  });
});

describe('cancelling', () => {
  it('asks first, then cancels and marks the row cancelled', async () => {
    api.patch.mockResolvedValue({ data: {} });
    await show([appt()]);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['appts.cancel']) }));
    expect(window.confirm).toHaveBeenCalledWith(en['appts.confirmCancel']);
    await waitFor(() => expect(screen.getByText(en['status.CANCELLED'])).toBeInTheDocument());
    expect(api.patch).toHaveBeenCalledWith('/patient/appointments/a1/cancel');
    expect(screen.queryByRole('button', { name: new RegExp(en['appts.cancel']) })).toBeNull();
  });

  it('does nothing when the user says no', async () => {
    window.confirm.mockReturnValue(false);
    await show([appt()]);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['appts.cancel']) }));
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('shows the server\'s reason when cancelling is refused (e.g. inside 24 hours)', async () => {
    api.patch.mockRejectedValue(Object.assign(new Error('x'), { response: { data: { error: 'Appointments can only be changed up to 24 hours before they start.' } } }));
    await show([appt()]);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['appts.cancel']) }));
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith('Appointments can only be changed up to 24 hours before they start.'));
    expect(screen.getByText(en['status.SCHEDULED'])).toBeInTheDocument();
  });
});

describe('rescheduling', () => {
  const openPanel = async () => {
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['appts.reschedule']) }));
    return screen.findByText(en['appts.chooseNew']);
  };
  const panel = () => screen.getByText(en['appts.chooseNew']).parentElement;
  const chooseDate = async (value = '2099-02-02') => {
    fireEvent.change(panel().querySelector('input[type=date]'), { target: { value } });
    await waitFor(() => expect(panel().querySelector('select')).toBeEnabled());
  };

  it('opens a panel, loads free times for THIS appointment, and lists them', async () => {
    await show([appt()]);
    await openPanel();
    expect(panel().querySelector('select')).toBeDisabled(); // no date yet
    await chooseDate();
    expect(api.get).toHaveBeenCalledWith('/patient/availability', { params: { date: '2099-02-02', appointmentId: 'a1' } });
    expect([...panel().querySelector('select').options].map((o) => o.textContent)).toEqual([en['book.selectTime'], '9:00 am', '11:30 am', '2:00 pm']);
  });

  it('keeps the confirm button disabled until a time is chosen, then moves the appointment', async () => {
    api.patch.mockResolvedValue({ data: {} });
    await show([appt()]);
    await openPanel();
    await chooseDate();
    const confirm = screen.getByRole('button', { name: en['appts.confirmNew'] });
    expect(confirm).toBeDisabled();
    fireEvent.change(panel().querySelector('select'), { target: { value: '11:30' } });
    expect(confirm).toBeEnabled();

    serve([appt({ startTime: '11:30', endTime: '12:00' })]); // what the server will list afterwards
    await act(async () => { fireEvent.click(confirm); });
    expect(api.patch).toHaveBeenCalledWith('/patient/appointments/a1/reschedule', { appointmentDate: '2099-02-02', startTime: '11:30' });
    await waitFor(() => expect(screen.queryByText(en['appts.chooseNew'])).toBeNull()); // panel closes
    expect(await screen.findByText(/11:30 am.*12:00 pm/i)).toBeInTheDocument();       // list refreshed
  });

  it('shows the server\'s reason in the panel when the move is refused, and refreshes the free times', async () => {
    api.patch.mockRejectedValue(Object.assign(new Error('x'), { response: { data: { error: 'No doctors are available. Free Cardiology times that day: 10:30' } } }));
    await show([appt()]);
    await openPanel();
    await chooseDate();
    fireEvent.change(panel().querySelector('select'), { target: { value: '11:30' } });
    const before = api.get.mock.calls.length;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['appts.confirmNew'] })); });
    expect(panel().querySelector('.alert-error')).toHaveTextContent('Free Cardiology times that day: 10:30');
    expect(api.get.mock.calls.length).toBeGreaterThan(before);
  });

  it('can be closed, and the Reschedule button toggles it', async () => {
    await show([appt()]);
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: en['appts.close'] }));
    expect(screen.queryByText(en['appts.chooseNew'])).toBeNull();
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['appts.reschedule']) }));
    expect(screen.queryByText(en['appts.chooseNew'])).toBeNull();
  });

  it('only opens one panel at a time', async () => {
    await show([appt({ id: 'a1' }), appt({ id: 'a2', startTime: '12:00', endTime: '12:30' })]);
    const buttons = screen.getAllByRole('button', { name: new RegExp(en['appts.reschedule']) });
    fireEvent.click(buttons[0]);
    fireEvent.click(buttons[1]);
    expect(screen.getAllByText(en['appts.chooseNew'])).toHaveLength(1);
  });

  it('does not allow choosing a past date', async () => {
    await show([appt()]);
    await openPanel();
    expect(panel().querySelector('input[type=date]').min).toBe(new Date().toLocaleDateString('en-CA'));
  });
});
