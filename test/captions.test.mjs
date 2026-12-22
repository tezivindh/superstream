import {test} from "node:test";
import assert from "node:assert/strict";
import {captions,identify} from "../src/shared/captions.mjs";
import {search} from "../src/shared/search.mjs";
import {zipSync,strToU8} from "fflate";

test("movie, season zero and TV episode mapping",()=>{
  assert.equal(identify("movie_550").tmdbId,"550");
  assert.equal(identify("tv_1399_s0e2").season,"0");
  assert.throws(()=>identify("tv_1399"));
});
test("no unauthenticated Wyzie queries",async()=>{
  const result=await search(identify("movie_550"),assert.fail);
  assert.match(result.error,/key/);
});
test("zip extraction, SRT timing and ASS conversion",()=>{
  const bytes=zipSync({"test.srt":strToU8("1\n00:00:02,000 --> 00:00:04,000\nHello")});
  assert.match(captions(bytes,-1),/00:00:01.000 --> 00:00:03.000/);
  assert.match(captions(strToU8("Dialogue: 0,0:00:02.00,0:00:03.00,Default,,0,0,0,,Hello")),/Hello/);
  assert.throws(()=>captions(strToU8("<html>bad response")));
});
