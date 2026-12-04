import { Provider } from '@angular/core';
import { ANSWER_SOURCE, unavailableAnswerSource } from './answer-source';

/**
 * PRODUCTION transport: unavailableAnswerSource until JsonAnswerSource (PR 12). The development build, and `ng test`,
 * replace this file with answer-source.provider.dev.ts (angular.json fileReplacements), which answers from the
 * placeholder fixtures; the fixtures never reach the production bundle (ESLint + scripts/check-bundle.mjs).
 */
export const answerSourceProviders: Provider[] = [
  { provide: ANSWER_SOURCE, useValue: unavailableAnswerSource },
];
