import {test} from "node:test";
import assert from "node:assert/strict";
import {validateShape} from "./verify";

const validMoves = Array.from({length: 20}, (_, i): [number, number] => {
    // Any well-formed [row,col] pairs; shape validation doesn't check legality.
    const row = Math.min(5, Math.floor(i / 4));
    return [row, 0];
});

function base() {
    return {
        schemaVersion: 2,
        boardRows: 6,
        sparseScoring: false,
        modelId: "v12",
        modelName: "v12",
        modelPlayer: 2,
        moves: validMoves,
        scores: {player1: 0, player2: 0},
    };
}

test("accepts a well-formed record", () => {
    const result = validateShape(base());
    assert.ok(!("error" in result));
    assert.equal(result.modelId, "v12");
});

test("accepts a record with the canonical experimental modelId", () => {
    const {modelName: _modelName, ...record} = base();
    const result = validateShape({...record, modelId: "gen2_26_v2aa"});
    assert.ok(!("error" in result));
    assert.equal(result.modelId, "gen2_26_v2aa");
});

test("accepts a legacy record with the canonical experimental modelName", () => {
    const {modelId: _modelId, ...legacy} = base();
    const result = validateShape({...legacy, modelName: "gen2_26_v2aa"});
    assert.ok(!("error" in result));
    assert.equal(result.modelId, "gen2_26_v2aa");
});

test("accepts a transitional record with the experimental display modelName", () => {
    const {modelId: _modelId, ...legacy} = base();
    const result = validateShape({...legacy, modelName: "rulemod"});
    assert.ok(!("error" in result));
    assert.equal(result.modelId, "gen2_26_v2aa");
});

test("rejects unknown modelId", () => {
    const result = validateShape({...base(), modelId: "nope"});
    assert.ok("error" in result && result.error === "unknown modelName");
});

test("rejects wrong move count", () => {
    const result = validateShape({...base(), moves: validMoves.slice(0, 5)});
    assert.ok("error" in result);
});

test("rejects invalid modelPlayer", () => {
    const result = validateShape({...base(), modelPlayer: 3});
    assert.ok("error" in result && result.error === "invalid modelPlayer");
});

test("rejects malformed moves", () => {
    const result = validateShape({...base(), moves: [...validMoves.slice(0, 19), ["a", 1]]});
    assert.ok("error" in result);
});

test("rejects non-object body", () => {
    assert.ok("error" in validateShape(null));
    assert.ok("error" in validateShape("x"));
});
