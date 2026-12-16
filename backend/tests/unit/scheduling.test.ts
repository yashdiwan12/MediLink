import { describe, expect, it } from 'vitest';
import {
  checkCanChange,
  clinicNow,
  formatWorkingDays,
  freeStartTimes,
  getRangesForDate,
  minutesToTime,
  minutesUntil,
  overlaps,
  parseDateOnly,
  slotFitsWorkingHours,
  timeToMinutes,
  unionSorted,
  validateWorkingHours,
} from '../../src/services/scheduling';

const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const MONDAY = day('2030-01-07'); // a Monday
const SATURDAY = day('2030-01-12');

describe('time helpers', () => {
  it('parses valid HH:MM and rejects everything else', () => {
    expect(timeToMinutes('00:00')).toBe(0);
    expect(timeToMinutes('09:30')).toBe(570);
    expect(timeToMinutes('23:59')).toBe(1439);
    for (const bad of ['24:00', '9:30', '09:60', '0930', '', 'ab:cd', null, undefined, 930]) {
      expect(timeToMinutes(bad)).toBeNull();
    }
  });

  it('formats minutes as zero-padded HH:MM', () => {
    expect(minutesToTime(0)).toBe('00:00');
    expect(minutesToTime(570)).toBe('09:30');
    expect(minutesToTime(1439)).toBe('23:59');
  });

  it('parses only real calendar dates', () => {
    expect(parseDateOnly('2030-01-07')?.toISOString()).toBe('2030-01-07T00:00:00.000Z');
    for (const bad of ['2030-02-31', '2030-13-01', '30-01-07', '2030-1-7', '', 'nope', null, 20300107]) {
      expect(parseDateOnly(bad)).toBeNull();
    }
    expect(parseDateOnly('2028-02-29')).not.toBeNull(); // leap day
    expect(parseDateOnly('2029-02-29')).toBeNull();
  });

  it('reports the clinic date and minutes in the requested timezone', () => {
    const now = clinicNow('Asia/Kolkata');
    expect(now.dateStr).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(now.minutes).toBeGreaterThanOrEqual(0);
    expect(now.minutes).toBeLessThan(1440);
  });
});

describe('overlaps (half-open intervals)', () => {
  it('detects overlap, containment and identical intervals', () => {
    expect(overlaps(600, 630, 615, 645)).toBe(true);
    expect(overlaps(600, 660, 615, 630)).toBe(true);
    expect(overlaps(600, 630, 600, 630)).toBe(true);
  });
  it('treats back-to-back slots as NOT overlapping', () => {
    expect(overlaps(600, 630, 630, 660)).toBe(false);
    expect(overlaps(630, 660, 600, 630)).toBe(false);
  });
  it('handles disjoint intervals', () => {
    expect(overlaps(600, 630, 700, 730)).toBe(false);
  });
});

describe('working hours', () => {
  const hours = { monday: ['09:00-12:00', '14:00-17:00'], tuesday: '10:00-16:00' };

  it('reads arrays and plain strings per weekday, and returns nothing for other days', () => {
    expect(getRangesForDate(hours, MONDAY)).toEqual([{ start: 540, end: 720 }, { start: 840, end: 1020 }]);
    expect(getRangesForDate(hours, day('2030-01-08'))).toEqual([{ start: 600, end: 960 }]);
    expect(getRangesForDate(hours, SATURDAY)).toEqual([]);
    expect(getRangesForDate(null, MONDAY)).toEqual([]);
    expect(getRangesForDate('9-5', MONDAY)).toEqual([]);
  });

  it('ignores malformed ranges instead of crashing', () => {
    expect(getRangesForDate({ monday: ['bad', '17:00-09:00', '09:00-10:00'] }, MONDAY)).toEqual([{ start: 540, end: 600 }]);
  });

  it('requires the whole slot to fit inside one range', () => {
    const ranges = getRangesForDate(hours, MONDAY);
    expect(slotFitsWorkingHours(ranges, 540, 570)).toBe(true);   // 09:00-09:30
    expect(slotFitsWorkingHours(ranges, 690, 720)).toBe(true);   // ends exactly at 12:00
    expect(slotFitsWorkingHours(ranges, 705, 735)).toBe(false);  // runs past 12:00 into the break
    expect(slotFitsWorkingHours(ranges, 720, 750)).toBe(false);  // entirely in the break
    expect(slotFitsWorkingHours(ranges, 1005, 1035)).toBe(false); // runs past 17:00
  });

  it('validates the admin-supplied structure', () => {
    expect(validateWorkingHours({ monday: ['09:00-17:00'], friday: '10:00-12:00' })).toBeNull();
    expect(validateWorkingHours(null)).toMatch(/object/);
    expect(validateWorkingHours([])).toMatch(/object/);
    expect(validateWorkingHours({ funday: ['09:00-17:00'] })).toMatch(/Unknown weekday/);
    expect(validateWorkingHours({ monday: ['17:00-09:00'] })).toMatch(/Invalid time range/);
    expect(validateWorkingHours({ monday: ['9-5'] })).toMatch(/Invalid time range/);
  });

  it('summarises hours for error messages', () => {
    expect(formatWorkingDays({ monday: ['09:00-12:00', '14:00-17:00'] })).toBe('mon 09:00-12:00, 14:00-17:00');
    expect(formatWorkingDays({})).toBe('no working hours set');
    expect(formatWorkingDays(null)).toBe('no working hours set');
  });
});

describe('freeStartTimes', () => {
  const doctor = { userId: 'd1', slotDuration: 30, workingHours: { monday: ['09:00-11:00', '14:00-15:00'] } };

  it('lists every slot inside working hours and skips the break', () => {
    expect(freeStartTimes(doctor, MONDAY, []).map(minutesToTime)).toEqual(['09:00', '09:30', '10:00', '10:30', '14:00', '14:30']);
  });

  it('removes slots that overlap an existing appointment of THAT doctor only', () => {
    const busy = [
      { doctorId: 'd1', startTime: '09:30', endTime: '10:00' },
      { doctorId: 'someone-else', startTime: '09:00', endTime: '09:30' },
    ];
    expect(freeStartTimes(doctor, MONDAY, busy).map(minutesToTime)).toEqual(['09:00', '10:00', '10:30', '14:00', '14:30']);
  });

  it('blocks every slot that a longer appointment overlaps', () => {
    const busy = [{ doctorId: 'd1', startTime: '09:15', endTime: '10:15' }];
    expect(freeStartTimes(doctor, MONDAY, busy).map(minutesToTime)).toEqual(['10:30', '14:00', '14:30']);
  });

  it('only offers times after a cut-off (for "today")', () => {
    expect(freeStartTimes(doctor, MONDAY, [], 10 * 60).map(minutesToTime)).toEqual(['10:30', '14:00', '14:30']);
  });

  it('offers nothing on days off or for an invalid slot length', () => {
    expect(freeStartTimes(doctor, SATURDAY, [])).toEqual([]);
    expect(freeStartTimes({ ...doctor, slotDuration: 0 }, MONDAY, [])).toEqual([]);
  });

  it('merges several doctors into one sorted, de-duplicated list', () => {
    expect(unionSorted([[600, 540], [540, 630], []])).toEqual([540, 600, 630]);
  });
});

describe('reschedule / cancel window', () => {
  const now = { dateStr: '2030-01-10', minutes: 12 * 60 }; // 12:00 on 10 Jan
  const appt = (date: string, startTime: string, urgencyLevel: string | null = 'Low', status = 'SCHEDULED') => ({
    status, appointmentDate: day(date), startTime, urgencyLevel,
  });

  it('counts minutes until the start, across midnight', () => {
    expect(minutesUntil(day('2030-01-10'), 13 * 60, now)).toBe(60);
    expect(minutesUntil(day('2030-01-11'), 9 * 60, now)).toBe(21 * 60);
    expect(minutesUntil(day('2030-01-10'), 11 * 60, now)).toBe(-60);
  });

  it('allows a normal appointment exactly 24h before, but not a minute later', () => {
    expect(checkCanChange(appt('2030-01-11', '12:00'), now, 24)).toEqual({ ok: true });
    const late = checkCanChange(appt('2030-01-11', '11:59'), now, 24);
    expect(late).toMatchObject({ ok: false, status: 403 });
    expect((late as { message: string }).message).toContain('24 hours');
  });

  it('uses the configured cut-off (e.g. 2 hours)', () => {
    expect(checkCanChange(appt('2030-01-10', '15:00'), now, 2).ok).toBe(true);
    expect(checkCanChange(appt('2030-01-10', '13:00'), now, 2).ok).toBe(false);
  });

  it('exempts High urgency (emergency) appointments, in any letter case', () => {
    expect(checkCanChange(appt('2030-01-10', '13:00', 'High'), now, 24).ok).toBe(true);
    expect(checkCanChange(appt('2030-01-10', '13:00', 'high'), now, 24).ok).toBe(true);
    expect(checkCanChange(appt('2030-01-10', '13:00', 'Medium'), now, 24).ok).toBe(false);
    expect(checkCanChange(appt('2030-01-10', '13:00', null), now, 24).ok).toBe(false);
  });

  it('never allows changing an appointment that has started, even an emergency', () => {
    expect(checkCanChange(appt('2030-01-10', '11:00', 'High'), now, 24)).toMatchObject({ ok: false, status: 400 });
    expect(checkCanChange(appt('2030-01-10', '12:00', 'High'), now, 24).ok).toBe(false); // starts right now
  });

  it('only scheduled appointments can change', () => {
    expect(checkCanChange(appt('2030-02-10', '10:00', 'Low', 'COMPLETED'), now, 24)).toMatchObject({ ok: false, status: 400 });
    expect(checkCanChange(appt('2030-02-10', '10:00', 'Low', 'CANCELLED'), now, 24).ok).toBe(false);
  });
});
