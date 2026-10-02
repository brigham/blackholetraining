import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {Board} from '@brigh-am/black-hole-board/game';

const source = readFileSync(new URL('../src/solverService.ts', import.meta.url), 'utf8')
    .replaceAll('import.meta.env.BASE_URL', "'/'")
    .replaceAll('import.meta.url', "'https://example.test/src/solverService.ts'");
const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS}}).outputText;

function harness() {
    const workers = [];
    class FakeWorker {
        messages = [];
        terminated = false;
        constructor() { workers.push(this); }
        postMessage(message) {
            assert.equal(this.terminated, false, 'cannot post to a terminated worker');
            this.messages.push(message);
        }
        terminate() { this.terminated = true; }
        ready() { this.onmessage({data: {type: 'ready'}}); }
        respond() {
            const request = this.messages.at(-1);
            this.onmessage({data: {type: 'result', id: request.id, move: -1, fromBook: true,
                moves: [{move: 1, score: 3}, {move: 2, score: -1}]}});
        }
    }
    const exports = {};
    runInNewContext(code, {exports, URL, Worker: FakeWorker, require: () => ({Board})});
    return {api: exports, workers};
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const board = new Board(6).play(0, 0);

test('review and gameplay requests use separate workers, and disposing review leaves gameplay alive', async () => {
    const {api, workers} = harness();
    const gameplay = api.getSolverReady(board);
    workers[0].ready();
    await gameplay;
    const review = api.createReviewSolver();
    const scores = review.book(board);
    assert.equal(workers.length, 2);
    assert.equal(workers[0].messages[0].review, false);
    assert.equal(workers[1].messages[0].review, true);
    workers[1].ready();
    await settle();
    workers[1].respond();
    assert.equal((await scores)[0].score, 3);
    review.dispose();
    assert.equal(workers[1].terminated, true);
    assert.equal(workers[0].terminated, false);
    await assert.rejects(review.evaluate(board), /Review cancelled/);
});

test('termination settles an in-flight exact solve instead of leaving it pending', async () => {
    const {api, workers} = harness();
    const review = api.createReviewSolver();
    const result = review.evaluate(board);
    const rejected = assert.rejects(result, /Review cancelled/);
    workers[0].ready();
    await settle();
    assert.equal(workers[0].messages.at(-1).type, 'evaluate');
    review.dispose();
    await rejected;
    assert.equal(workers[0].terminated, true);
});

test('termination during initialization settles readiness without posting a search', async () => {
    const {api, workers} = harness();
    const review = api.createReviewSolver();
    const result = review.book(board);
    const rejected = assert.rejects(result, /Review cancelled/);
    review.dispose();
    await rejected;
    assert.equal(workers[0].messages.length, 1);
    assert.equal(workers[0].terminated, true);
});

test('worker crashes settle requests and a later retry initializes a fresh worker', async () => {
    const {api, workers} = harness();
    const review = api.createReviewSolver();
    const result = review.evaluate(board);
    const rejected = assert.rejects(result, /crashed/);
    workers[0].ready();
    await settle();
    workers[0].onerror({message: 'crashed'});
    await rejected;
    const retry = review.evaluate(board);
    workers[1].ready();
    await settle();
    workers[1].respond();
    assert.equal((await retry).length, 2);
    review.dispose();
});
