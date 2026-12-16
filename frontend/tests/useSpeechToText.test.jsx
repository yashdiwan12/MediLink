import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSpeechToText } from '../src/hooks/useSpeechToText';
import { FakeSpeechRecognition } from './helpers';

const mount = (lang = 'hi-IN') => {
  const onText = vi.fn();
  const hook = renderHook(() => useSpeechToText(lang, onText));
  return { ...hook, onText, engine: () => FakeSpeechRecognition.last };
};
const latest = (onText) => onText.mock.calls.at(-1)[0];

beforeEach(() => {
  FakeSpeechRecognition.last = null;
  window.webkitSpeechRecognition = FakeSpeechRecognition;
});

describe('browser support', () => {
  it('reports support when the browser has speech recognition (prefixed or not)', () => {
    expect(mount().result.current.supported).toBe(true);
    delete window.webkitSpeechRecognition;
    window.SpeechRecognition = FakeSpeechRecognition;
    expect(mount().result.current.supported).toBe(true);
  });

  it('reports no support otherwise, and starting does nothing', () => {
    delete window.webkitSpeechRecognition;
    const { result } = mount();
    expect(result.current.supported).toBe(false);
    act(() => result.current.start(''));
    expect(result.current.listening).toBe(false);
  });
});

describe('listening', () => {
  it('starts in the requested language with continuous, interim results', () => {
    const { result, engine } = mount('ta-IN');
    act(() => result.current.start(''));
    expect(engine()).toMatchObject({ lang: 'ta-IN', continuous: true, interimResults: true, started: true });
    expect(result.current.listening).toBe(true);
  });

  it('stops on request', () => {
    const { result, engine } = mount();
    act(() => result.current.start(''));
    act(() => result.current.stop());
    expect(engine().started).toBe(false);
    expect(result.current.listening).toBe(false);
  });

  it('stops listening when the component goes away', () => {
    const { result, unmount, engine } = mount();
    act(() => result.current.start(''));
    unmount();
    expect(engine().started).toBe(false);
  });

  it('replaces a previous session instead of running two', () => {
    const { result } = mount();
    act(() => result.current.start(''));
    const first = FakeSpeechRecognition.last;
    act(() => result.current.start(''));
    expect(first.started).toBe(false);
    expect(FakeSpeechRecognition.last).not.toBe(first);
  });
});

describe('turning speech into text', () => {
  it('shows words as they are being spoken (interim results)', () => {
    const { result, onText, engine } = mount();
    act(() => result.current.start(''));
    act(() => engine().say([['I have a head', false]]));
    expect(latest(onText)).toBe('I have a head');
    act(() => engine().say([['I have a headache', false]]));
    expect(latest(onText)).toBe('I have a headache');
  });

  it('appends to what was already typed, with a single space between', () => {
    const { result, onText, engine } = mount();
    act(() => result.current.start('Fever since Monday.   '));
    act(() => engine().say([['and a cough', true]]));
    expect(latest(onText)).toBe('Fever since Monday. and a cough');
  });

  it('keeps earlier sentences and adds new ones without duplicating anything', () => {
    const { result, onText, engine } = mount();
    act(() => result.current.start(''));
    act(() => engine().say([['first sentence', true], [' second', false]]));
    expect(latest(onText)).toBe('first sentence second');
    act(() => engine().say([['first sentence', true], [' second sentence', true]], 1)); // only result #1 is new
    expect(latest(onText)).toBe('first sentence second sentence');
    act(() => engine().say([['first sentence', true], [' second sentence', true], [' third', false]], 2));
    expect(latest(onText)).toBe('first sentence second sentence third');
  });

  it('collapses the stray spaces speech engines add', () => {
    const { result, onText, engine } = mount();
    act(() => result.current.start(''));
    act(() => engine().say([['  hello   world ', true]]));
    expect(latest(onText)).toBe('hello world');
  });

  it('handles non-Latin scripts', () => {
    const { result, onText, engine } = mount('hi-IN');
    act(() => result.current.start('बुखार है।'));
    act(() => engine().say([['और सिर दर्द', true]]));
    expect(latest(onText)).toBe('बुखार है। और सिर दर्द');
  });
});

describe('errors', () => {
  it.each([
    ['not-allowed', 'denied'],
    ['service-not-allowed', 'denied'],
    ['no-speech', 'no-speech'],
    ['network', 'network'],
    ['language-not-supported', 'language'],
    ['audio-capture', 'other'],
  ])('maps the browser error "%s" to "%s"', (browserError, expected) => {
    const { result, engine } = mount();
    act(() => result.current.start(''));
    act(() => engine().fail(browserError));
    expect(result.current.error).toBe(expected);
    expect(result.current.listening).toBe(false);
  });

  it('does not report an error when we stopped it ourselves', () => {
    const { result, engine } = mount();
    act(() => result.current.start(''));
    act(() => engine().fail('aborted'));
    expect(result.current.error).toBeNull();
  });

  it('clears the previous error when listening starts again', () => {
    const { result, engine } = mount();
    act(() => result.current.start(''));
    act(() => engine().fail('not-allowed'));
    expect(result.current.error).toBe('denied');
    act(() => result.current.start(''));
    expect(result.current.error).toBeNull();
  });
});
