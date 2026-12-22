import {test} from "node:test";
import assert from "node:assert/strict";
import {captions,identify,firstPlayable} from "../src/shared/captions.mjs";
import {search} from "../src/shared/search.mjs";
import {zipSync,strToU8} from "fflate";

test("Wyzie TV search sends episode and maps current fields",async()=>{
  const args={...identify("tv_1399_s1e2"),languages:"en",wyzieApiKey:" test "};
  const result=await search(args,async url=>{
    const params=new URL(url).searchParams;
    assert.equal(params.get("key"),"test");
    assert.equal(params.get("episode"),"2");
    return {ok:true,json:async()=>[{url:"/file",fileName:"test.srt",release:"HD",language:"en",downloadCount:42,ai:true}]};
  });
  assert.equal(result.results[0].download_count,42);
  assert.equal(result.results[0].release,"HD");
  assert.ok(result.results[0].ai_translated);
  assert.ok((await search(args,async()=>({ok:false,status:401}))).wyzie_auth_error);
});

test("automatic captions recover from unreadable files and stop on navigation",async()=>{
  const rows=["bad","1\n00:00:01,000 --> 00:00:03,000\nHello"];
  assert.match(await firstPlayable(rows,s=>captions(strToU8(s)),()=>true),/Hello/);
  assert.equal(await firstPlayable(rows,assert.fail,()=>false),undefined);
  let tries=0;
  await assert.rejects(firstPlayable([1,2,3,4],()=>{tries++;throw Error("failed");},()=>true));
  assert.equal(tries,3);
});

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
