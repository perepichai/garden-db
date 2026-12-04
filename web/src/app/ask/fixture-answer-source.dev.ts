import { FixtureName, fixtures } from '@ui-catalog/fixtures';
import { concat, map, of, timer } from 'rxjs';
import { AnswerEvent, AnswerSource } from './answer-source';

/**
 * Development only: answers from the PLACEHOLDER fixtures of the shared catalog (no network, no AI quota).
 * A keyword in the question picks the fixture, so every block view and status can be tried by hand.
 */
const RULES: [RegExp, FixtureName][] = [
  [/ліміт|limit/i, 'user_limit_reached'],
  [/всім|global/i, 'global_limit_reached'],
  [/помилк|error/i, 'ai_unavailable'],
  [/манго|mango|not.?found/i, 'not_found'],
  [/порівн|compar/i, 'comparison'],
  [/запилюв|list/i, 'value_list'],
  [/суперечн|dispute/i, 'disputes'],
  [/коли|timing/i, 'timing'],
  [/сорт|розкажи|variety/i, 'variety_card'],
];

export const pickFixture = (question: string): FixtureName =>
  RULES.find(([re]) => re.test(question))?.[1] ?? 'answer';

export const fixtureAnswerSource = (delayMs = 600): AnswerSource => ({
  ask: (question) =>
    concat(
      of<AnswerEvent>({ type: 'progress', step: 'searching' }),
      timer(delayMs / 2).pipe(map((): AnswerEvent => ({ type: 'progress', step: 'composing' }))),
      timer(delayMs / 2).pipe(
        map((): AnswerEvent => ({
          type: 'result',
          response: structuredClone(fixtures[pickFixture(question)]),
        })),
      ),
    ),
});
