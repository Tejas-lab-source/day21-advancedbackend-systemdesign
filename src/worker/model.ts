import { config } from '../shared/config.ts';
import { sleep } from '../shared/log.ts';
import type { JobType } from '../shared/types.ts';

export type OnProgress = (percent: number, step: string) => void;
type Model = (type: JobType, input: string, onProgress: OnProgress) => Promise<string>;

/** Put this text in the input to see a job fail and its credits come back. */
export const FAIL_MARKER = '[simulate-failure]';

/** Runs the chosen model. Tries again after a short wait, because model APIs often fail for a moment. */
export async function runModel(type: JobType, input: string, onProgress: OnProgress, tries = 3): Promise<string> {
  const model: Model = config.modelProvider === 'fake' ? fakeModel : openAiCompatibleModel;
  for (let attempt = 1; ; attempt++) {
    try {
      return await model(type, input, onProgress);
    } catch (error) {
      if (attempt >= tries) throw error;
      await sleep(200 * 2 ** attempt + Math.random() * 100); // wait longer each time, plus a random part
    }
  }
}

const STEPS: Record<JobType, string[]> = {
  summarise: ['Reading the text', 'Finding key sentences', 'Writing the summary'],
  classify: ['Reading the text', 'Scoring topics', 'Choosing a label'],
  report: ['Collecting facts', 'Writing sections', 'Checking the report'],
};

/** SIMULATED: no AI here. Simple text rules and a timer, so the project runs with no API key. */
async function fakeModel(type: JobType, input: string, onProgress: OnProgress) {
  if (input.includes(FAIL_MARKER)) {
    onProgress(20, 'Calling the model');
    await sleep(config.fakeModelMs / 10);
    throw new Error('Simulated model error');
  }
  const ticks = 5;
  const totalMs = config.fakeModelMs * (0.8 + Math.random() * 0.4);
  for (let tick = 1; tick <= ticks; tick++) {
    await sleep(totalMs / ticks);
    onProgress((tick / ticks) * 100, STEPS[type][Math.floor(((tick - 1) / ticks) * STEPS[type].length)]);
  }
  return fakeAnswer(type, input);
}

const TOPICS: Record<string, string[]> = {
  Technology: ['server', 'code', 'software', 'database', 'queue', 'api', 'computer', 'data'],
  Sports: ['match', 'team', 'goal', 'cricket', 'football', 'score', 'player'],
  Business: ['market', 'price', 'sales', 'customer', 'profit', 'company', 'money'],
  Health: ['doctor', 'health', 'patient', 'sleep', 'food', 'exercise'],
};

export function fakeAnswer(type: JobType, input: string): string {
  const sentences = input.split(/(?<=[.!?])\s+/).filter(Boolean);
  const words = input.toLowerCase().match(/[a-z']+/g) ?? [];

  const scores = Object.entries(TOPICS)
    .map(([topic, keywords]) => ({ topic, score: words.filter((word) => keywords.includes(word)).length }))
    .sort((a, b) => b.score - a.score);
  const topic = scores[0].score > 0 ? scores[0].topic : 'General';

  if (type === 'classify') return `Label: ${topic} (simulated, ${scores[0].score} matching word(s))`;
  if (type === 'summarise') return `Summary (simulated): ${sentences.slice(0, 2).join(' ')}`;
  return [
    'Report (simulated)',
    `Topic: ${topic}`,
    `Length: ${words.length} words in ${sentences.length} sentence(s)`,
    `Main point: ${sentences[0] ?? ''}`,
  ].join('\n');
}

const PROMPTS: Record<JobType, string> = {
  summarise: 'Summarise the text of the user in at most 3 short sentences.',
  classify: 'Give one topic label for the text of the user, then one short reason.',
  report: 'Write a short report about the text of the user: topic, key points, and next steps.',
};

/** A real or local model. Many providers offer this API shape, and Ollama does too. */
async function openAiCompatibleModel(type: JobType, input: string, onProgress: OnProgress) {
  onProgress(10, 'Waiting for the model');
  const response = await fetch(`${config.modelUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.modelApiKey}` },
    body: JSON.stringify({
      model: config.modelName,
      messages: [{ role: 'system', content: PROMPTS[type] }, { role: 'user', content: input }],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Model API answered ${response.status}`);
  const answer = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  const text = answer.choices?.[0]?.message?.content;
  if (!text) throw new Error('Model API gave an empty answer');
  onProgress(100, 'Answer received');
  return text;
}
