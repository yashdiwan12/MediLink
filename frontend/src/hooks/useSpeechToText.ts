import { useCallback, useEffect, useRef, useState } from 'react';

// Voice input through the browser's built-in speech recognition (Chrome, Edge, Safari).
// No audio ever reaches our servers; the browser's own speech service does the conversion.
const getRecognition = (): any =>
  typeof window === 'undefined' ? null : (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;

export type SpeechError = 'denied' | 'no-speech' | 'network' | 'language' | 'other';

const ERROR_MAP: Record<string, SpeechError | null> = {
  'not-allowed': 'denied',
  'service-not-allowed': 'denied',
  'no-speech': 'no-speech',
  network: 'network',
  'language-not-supported': 'language',
  aborted: null, // we stopped it ourselves
};

export const useSpeechToText = (lang: string, onText: (text: string) => void) => {
  const supported = getRecognition() !== null;
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<SpeechError | null>(null);
  const recRef = useRef<any>(null);
  const onTextRef = useRef(onText);

  useEffect(() => { onTextRef.current = onText; });

  const stop = useCallback(() => { recRef.current?.stop(); }, []);

  // `base` is whatever the user had already typed; spoken words are appended to it.
  const start = useCallback((base: string) => {
    const Recognition = getRecognition();
    if (!Recognition) return;
    recRef.current?.abort();

    const rec = new Recognition();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;

    const prefix = base.replace(/\s+$/, '');
    let finalText = '';

    rec.onresult = (event: any) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) finalText += `${result[0].transcript} `;
        else interim += result[0].transcript;
      }
      const spoken = `${finalText}${interim}`.replace(/\s+/g, ' ').trim();
      onTextRef.current(prefix ? `${prefix} ${spoken}`.trimEnd() : spoken);
    };
    rec.onerror = (event: any) => {
      const mapped = event.error in ERROR_MAP ? ERROR_MAP[event.error] : 'other';
      if (mapped) setError(mapped);
    };
    rec.onend = () => {
      setListening(false);
      if (recRef.current === rec) recRef.current = null;
    };

    try {
      setError(null);
      rec.start();
      recRef.current = rec;
      setListening(true);
    } catch {
      setError('other');
    }
  }, [lang]);

  // Stop listening if the component goes away.
  useEffect(() => () => { recRef.current?.abort(); }, []);

  return { supported, listening, error, start, stop };
};
