/**
 * Minimal RAGAS-style evaluation: `npm run eval -w server`
 *
 * For each ground-truth Q&A pair, run the real `ask()` pipeline and have the
 * LLM score the generated answer against the known-correct one.
 *
 * Why an LLM judge rather than string matching? A correct answer can be worded
 * a hundred different ways. We care whether the FACTS agree, not the phrasing.
 */
import { writeFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import sequelize from '../config/database';
import { ask } from '../services/ragService';
import { generateAnswer } from '../services/llmService';
import { EVAL_CASES, type EvalCase } from './evalDataset';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const JUDGE_INSTRUCTION = [
  'You are a strict evaluator for a retrieval-augmented question answering system.',
  '',
  'You will be given a question, a known-correct reference answer, and an answer produced by the system.',
  'Score how factually consistent the system answer is with the reference, from 1 to 10.',
  '',
  'Scoring guide:',
  '10 - answers the question and agrees with the reference on every fact they share',
  '7-9 - agrees with the reference but omits a key fact the reference treats as central',
  '4-6 - only partially answers the question, or omits most of its substance',
  '2-3 - largely fails to answer, or refuses when the reference gives a real answer',
  '1 - states something that CONTRADICTS the reference',
  '',
  'Rules:',
  '- Judge FACTS, not wording, length, or style. A differently-phrased answer with the same facts scores 10.',
  '- CRITICAL: the reference is ONE correct answer, not the only or the complete one. The system',
  '  can see source documents the reference never quotes, so detail you cannot find in the',
  '  reference is usually legitimate material from another source - NOT invention.',
  '- Therefore penalise ONLY two things: (a) a statement that directly contradicts the reference,',
  '  and (b) failing to address what was asked.',
  '- Do NOT deduct points for extra detail merely because the reference does not mention it.',
  '  Absence from the reference is not evidence of hallucination.',
  '- If the reference is a refusal, then refusing scores 10 and answering anyway scores 1.',
  '',
  'Respond with ONLY a JSON object, no markdown fences:',
  '{"score": <1-10>, "reason": "<one short sentence>"}',
].join('\n');

interface Judgement {
  score: number;
  reason: string;
}

const judge = async (
  evalCase: EvalCase,
  systemAnswer: string
): Promise<Judgement> => {
  const prompt = [
    `Question: ${evalCase.question}`,
    '',
    'Reference answer (known correct):',
    `"""${evalCase.groundTruth}"""`,
    '',
    'System answer (to be judged):',
    `"""${systemAnswer}"""`,
  ].join('\n');

  const raw = await generateAnswer(JUDGE_INSTRUCTION, prompt);

  // Models sometimes wrap JSON in markdown fences despite instructions.
  const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const match = cleaned.match(/\{[\s\S]*\}/);

  if (!match) {
    return { score: 0, reason: `could not parse judge output: ${raw.slice(0, 80)}` };
  }

  try {
    const parsed = JSON.parse(match[0]) as Judgement;
    return {
      score: Math.max(1, Math.min(10, Number(parsed.score))),
      reason: String(parsed.reason ?? ''),
    };
  } catch {
    return { score: 0, reason: `invalid JSON from judge: ${raw.slice(0, 80)}` };
  }
};

const main = async () => {
  await sequelize.authenticate();

  console.log(`Running ${EVAL_CASES.length} evaluation cases...\n`);
  const results: {
    question: string;
    score: number;
    reason: string;
    answer: string;
    expectedSource: string;
  }[] = [];

  for (const [index, evalCase] of EVAL_CASES.entries()) {
    const answer = await ask(evalCase.question);
    const { score, reason } = await judge(evalCase, answer);

    results.push({
      question: evalCase.question,
      score,
      reason,
      answer,
      expectedSource: evalCase.expectedSource,
    });

    const flag = score >= 8 ? 'OK  ' : score >= 5 ? 'WEAK' : 'FAIL';
    console.log(
      `${flag} [${String(index + 1).padStart(2)}/${EVAL_CASES.length}] ${score}/10  ${evalCase.question}`
    );
    console.log(`       ${reason}\n`);
  }

  const total = results.reduce((sum, r) => sum + r.score, 0);
  const average = total / results.length;
  const percentage = average * 10;

  console.log('='.repeat(72));
  console.log(
    `AVERAGE: ${average.toFixed(2)}/10  =  ${percentage.toFixed(1)}%  ` +
      `(README: >80 good, >90 excellent)`
  );
  console.log(
    `  perfect (10): ${results.filter((r) => r.score === 10).length}` +
      `   weak (5-7): ${results.filter((r) => r.score >= 5 && r.score < 8).length}` +
      `   failing (<5): ${results.filter((r) => r.score < 5).length}`
  );
  console.log('='.repeat(72));

  // Persist each run so you can compare before/after a retrieval change.
  const outPath = path.resolve(
    __dirname,
    `../eval-results/${new Date().toISOString().replace(/[:.]/g, '-')}.json`
  );
  await writeFile(
    outPath,
    JSON.stringify({ timestamp: new Date().toISOString(), average, percentage, results }, null, 2)
  ).catch(() => console.log('(skipped saving results - run `mkdir server/eval-results` to enable)'));

  await sequelize.close();
};

main().catch(async (error) => {
  console.error(error);
  await sequelize.close();
  process.exit(1);
});
