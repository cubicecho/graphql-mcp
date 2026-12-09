/**
 * The benchmark's `--remote` fixtures: public APIs introspected at run time, so their schemas are never committed.
 */

import { buildClientSchema, type GraphQLSchema, getIntrospectionQuery, type IntrospectionQuery } from 'graphql';
import type { Fixture } from './cases.ts';

/** How long an introspection request may take before the run gives up on it. */
const INTROSPECTION_TIMEOUT_MS = 30_000;

/**
 * Builds a loader that introspects a GraphQL endpoint.
 *
 * @param endpoint - The endpoint's URL.
 * @returns A loader for its schema; it throws when the endpoint does not answer an introspection query.
 */
function fromEndpoint(endpoint: string): () => Promise<GraphQLSchema> {
  return async () => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: getIntrospectionQuery() }),
      signal: AbortSignal.timeout(INTROSPECTION_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`${endpoint} answered introspection with ${response.status} ${response.statusText}.`);
    }
    const body: unknown = await response.json();
    if (!hasIntrospection(body)) {
      throw new Error(`${endpoint} answered introspection without a schema.`);
    }
    return buildClientSchema(body.data);
  };
}

/**
 * Tells whether a response body carries an introspection result.
 *
 * @param body - The parsed JSON body.
 * @returns True when `body.data.__schema` is an object; `buildClientSchema` checks the rest.
 */
function hasIntrospection(body: unknown): body is { data: IntrospectionQuery } {
  const hasData = typeof body === 'object' && body !== null && 'data' in body;
  if (!hasData) {
    return false;
  }
  const { data } = body;
  return typeof data === 'object' && data !== null && '__schema' in data && typeof data.__schema === 'object';
}

/** The remote fixtures and their cases. Expected answers were written before any search was run against them. */
export const REMOTE_FIXTURES: Fixture[] = [
  {
    name: 'countries',
    allowMutations: false,
    load: fromEndpoint('https://countries.trevorblades.com/'),
    cases: [
      { question: 'capital city of a country', terms: ['capital', 'city', 'country'], expect: ['Country.capital'] },
      {
        question: 'languages spoken in a country',
        terms: ['languages', 'spoken', 'country'],
        expect: ['Country.languages'],
      },
      {
        question: 'countries in a continent',
        terms: ['countries', 'continent'],
        expect: ['Continent.countries', 'CountryFilterInput.continent'],
      },
      {
        question: 'currency used by a country',
        terms: ['currency', 'money', 'country'],
        expect: ['Country.currency', 'Country.currencies'],
      },
      { question: 'flag emoji', terms: ['flag', 'emoji', 'icon'], expect: ['Country.emoji', 'Country.emojiU'] },
      {
        question: 'states or provinces of a country',
        terms: ['states', 'provinces', 'regions', 'subdivisions'],
        expect: ['Country.states', 'Country.subdivisions'],
      },
      {
        question: 'phone dialing code',
        terms: ['phone', 'dialing', 'calling code'],
        expect: ['Country.phone', 'Country.phones'],
      },
    ],
  },
  {
    name: 'anilist',
    allowMutations: false,
    load: fromEndpoint('https://graphql.anilist.co'),
    cases: [
      {
        question: 'top rated anime',
        terms: ['top rated', 'score', 'rating', 'anime'],
        expect: ['MediaSort.SCORE_DESC', 'Media.averageScore', 'Media.meanScore'],
      },
      {
        question: 'average score of a show',
        terms: ['average', 'score', 'rating'],
        expect: ['Media.averageScore', 'Media.meanScore'],
      },
      {
        question: 'when does the next episode air',
        terms: ['next episode', 'airing', 'air date', 'schedule'],
        expect: ['Media.nextAiringEpisode', 'AiringSchedule.airingAt', 'Media.airingSchedule'],
      },
      {
        question: 'animation studio of an anime',
        terms: ['studio', 'animation', 'producer'],
        expect: ['Media.studios', 'Query.Studio'],
      },
      {
        question: 'voice actors of a character',
        terms: ['voice actor', 'character', 'cast'],
        expect: ['CharacterEdge.voiceActors', 'CharacterEdge.voiceActorRoles'],
      },
      {
        question: 'search anime by title',
        terms: ['search', 'title', 'name', 'anime'],
        expect: ['Query.Media(search)', 'Page.media(search)'],
      },
      {
        question: 'anime from the winter 2024 season',
        terms: ['season', 'year', 'winter'],
        expect: [
          'Query.Media(season)',
          'Page.media(season)',
          'Query.Media(seasonYear)',
          'Page.media(seasonYear)',
          'MediaSeason.WINTER',
        ],
      },
      {
        question: 'most popular anime',
        terms: ['popular', 'popularity', 'trending'],
        expect: ['Media.popularity', 'MediaSort.POPULARITY_DESC', 'MediaSort.TRENDING_DESC'],
      },
      {
        question: "a user's anime watch list",
        terms: ['user', 'watch list', 'anime list', 'entries'],
        expect: ['Query.MediaListCollection', 'Query.MediaList', 'MediaListCollection.lists', 'Page.mediaList'],
      },
      {
        question: 'list of all genres',
        terms: ['genre', 'genres', 'category'],
        expect: ['Query.GenreCollection', 'Media.genres'],
      },
      { question: 'how many episodes', terms: ['episodes', 'episode count', 'length'], expect: ['Media.episodes'] },
      {
        question: 'recommendations of similar shows',
        terms: ['recommendation', 'similar', 'related'],
        expect: ['Media.recommendations', 'Media.relations', 'Query.Recommendation'],
      },
      {
        question: 'reviews of an anime',
        terms: ['review', 'rating', 'opinion'],
        expect: ['Media.reviews', 'Query.Review', 'Page.reviews'],
      },
      {
        question: "a character's birthday",
        terms: ['character', 'birthday', 'born'],
        expect: ['Character.dateOfBirth'],
      },
      {
        question: 'exclude adult content',
        terms: ['adult', 'nsfw', '18+'],
        expect: ['Media.isAdult', 'Query.Media(isAdult)', 'Page.media(isAdult)'],
      },
    ],
  },
];
