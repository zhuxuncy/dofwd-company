import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { planVideo, produceVideo } from "../src/service.ts";
import { parseMacVoices } from "../src/speech.ts";

test("系统语音名保留空格和本地化限定词，忽略示例文字与非法行",()=>{
  const row="Eddy (中文（中国大陆）)    zh_CN   # 你好。";
  assert.deepEqual(parseMacVoices([row,"Bad News     en_US # Hi!","Majed  ar_001   # sample",
    "样例缺少地区 # Hello","\x01Voice zh_CN # text",row].join("\r\n")),[
    {voice:"Eddy (中文（中国大陆）)",locale:"zh_CN"},
    {voice:"Bad News",locale:"en_US"},
    {voice:"Majed",locale:"ar_001"},
  ]);
});

async function options(t, speaker) {
  const base = await mkdtemp(join(tmpdir(), "local-speech-"));
  t.after(() => rm(base, { recursive:true, force:true }));
  return {
    projectDir: base, workDir: join(base, "work"),
    speech: {voice:"test", revision:"v1", writePcm: speaker},
  };
}

test("配音延长自动镜头，字幕按最终帧数对齐，改末句不重配首句",async t=>{
  const spoken=[];
  const config=await options(t, async (_work,text,dest)=>{
    spoken.push(text);
    const samples=text==="晴" ? 48001*2 : 12000;
    const pcm = Buffer.alloc(samples*2);
    for (let i=0;i<samples;i++) pcm.writeInt16LE(Math.round(4000*Math.sin(i/18)),i*2);
    await writeFile(dest,pcm);
  });
  const input={script:"晴\n雨",shots:{S02:{seconds:0.5}}};
  const before=await produceVideo(input,config);
  assert.deepEqual(before.plan.shots.map(s=>[s.startFrame,s.frames]),[[0,49],[49,12]]);
  assert.equal(before.plan.frames,61);
  assert.match(await readFile(before.captions,"utf8"),/00:00:02,042 --> 00:00:02,542\n雨/);
  const after=await produceVideo({...input,script:"晴\n雪"},config);
  assert.deepEqual(spoken,["晴","雨","雪"]);
  assert.deepEqual(after.progress.filter(e=>e.reused).map(e=>e.step),["S01.speech","S01","audio"]);
  const audio=execFileSync("ffmpeg",["-v","error","-i",after.output,"-map","0:a","-f","s16le","-"]);
  assert.ok(audio.subarray(98100*2,99100*2).some(n=>n!==0));
  assert.ok(audio.subarray(118000*2,119000*2).every(n=>n===0));
});

test("原声锁定，空白语音和配音超过指定时长均拒绝交付", async t=>{
  const config=await options(t, async (_work,text,dest)=>{
    await writeFile(dest,Buffer.alloc(text==="zero" ? 0 : 96000));
  });
  await assert.rejects(planVideo({script:"原声",audio:"a.wav"},config),/已锁定/);
  await assert.rejects(produceVideo({script:"zero"},config),/没有有效音频/);
  await assert.rejects(produceVideo({script:"long",shots:{S01:{seconds:0.5}}},config),/至少 24 帧/);
});
