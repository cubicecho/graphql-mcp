/**
 * The search benchmark's questions over the committed fixtures. Each case is what an agent would pass to
 * `graphql_search` for one question, and the schema members whose appearance in the answer counts as found.
 */

import { readFile } from 'node:fs/promises';
import { buildSchema, type GraphQLSchema } from 'graphql';

/** One question an agent might ask of a schema. */
export interface SearchCase {
  /** The question, as a person would put it. */
  question: string;
  /** What the agent passes: the question's keywords plus a synonym or two. */
  terms: string[];
  /** `Type.field`, `Type.field(arg)` or `Enum.VALUE`: any one of them shown means the search found the answer. */
  expect: string[];
}

/** A schema and the questions asked of it. */
export interface Fixture {
  /** Short name, shown in the report. */
  name: string;
  /** Whether the server lets `execute` run mutations, which decides whether search may show them. */
  allowMutations: boolean;
  /** Loads the schema. */
  load: () => Promise<GraphQLSchema>;
  cases: SearchCase[];
}

/**
 * Builds a schema from an SDL file in `fixtures/`.
 *
 * @param file - The file name inside `fixtures/`.
 * @returns A loader for that schema.
 */
function fromFixture(file: string): () => Promise<GraphQLSchema> {
  return async () => buildSchema(await readFile(new URL(`./fixtures/${file}`, import.meta.url), 'utf8'));
}

/** The committed fixtures and their cases. Expected answers were written before any search was run against them. */
export const FIXTURES: Fixture[] = [
  {
    name: 'library',
    allowMutations: true,
    load: fromFixture('library.graphql'),
    cases: [
      {
        question: 'books by an author',
        terms: ['books', 'author', 'written by'],
        expect: ['Author.books', 'Query.books(authorId)'],
      },
      {
        question: 'overdue loans',
        terms: ['overdue', 'loan', 'late'],
        expect: ['LoanFilter.overdue', 'Loan.dueAt', 'Query.loans(filter)'],
      },
      {
        question: 'lend a book to someone',
        terms: ['borrow', 'checkout', 'lend', 'book'],
        expect: ['Mutation.borrowBook'],
      },
      {
        question: 'newest books first',
        terms: ['newest', 'sort', 'published'],
        expect: ['BookSort.PUBLISHED_DESC', 'Query.books(sort)'],
      },
      {
        question: 'is a book on the shelf',
        terms: ['available', 'in stock', 'copies'],
        expect: ['Book.availableCopies'],
      },
      { question: 'bring a book back', terms: ['return', 'give back', 'loan'], expect: ['Mutation.returnBook'] },
    ],
  },
  {
    name: 'symphony',
    allowMutations: true,
    load: fromFixture('symphony.graphql'),
    cases: [
      {
        question: 'register a new GraphQL API',
        terms: ['add', 'register', 'upstream', 'api'],
        expect: ['Mutation.addUpstream', 'Mutation.saveUpstream'],
      },
      {
        question: "re-introspect an API's schema",
        terms: ['refresh', 'reload', 'schema', 'introspect'],
        expect: ['Mutation.refreshSchema'],
      },
      {
        question: 'modules that failed to compile',
        terms: ['module', 'compile', 'errors', 'failed'],
        expect: ['Module.errors', 'Module.status', 'ModuleStatus.FAILED'],
      },
      {
        question: 'place a module on a page',
        terms: ['place', 'module', 'page', 'add item'],
        expect: ['Mutation.addItem'],
      },
      {
        question: 'is a secret key configured',
        terms: ['secret', 'key', 'encryption'],
        expect: ['ServerStatus.secretsAvailable'],
      },
      {
        question: 'install a package from github',
        terms: ['install', 'package', 'github'],
        expect: ['Mutation.installPackage', 'Query.planPackage'],
      },
      {
        question: 'accept a proposed concept',
        terms: ['accept', 'approve', 'concept', 'proposal'],
        expect: ['Mutation.acceptConceptProposal'],
      },
      {
        question: 'APIs discovered on the LAN',
        terms: ['discover', 'lan', 'network'],
        expect: ['Query.lanDiscovery', 'Mutation.addDiscoveredUpstream'],
      },
      {
        question: 'largest module source allowed',
        terms: ['limit', 'max', 'source', 'size'],
        expect: ['Limits.maxSourceChars'],
      },
      {
        question: 'auth headers sent to an upstream',
        terms: ['headers', 'auth', 'token'],
        expect: ['Upstream.headers'],
      },
    ],
  },
  {
    name: 'telos',
    allowMutations: true,
    load: fromFixture('telos.graphql'),
    cases: [
      {
        question: 'overdue todos',
        terms: ['overdue', 'due date', 'deadline', 'todo'],
        expect: ['TodoFilters.dueAt', 'Todo.dueAt'],
      },
      {
        question: 'token usage of agent runs',
        terms: ['tokens', 'usage', 'run', 'cost'],
        expect: ['Run.totalTokens', 'Run.promptTokens', 'Query.aiSpend', 'Query.accountSpend'],
      },
      {
        question: 'how much has the AI spent',
        terms: ['spend', 'cost', 'money', 'ai'],
        expect: ['Query.aiSpend', 'Query.accountSpend'],
      },
      {
        question: 'create a new todo in a project',
        terms: ['create', 'todo', 'task', 'add'],
        expect: ['Mutation.createTodo', 'Mutation.createTodos'],
      },
      {
        question: 'move a todo to another lane',
        terms: ['move', 'lane', 'column', 'todo'],
        expect: ['Mutation.moveTodo', 'Mutation.updateTodo', 'UpdateTodoInput.laneId'],
      },
      {
        question: 'todos that are blocked',
        terms: ['blocked', 'dependency', 'waiting'],
        expect: ['Todo.isBlocked', 'Todo.blockedBy', 'Query.todoDependencies'],
      },
      {
        question: 'comments on a todo',
        terms: ['comment', 'note', 'thread', 'discussion'],
        expect: ['Query.todoNotes', 'TodoNote.body', 'Todo.threadAggregate'],
      },
      {
        question: 'which model an agent uses',
        terms: ['agent', 'model', 'llm'],
        expect: ['Agent.model', 'Query.agentModels'],
      },
      {
        question: 'failed runs and their error',
        terms: ['failed', 'error', 'run', 'status'],
        expect: ['Run.error', 'Run.status', 'RunFilters.status'],
      },
      {
        question: 'configured MCP servers',
        terms: ['mcp', 'server', 'tools'],
        expect: ['Query.mcpServers', 'Query.mcpTools'],
      },
    ],
  },
  {
    name: 'task-server',
    allowMutations: true,
    load: fromFixture('task-server.graphql'),
    cases: [
      { question: 'start a task right now', terms: ['run', 'start', 'now', 'task'], expect: ['Mutation.runTask'] },
      {
        question: 're-run the days that were missed',
        terms: ['backfill', 'missed', 'past days', 'catch up'],
        expect: ['Mutation.backfillTask'],
      },
      { question: 'cancel a running task', terms: ['stop', 'cancel', 'abort', 'task'], expect: ['Mutation.stopTask'] },
      {
        question: 'when scheduled tasks fire next',
        terms: ['schedule', 'next run', 'cron'],
        expect: ['Query.schedule', 'ScheduleEntry.nextRun'],
      },
      {
        question: 'tokens a run used',
        terms: ['tokens', 'usage', 'run'],
        expect: ['Run.totalTokens', 'Run.promptTokens', 'RunStep.totalTokens'],
      },
      {
        question: 'why did a run fail',
        terms: ['error', 'failed', 'run', 'status'],
        expect: ['Run.error', 'RunStep.error', 'Run.status'],
      },
      {
        question: 'which MCP servers connected and their tools',
        terms: ['mcp', 'connected', 'status', 'tools'],
        expect: ['Query.mcpStatus'],
      },
      {
        question: 'MCP servers found on the network',
        terms: ['lan', 'network', 'discover', 'mcp'],
        expect: ['Query.lanMcpServers'],
      },
      {
        question: 'files a run produced',
        terms: ['artifact', 'file', 'output', 'produced'],
        expect: ['Query.runArtifacts', 'RunArtifact.uri', 'Run.artifactsAggregate'],
      },
      {
        question: 'export an agent profile',
        terms: ['export', 'agent', 'profile', 'spec'],
        expect: ['Query.agentSpec'],
      },
      {
        question: 'models the endpoint offers',
        terms: ['models', 'llm', 'available'],
        expect: ['Query.models', 'Query.agentModels'],
      },
      {
        question: 'check that an MCP server works',
        terms: ['test', 'check', 'mcp server', 'connection'],
        expect: ['Mutation.testMcpServer', 'Query.mcpStatus'],
      },
      {
        question: 'how many runs can go at once',
        terms: ['concurrent', 'parallel', 'max runs', 'limit'],
        expect: ['Setting.maxConcurrentRuns'],
      },
      {
        question: "a cron trigger's time zone",
        terms: ['cron', 'timezone', 'trigger'],
        expect: ['Trigger.timezone', 'Trigger.cron'],
      },
    ],
  },
];
