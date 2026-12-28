import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { produceVideo } from "../src/service.ts";

const encode=(...args)=>execFileSync("ffmpeg",["-v","error","-nostdin","-y",...args]);
const image=(path,color="red")=>encode("-f","lavfi","-i","color=c="+color+":s=128x80","-frames:v","1",path);
const clip=(path,color="teal")=>encode("-f","lavfi","-i","color=c="+color+":s=144x100:d=0.5:r=24","-an",path);
const audio=(path,length)=>encode("-f","lavfi","-i","sine=f=440:r=48000:d="+length,path);
const steps=result=>result.progress.filter(p=>!p.reused).map(p=>p.step);
const decode=(output,map)=>encode("-i",output,"-map",map,"-f","framehash","-").toString();
const probe=file=>JSON.parse(execFileSync("ffprobe",["-v","error","-show_streams","-of","json",file])).streams;

async function setup(t) {
  const base=await mkdtemp(join(tmpdir(),"studio-test-"));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const projectDir=join(base,"project"),workDir=join(base,"cache");
  await mkdir(projectDir);
  return {projectDir,workDir};
}

test("纯文本导出竖版动态分镜，首尾可解码，复用时不重写镜头", async t => {
  const options=await setup(t);
  const input={script:"晴 & 雨 <测试>。",format:"portrait",shots:{S01:{seconds:0.5}}};
  const first=await produceVideo(input,options);
  const [v,a]=probe(first.output);
  assert.deepEqual([v.codec_name,v.width,v.height,v.nb_frames,a.codec_name],["h264",720,1280,"12","aac"]);
  assert.equal((await readFile(first.receipt,"utf8")).includes("晴 & 雨"),true);
  const next=await produceVideo(input,options);
  assert.equal(next.output,first.output);
  assert.equal(next.version,first.version);
  assert.deepEqual(steps(next),[]);
  assert.deepEqual(next.usage,{modelCalls:0,modelCost:0});
});

test("混剪照片和视频，替换同名文件只改末镜，保留前版和原声", async t => {
  const options=await setup(t);
  const file="片段 #1.mp4";
  const sound=join(options.projectDir,"sound.wav");
  const imagePath=join(options.projectDir,"final.png");
  clip(join(options.projectDir,file));
  audio(sound,1);
  image(imagePath);
  const input={script:"原片\n新图",audio:"sound.wav",models:{video:"disabled-by-source"},
    shots:{S01:{file,seconds:0.5},S02:{file:"final.png",seconds:0.5}}};
  const first=await produceVideo(input,options);
  const firstFrames=decode(first.output,"0:v");
  image(imagePath,"navy");
  const next=await produceVideo(input,options);
  assert.deepEqual(steps(next),["S02","film"]);
  assert.notEqual(next.output,first.output);
  assert.equal(decode(first.output,"0:v"),firstFrames);
  assert.notEqual(decode(next.output,"0:v"),firstFrames);
  assert.equal(decode(next.output,"0:a"),decode(first.output,"0:a"));
  audio(sound,1.1);
  await assert.rejects(produceVideo(input,options),/避免截断原声/);
  const calls=[];
  const generation={...options,catalog:{image:[{id:"test",revision:"1",async generate(){calls.push(1);}}]}};
  await assert.rejects(produceVideo({script:"x",audio:"sound.wav",models:{image:"test"},
    shots:{S01:{seconds:1}}},generation),/避免截断原声/);
  assert.deepEqual(calls,[]);
});

test("缺素材、外部地址、跨目录链接、伪装播放列表均不交付", async t => {
  const options=await setup(t);
  const outside=join(options.projectDir,"../private.png");
  image(outside);
  await symlink(outside,join(options.projectDir,"link.png"));
  await writeFile(join(options.projectDir,"fake.mp4"),"#EXTM3U\n#EXTINF:1,\n../private.png\n");
  for (const file of ["missing.png","https://example.test/a.png","../private.png",outside,"link.png","fake.mp4"]) {
    const input={script:"x",shots:{S01:{file}}};
    await assert.rejects(produceVideo(input,options),e=>e.message.includes("S01")&&!e.message.includes("private"));
  }
  assert.deepEqual(await readdir(options.workDir),[]);
});

test("撤回时只完成首镜。失败后补齐第二镜可继续，损坏缓存重新制作", async t => {
  const options=await setup(t);
  const a=join(options.projectDir,"a.jpg"), b=join(options.projectDir,"b.mp4");
  image(a);
  clip(b);
  const input={script:"a\nb",shots:{S01:{file:"a.jpg",seconds:0.5}, S02:{file:"b.mp4",seconds:1}}};
  const controller=new AbortController();
  const progress=[];
  await assert.rejects(produceVideo(input,{...options,signal:controller.signal,
    onProgress:e=>{progress.push(e.step);controller.abort();}}),{name:"AbortError"});
  assert.deepEqual(progress,["S01"]);
  await assert.rejects(produceVideo(input,options),/S02/);
  assert.ok(!(await readdir(options.workDir)).some(f=>f.endsWith(".json")));
  input.shots.S02.seconds=0.5;
  const first=await produceVideo(input,options);
  assert.deepEqual(steps(first),["S02","audio","film"]);
  await writeFile(join(options.workDir,first.components[0].sha256+".mp4"),"broken");
  const fixed=await produceVideo(input,options);
  assert.deepEqual(steps(fixed),["S01"]);
  assert.equal(fixed.version,first.version);
  await writeFile(first.output,"broken");
  const repaired=await produceVideo(input,options);
  assert.deepEqual(steps(repaired),["film"]);
  assert.equal(probe(repaired.output)[0].nb_frames,"24");
});

test("并发同版制作只发布完整可读成果，另一个项目独立制作", async t=>{
  const one=await setup(t);
  const two=await setup(t);
  const input={script:"同名文件",shots:{S01:{file:"picture.png",seconds:0.25}}};
  image(join(one.projectDir,"picture.png"));
  image(join(two.projectDir,"picture.png"),"blue");
  const [a,b,c]=await Promise.all([one,one,two].map(o=>produceVideo(input,o)));
  assert.equal(a.output,b.output);
  assert.notEqual(a.version,c.version);
  assert.ok(!(await readdir(one.workDir)).some(f=>f.startsWith("work-")));
  assert.equal(probe(a.output)[0].nb_frames,"6");
  assert.equal(probe(c.output)[0].nb_frames,"6");
});

test("单独换视频模型可复用上游静帧，停用和撤销后不再调用", async t=>{
  const options=await setup(t);
  const calls=[];
  const imagePath=join(options.projectDir,"mock.png");
  image(imagePath);
  const still={id:"still",revision:"1",async generate({destination}) {
    calls.push("still");
    await copyFile(imagePath,destination);
  }};
  const video=id=>({id,revision:"1",async generate({destination,referencePng,requestId}) {
    assert.match(requestId,/^[a-f0-9]{64}$/);
    assert.deepEqual(await readFile(referencePng),await readFile(imagePath));
    calls.push(id);
    clip(destination,id);
  }});
  const run={...options,defaults:{image:"still",video:"teal"},
    catalog:{image:[still],video:[video("teal"),video("blue")]}};
  const input={script:"合成示例",shots:{S01:{seconds:0.5}}};
  const first=await produceVideo(input,run);
  assert.deepEqual(calls,["still","teal"]);
  assert.deepEqual(first.usage,{modelCalls:2,modelCost:null});
  input.shots.S01.models={video:"blue"};
  const next=await produceVideo(input,run);
  assert.deepEqual(calls,["still","teal","blue"]);
  assert.deepEqual(steps(next),["S01.video","S01","film"]);
  assert.equal(next.usage.modelCalls,1);
  await assert.rejects(produceVideo(input,{...run,catalog:{image:[still]}}),{kind:"permission"});
  input.shots.S01.models={video:null};
  const frozen=await produceVideo(input,run);
  assert.equal(frozen.usage.modelCalls,0);
  assert.deepEqual(calls,["still","teal","blue"]);
});

test("不缓存损坏的模型响应，供应商报错不泄露原文、不重试",async t=>{
  const options=await setup(t);
  const input={script:"资料",models:{image:"local"}};
  let calls=0;
  const model={id:"local",revision:"1",async generate({destination}){
    if (++calls===1) return writeFile(destination,"invalid");
    throw new Error("SECRET");
  }};
  const run={...options,catalog:{image:[model]}};
  await assert.rejects(produceVideo(input,run),/S01.image/);
  await assert.rejects(produceVideo(input,run),e=>e.kind==="model"&&!e.message.includes("SECRET"));
  assert.equal(calls,2);
  assert.deepEqual(await readdir(options.workDir),[]);
});
