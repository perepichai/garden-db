import { fixtures } from '@ui-catalog/fixtures';
import { firstValueFrom, toArray } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { fixtureAnswerSource, pickFixture } from './fixture-answer-source.dev';

describe('FixtureAnswerSource (development only)', () => {
  it('picks a fixture by keyword, «answer» otherwise', () => {
    expect(pickFixture('Порівняй два сорти')).toBe('comparison');
    expect(pickFixture('Розкажи про сорт')).toBe('variety_card');
    expect(pickFixture('Які запилювачі?')).toBe('value_list');
    expect(pickFixture('коли робити кербовку')).toBe('timing');
    expect(pickFixture('як вирощувати манго')).toBe('not_found');
    expect(pickFixture('ліміт')).toBe('user_limit_reached');
    expect(pickFixture('калій')).toBe('answer');
  });

  it('reports progress, then a copy of the fixture', async () => {
    const events = await firstValueFrom(fixtureAnswerSource(0).ask('калій').pipe(toArray()));
    expect(events.map((e) => e.type)).toEqual(['progress', 'progress', 'result']);
    const last = events[2];
    expect(last.type === 'result' && last.response).toEqual(fixtures.answer);
    expect(last.type === 'result' && last.response).not.toBe(fixtures.answer);
  });
});
