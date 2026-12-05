import { HttpClient } from '@angular/common/http';
import { Provider, inject } from '@angular/core';
import { appConfig } from '../core/config';
import { ANSWER_SOURCE } from './answer-source';
import { configuredAnswerSource } from './json-answer-source';

/**
 * PRODUCTION transport, chosen by `appConfig.answerSource` (also used by `ng serve -c live`). The development build,
 * and `ng test`, replace this file with answer-source.provider.dev.ts (angular.json fileReplacements), which answers
 * from the placeholder fixtures; the fixtures never reach the production bundle (ESLint + scripts/check-bundle.mjs).
 */
export const answerSourceProviders: Provider[] = [
  {
    provide: ANSWER_SOURCE,
    useFactory: () => configuredAnswerSource(appConfig.answerSource, inject(HttpClient)),
  },
];
