import Groq from 'groq-sdk';

// Initialize Groq client
// It will automatically use the GROQ_API_KEY from environment variables
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY || 'dummy_key_to_prevent_startup_crash' });

// Free text can contain identifiers the patient typed in themselves ("call me on 98765 43210").
// Mask emails and phone-like digit runs before anything leaves our servers. Names cannot be
// detected reliably, so this reduces the risk rather than removing it.
export const redactIdentifiers = (text: string): string =>
  text
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email removed]')
    // \p{Nd} also covers Devanagari, Bengali, Tamil and Telugu digits, which speech input can produce
    .replace(/\+?\p{Nd}(?:[\s().-]?\p{Nd}){7,}/gu, '[number removed]');

// Only the symptom text and the age are sent to the AI service: no name, phone, email,
// allergies, medications or contact details.
export const generatePreVisitSummary = async (symptoms: string, age?: number | null) => {
  const ageLine = typeof age === 'number' ? `Patient age: ${age} years. ` : '';
  const prompt = `Analyse these symptoms and return: urgency level (Low / Medium / High), chief complaint, three suggested questions for the doctor, and the most appropriate medical specialization from this list ONLY: [Cardiology, Neurology, Orthopedics, Dermatology, General Medicine, Pediatrics, Psychiatry, Diagnostic Medicine]. ${ageLine}The symptoms may be written in any language; always answer in English. Symptoms: <${redactIdentifiers(symptoms)}>

Respond STRICTLY with valid JSON in the following format, with no other text or markdown wrapping:
{
  "urgencyLevel": "Low | Medium | High",
  "chiefComplaint": "Short description",
  "suggestedQuestions": ["Q1", "Q2", "Q3"],
  "recommendedSpecialization": "One of the provided specializations"
}`;

  try {
    const response = await groq.chat.completions.create({
      messages: [{ role: 'user', content: prompt }],
      model: 'openai/gpt-oss-120b', // Upgrade to a much smarter model
      temperature: 0,
      response_format: { type: 'json_object' }
    });

    const content = response.choices[0]?.message?.content;
    if (!content) throw new Error('No content returned from Groq');
    
    const parsed = JSON.parse(content);
    
    // Sanitize suggested questions to remove hallucinations
    if (Array.isArray(parsed.suggestedQuestions)) {
      parsed.suggestedQuestions = parsed.suggestedQuestions.filter((q: string) => 
        typeof q === 'string' && q.trim().length > 5 && q.trim().endsWith('?')
      ).slice(0, 3); // Keep only max 3
    }

    return parsed;
  } catch (error: any) {
    console.error('Groq AI Error (Pre-visit):', error);
    // No fallback on purpose: booking with a guessed specialization would assign the wrong doctor.
    throw new Error(`AI Triage Failed: ${error.message || 'Unknown error'}`);
  }
};

export const generatePostVisitSummary = async (notes: string) => {
  const prompt = `Convert these clinical notes into a patient-friendly summary with medication schedule and follow-up steps: <${redactIdentifiers(notes)}>

Respond STRICTLY with valid JSON in the following format, with no other text or markdown wrapping:
{
  "patientSummary": "Simple, patient-friendly explanation of the visit",
  "medicationSchedule": [
    { "medicationName": "Name", "dosage": "Dosage", "frequency": "Frequency", "duration": "Duration" }
  ],
  "followUpSteps": ["Step 1", "Step 2"]
}`;

  try {
    const response = await groq.chat.completions.create({
      messages: [{ role: 'user', content: prompt }],
      model: 'openai/gpt-oss-120b', // Upgrade to a much smarter model
      temperature: 0,
      response_format: { type: 'json_object' }
    });

    const content = response.choices[0]?.message?.content;
    if (!content) throw new Error('No content returned from Groq');
    
    const parsed = JSON.parse(content);
    if (typeof parsed.patientSummary !== 'string' || !Array.isArray(parsed.medicationSchedule)) {
      throw new Error('Unexpected response shape from Groq');
    }
    return parsed;
  } catch (error: any) {
    // Throw instead of returning placeholder text: the caller must not mark the visit
    // completed (and email the patient) with a summary that was never generated.
    console.error('Groq AI Error (Post-visit):', error);
    throw new Error(`AI Summary Failed: ${error.message || 'Unknown error'}`);
  }
};
