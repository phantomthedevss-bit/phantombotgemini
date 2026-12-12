import test from "node:test";
import assert from "node:assert/strict";
import { inspectUrl, sha256, textStats, createUuid, calculate } from "../src/tools.js";

test("SHA-256 is stable",()=>assert.equal(sha256("abc"),"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
test("UUID is version 4",()=>assert.match(createUuid(),/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i));
test("text statistics count words and paragraphs",()=>{const d=textStats("Hello world! This is PHANTOM.\n\nOne more line.");assert.equal(d.words,8);assert.equal(d.sentences,3);assert.equal(d.paragraphs,2);assert.equal(d.characters,45);});
test("URL checker flags HTTP and explains it is static",()=>{const d=inspectUrl("http://example.com/path");assert.equal(d.risk,"medium");assert.match(d.note,/did not open the link/i);});
test("URL checker spots embedded credentials",()=>{const d=inspectUrl("https://user:password@example.com");assert.equal(d.risk,"high");});
test("URL checker rejects invalid input",()=>{assert.throws(()=>inspectUrl(""),/Enter a URL/);assert.throws(()=>inspectUrl("not a valid address !"),/valid URL/);});
test("calculator handles arithmetic, powers and percentages",()=>{assert.equal(calculate("(12*5)+4"),64);assert.equal(calculate("2^3^2"),512);assert.equal(calculate("-2^2"),-4);assert.equal(calculate("15% of 2000"),300);});
test("calculator rejects code and division by zero",()=>{assert.throws(()=>calculate("process.exit()"));assert.throws(()=>calculate("4/0"),/zero/);assert.throws(()=>calculate("2+)"));});
