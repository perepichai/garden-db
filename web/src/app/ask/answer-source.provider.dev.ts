import { Provider } from '@angular/core';
import { ANSWER_SOURCE } from './answer-source';
import { fixtureAnswerSource } from './fixture-answer-source.dev';

/** DEVELOPMENT transport (replaces answer-source.provider.ts in the development build): placeholder fixtures. */
export const answerSourceProviders: Provider[] = [
  { provide: ANSWER_SOURCE, useFactory: () => fixtureAnswerSource() },
];
