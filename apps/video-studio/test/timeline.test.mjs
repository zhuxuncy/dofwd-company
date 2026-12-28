import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { inspectScript } from "../src/contract.ts";
import { createStudio } from "../src/server.ts";
import { styledTrack } from "../src/caption-effects.ts";
import { checkedSegments } from "../src/encoder.ts";
import { produceVideo } from "../src/service.ts";
import { applyTimeline, dialogueSources } from "../src/timeline.ts";

const input = { script: "变化的画面\n蓝色图片", source: "library", format: "landscape" };
const clip = (slot, inFrame, outFrame) => ({ slot, inFrame, outFrame });
const edit = (...clips) => ({ version: 1, fps: 24, clips });
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-v", "error", "-nostdin", ...args]);
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "studio-timeline-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const movie = join(root, "movie.mp4");
  const image = join(root, "blue.png");
  ffmpeg("-f", "lavfi", "-i", "color=red:s=128x72:r=48:d=1", "-f", "lavfi", "-i", "color=lime:s=128x72:r=48:d=1",
    "-filter_complex", "concat=n=2:v=1:a=0", "-c:v", "libx264", movie);
  ffmpeg("-f", "lavfi", "-i", "color=blue:s=128x72", "-frames:v", "1", image);
  return { root, movie, image };
}

// Check the actual decoded frames, including both sides of each cut.
function colors(path) {
  const pixels = ffmpeg("-i", path, "-vf", "crop=8:8,scale=1:1", "-fps_mode", "passthrough",
    "-pix_fmt", "rgb24", "-f", "rawvideo", "-");
  let names = "";
  for (let i = 0; i < pixels.length; i += 3) {
    const rgb = pixels.subarray(i, i + 3);
    assert.ok(Math.max(...rgb) > 230);
    names += "RGB"[rgb.indexOf(Math.max(...rgb))];
  }
  return names;
}

test("时间线逐镜校验，不接受越界、重复、缺镜、未知来源、帧率或版本", async () => {
  const { plan } = await inspectScript(input, "plan");
  const a = clip("S01", 47, 48);
  const b = clip("S02", 0, 1);
  for (const invalid of [null, {}, edit(), edit(a), edit(a, a), edit({ ...a, slot: "S03" }, b),
    edit({ ...a, file: "other.mov" }, b), { ...edit(a, b), version: 2 }, { ...edit(a, b), fps: 25 },
    ...[[-1, 48], [1.5, 3], [2, 2], [3, 1], [0, 49], ["0", 1], [0, NaN]].map(range => edit(clip("S01", ...range), b))]) {
    assert.throws(() => applyTimeline(plan, invalid), { kind: "input" });
  }
  const result = applyTimeline(plan, edit(b, a));
  assert.deepEqual(result.plan.shots.map(s => [s.id, s.startFrame, s.frames]), [["S02", 0, 1], ["S01", 1, 1]]);
  assert.equal(plan.frames, 96);
  assert.equal(plan.shots[0].id, "S01");
});

test("逐镜对白清单逐一绑定 WAV，按剪后帧数和下一句限制可用时间",async()=>{
  const {plan}=await inspectScript(input,"plan");
  const a={key:"D"+"a".repeat(64),slot:"S01",offsetFrames:0};
  const b={...a,key:"D"+"b".repeat(64),offsetFrames:12};
  const materials={[a.key]:"one.wav",[b.key]:"two.wav"};
  const clips=edit(clip("S02",0,12),clip("S01",12,48));
  const check=(dialogue,files=materials)=>{
    const cut=applyTimeline(plan,{...clips,dialogue});
    return dialogueSources(cut.plan,cut.timeline,files);
  };
  assert.deepEqual(check([b,a]),[{file:"one.wav",startFrame:12,frames:12},{file:"two.wav",startFrame:24,frames:24}]);
  const cut={trimStartMs:25,trimEndMs:35,fadeInMs:10,fadeOutMs:20};
  assert.deepEqual(check([{...a,clip:cut},b])[0].clip,cut);
  for(const range of [null,{},[],{fromMs:-1},{fromMs:1.5},{fromMs:2,toMs:2},{fromMs:2,toMs:1},
    {fromMs:5,toMs:9.5},{fromMs:1,file:"other.wav"}])
    assert.throws(()=>check([{...a,clip:{...cut,range}},b]),{kind:"input"});
  for (const clip of [null,{},[],{...cut,filter:"invalid"},{...cut,trimEndMs:1.5},{...cut,fadeInMs:-1},{...cut,fadeOutMs:"0"}])
    assert.throws(()=>check([{...a,clip},b]),{kind:"input"});
  for(const line of [{key:"bad"} ,{key:a.key},{slot:"S03"},{text:"private"},{offsetFrames:0},{offsetFrames:-1},
    {offsetFrames:1.5},{offsetFrames:36}])assert.throws(()=>check([a,{...b,...line}]),{kind:"input"});
  for(const files of [{},{[b.key]:"two.wav"},{...materials,audio:"film.wav"},{...materials,[b.key]:"two.mp3"}])
    assert.throws(()=>check([a,b],files),{kind:"input"});
  assert.throws(()=>check([a]),{kind:"input"});
  assert.throws(()=>check([]),{kind:"input"});
  for(const caption of [""," ",42,null,{},["x"],"a\u0000b"])
    assert.throws(()=>check([{...a,caption},{...b,caption}]),{kind:"input"});
  assert.throws(()=>check([{...a,caption:"一句"},b]),{kind:"input"});
  for (const mix of [null,{},[1,2],{originalPercent:"1",dialoguePercent:50},{originalPercent:2,dialoguePercent:101},
    {originalPercent:-1,dialoguePercent:0},{originalPercent:20,dialoguePercent:40,filter:"test"}])
    assert.throws(()=>applyTimeline(plan,{...clips,mix}),{kind:"input"});
});

test("对白改起点复用画面但重做音轨，尾帧恰好放得下，重叠则拒绝",async t=>{
  const {root}=await fixture(t);
  ffmpeg("-f","lavfi","-i","anoisesrc=seed=8:d=0.25:r=48000","-c:a","pcm_s16le",join(root,"line.wav"));
  const a={key:"D"+"a".repeat(64),slot:"S01",offsetFrames:0};
  const b={...a,key:"D"+"b".repeat(64),offsetFrames:18};
  const materials={[a.key]:"line.wav",[b.key]:"line.wav"};
  const clips=edit(clip("S01",0,24),clip("S02",0,1));
  const render=(offsetFrames,clip)=>produceVideo({script:input.script},{projectDir:root,workDir:join(root,"cache"),
    materials,timeline:{...clips,dialogue:[{...a,offsetFrames,clip},b]}});
  const initial=await render(0);
  assert.equal((await render(0)).version,initial.version);
  const shifted=await render(12);
  assert.notEqual(initial.version,shifted.version);
  assert.deepEqual(shifted.progress.filter(step=>!step.reused).map(step=>step.step),["audio","film"]);
  await assert.rejects(render(13),/重叠/);
  const cut={trimStartMs:50,trimEndMs:0,fadeInMs:100,fadeOutMs:100};
  const trimmed=await render(13,cut);
  assert.notEqual((await render(13,{...cut,fadeInMs:0})).version,trimmed.version);
  await assert.rejects(render(13,{...cut,fadeOutMs:101}),/淡入淡出/);
  await assert.rejects(render(13,{...cut,trimEndMs:200}),/裁剪/);
});

test("两轨混合、静音和字幕分别复用缓存，校对后的字幕跟随实际录音",async t=>{
  const {root}=await fixture(t);
  const noise=(name,seed)=>ffmpeg("-f","lavfi","-i","anoisesrc=seed="+seed+":d=1:r=48000:a=0.25",
    "-c:a","pcm_s16le",join(root,name));
  noise("line.wav",8);
  noise("base.wav",9);
  const key="D"+"c".repeat(64),materials={[key]:"line.wav",audio:"base.wav"};
  const clips=edit(clip("S02",0,12),clip("S01",0,36));
  const render=(originalPercent,dialoguePercent,caption="对白")=>produceVideo({script:input.script,audio:"base.wav"},
    {projectDir:root,workDir:join(root,"cache"),materials,timeline:{...clips,mix:{originalPercent,dialoguePercent},
      dialogue:[{key,slot:"S01",offsetFrames:0,caption}]}});
  const mix=await render(25,80);
  const changed=await render(25,80,"欢迎各位");
  assert.deepEqual(changed.progress.filter(entry=>!entry.reused).map(p=>p.step),["film"]);
  const srt=ffmpeg("-i",changed.output,"-map","0:s:0","-f","srt","-").toString();
  assert.match(srt,/00:00:00,500 --> 00:00:01,500\n欢迎各位/);
  const literal="A & B <测试> {主持人}\n\n00:00:03.000 --> 00:00:04.000 "+'文字'.repeat(900);
  const special=await render(25,80,literal);
  const data=ffmpeg("-i",special.output,"-map","0:s:0","-c:s","copy","-f","data","-");
  // Empty subtitle samples may precede the first cue.
  assert.ok(data.includes(Buffer.from(literal.replace("\n\n"," "))));
  const formatted="<i>原话</i> {\\i1} 测试 \\N {y:i} 结束";
  const plain=await render(25,80,formatted);
  const sample=ffmpeg("-i",plain.output,"-map","0:s:0","-c:s","copy","-f","data","-");
  assert.ok(sample.toString().replaceAll("\u2060","").includes(formatted));
  await assert.rejects(render(25,80,"台".repeat(21846)),/MP4/);
  const muted=await render(0,0);
  assert.deepEqual(muted.progress.filter(entry=>!entry.reused).map(p=>p.step),["audio","film"]);
  const pcm=path=>ffmpeg("-i",path,"-map","0:a:0","-ac","1","-ar","48000","-f","s16le","-");
  assert.ok(pcm(muted.output).every(byte=>byte===0));
  const rms=(bytes,at)=>{
    let sum=0;
    for(let i=0;i<9600;i++) sum+=bytes.readInt16LE((i+Math.round(at*48000))*2)**2;
    return Math.sqrt(sum/9600);
  };
  const original=pcm((await render(100,0)).output);
  const mixed=pcm(mix.output);
  const ratio=rms(mixed,0.1)/rms(original,0.1);
  assert.ok(ratio>0.22&&ratio<0.28,ratio);
  assert.ok(rms(mixed,0.6)>rms(mixed,0.1)*2.5);
  assert.ok(rms(mixed,1.1)>1000);
  assert.ok(rms(mixed,1.6)<10);
});

test("背景音乐从片头起播，长于画面时截断，静音与换素材只重制音轨和成片",async t=>{
  const {root}=await fixture(t);
  const clips=edit(clip("S02",0,12),clip("S01",0,12));
  const render=(musicPercent)=>produceVideo({script:input.script},{projectDir:root,workDir:join(root,"cache"),
    materials:{music:"music.wav"},timeline:{...clips,...(musicPercent!==undefined&&{mix:{originalPercent:100,dialoguePercent:100,musicPercent}})}});
  const noise=seed=>ffmpeg("-y","-f","lavfi","-i","anoisesrc=seed="+seed+":d=3:r=48000:a=0.25","-c:a","pcm_s16le",join(root,"music.wav"));
  const samples=film=>ffmpeg("-i",film.output,"-map","0:a:0","-ac","1","-ar","48000","-f","s16le","-");
  noise(42);
  await assert.rejects(render(),/混音/);
  await assert.rejects(render(101),/音量/);
  const initial=await render(40);
  const pcm=samples(initial);
  assert.ok(pcm.length>=96000&&pcm.length<99000&&pcm.subarray(88000).some(byte=>byte));
  assert.ok(samples(await render(0)).every(byte=>byte===0));
  noise(43);
  const changed=await render(40);
  assert.notEqual(changed.version,initial.version);
  assert.deepEqual(changed.progress.filter(entry=>!entry.reused).map(p=>p.step),["audio","film"]);
});

test("48 fps 素材在 24 fps 时间线按半开区间裁剪，同长不同入点分别缓存，单纯调序复用两镜", async t => {
  const { root } = await fixture(t);
  const project = { script: input.script, shots: { S01: { file: "movie.mp4" }, S02: { file: "blue.png" } } };
  const render = timeline => produceVideo(project, { projectDir: root, workDir: join(root, "cache"), timeline });
  const still = clip("S02", 47, 48);
  const cut = clip("S01", 23, 26);
  const first = await render(edit(still, cut));
  const shifted = await render(edit(still, clip("S01", 22, 25)));
  const swapped = await render(edit(cut, still));
  assert.equal(colors(first.output), "BRGG");
  assert.equal(colors(shifted.output), "BRRG");
  assert.equal(colors(swapped.output), "RGGB");
  assert.notEqual(first.version, shifted.version);
  assert.notEqual(first.version, swapped.version);
  assert.deepEqual(swapped.progress.filter(p => !p.reused).map(p => p.step), ["film"]);
  assert.deepEqual(swapped.usage, { modelCalls: 0, modelCost: 0 });

  const last = await produceVideo({ script: "最后一帧", shots: { S01: project.shots.S01 } },
    { projectDir: root, workDir: join(root, "cache"), timeline: edit(clip("S01", 47, 48)) });
  assert.equal(colors(last.output), "G");
  assert.equal(last.plan.frames, 1);
});

async function serve(options) {
  const studio = createStudio(options);
  studio.server.listen(0, "127.0.0.1");
  await once(studio.server, "listening");
  const base = "http://127.0.0.1:" + studio.server.address().port;
  const headers = { Authorization: "Bearer " + options.token, "X-DoFwd-Account": "owner", "X-DoFwd-Request-Id": "cut" };
  const get = path => fetch(base + path, { headers });
  const post = (path, body) => fetch(base + path, { method: "POST", body: JSON.stringify(body),
    headers: { ...headers, "Content-Type": "application/json" } });
  async function upload(path, slot, extension, file) {
    const body = await readFile(file);
    const sha256 = createHash("sha256").update(body).digest("hex");
    const response = await fetch(base + path, { method: "PUT", body,
      headers: { ...headers, "X-Content-Sha256": sha256, "X-Content-Extension": extension } });
    assert.equal(response.status, 200, await response.text());
    return { slot, extension, sha256 };
  }
  return { get, post, upload, close: studio.close };
}

test("素材确认拒绝混用旧协议，原声过长可补足重试，中断重启仍交付同一剪辑", async t => {
  const { root, movie, image } = await fixture(t);
  const token = randomUUID();
  const sound = join(root, "silence.wav");
  ffmpeg("-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "1.75", sound);
  const started = Promise.withResolvers();
  const service = await serve({ root, token, runner: async (_, { signal }) => {
    started.resolve();
    await delay(60000, null, { signal });
  } });
  const { planHash, storyboard } = await (await service.post("/v1/plan", input)).json();
  assert.equal(storyboard.timelineVersion, 1);
  const { jobId } = await (await service.post("/v1/jobs", { ...input, planHash })).json();
  const path = "/v1/jobs/" + jobId;
  const materials = path + "/materials";
  try {
    const long = join(root, "long.wav");
    ffmpeg("-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "4.25", long);
    const rejected = await service.post(materials, { files: [await service.upload(materials, "audio", ".wav", long)] });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).missingMs, 250);
    const sources = [
      await service.upload(materials, "S01", ".mp4", movie),
      await service.upload(materials, "S02", ".png", image),
      await service.upload(materials, "audio", ".wav", sound),
    ];
    const timeline = edit(clip("S02", 0, 6), clip("S01", 22, 28));
    for (const body of [{ files: sources, timeline }, { sources }, { sources, timeline: null },
      { sources, timeline: edit(clip("S02", 0, 49)) }]) {
      assert.equal((await service.post(materials, body)).status, 400);
    }
    const blocked = await service.post(materials, { sources, timeline });
    assert.equal(blocked.status, 400);
    assert.deepEqual(await blocked.json(), { code: "audio_too_long", missingMs: 1250,
      error: "原声比画面长，请再补足 1.25 秒画面，避免截断原声。" });
    assert.equal((await (await service.get(path + "/status")).json()).progress.stage, "materials");
    timeline.clips[0].outFrame = 36;
    const accepted = await service.post(materials, { sources, timeline });
    assert.equal(accepted.status, 200, await accepted.text());
    await started.promise;
    assert.equal((await service.post(materials, { files: sources })).status, 409);
  } finally {
    await service.close();
  }
  const resumed = await serve({ root, token });
  try {
    const status = async () => (await (await resumed.get(path + "/status")).json()).status;
    for (let i = 0; i < 100 && ["queued", "running"].includes(await status()); i++) await delay(100);
    assert.equal(await status(), "succeeded");
    assert.equal((await (await resumed.get(path + "/result")).json()).seconds, 1.75);
    const output = join(root, "final.mp4");
    await writeFile(output, Buffer.from(await (await resumed.get(path + "/video")).arrayBuffer()));
    assert.equal(colors(output), "B".repeat(36) + "RRGGGG");
  } finally {
    await resumed.close();
  }
});

test("配乐按源文件选段，裁剪后的对白区间自动降低音量，静音对白不触发",async t=>{
  const {root}=await fixture(t);
  const key="D"+"d".repeat(64);
  const clips=edit(clip("S01",0,36),clip("S02",0,12));
  const materials={music:"bed.wav",[key]:"line.wav"};
  ffmpeg("-f","lavfi","-i","anoisesrc=seed=22:d=2:r=48000:a=0.25","-af","adelay=500:all=1",join(root,"bed.wav"));
  ffmpeg("-f","lavfi","-i","anullsrc=r=48000:cl=mono","-t","1",join(root,"line.wav"));
  const render=(patch={})=>produceVideo({script:input.script},{projectDir:root,workDir:join(root,"cache"),materials,
    timeline:{...clips,dialogue:[{slot:"S01",key,offsetFrames:12,clip:{trimStartMs:200,trimEndMs:200,fadeInMs:0,fadeOutMs:0}}],
      mix:{originalPercent:100,dialoguePercent:100,musicStartMs:500,musicEndMs:2000,duckPercent:25,...patch}}});
  const decode=film=>ffmpeg("-i",film.output,"-map","0:a:0","-ac","1","-ar","48000","-f","s16le","-");
  const level=(pcm,at)=>{
    let sum=0;
    for(let i=0;i<4800;i++)sum+=Math.abs(pcm.readInt16LE(2*(Math.round(at*48000)+i)));
    return sum/4800;
  };
  const pcm=decode(await render());
  const base=level(pcm,0.2);
  assert.ok(base>1000);
  assert.ok(level(pcm,0.7)>base*0.19&&level(pcm,0.7)<base*0.32);
  assert.ok(level(pcm,1.2)>base*0.8);
  assert.ok(level(pcm,1.7)<10);
  assert.ok(level(decode(await render({dialoguePercent:0})),0.7)>base*0.8);
  for(const patch of [{musicEndMs:500},{musicEndMs:3000},{musicStartMs:-1},{musicStartMs:0.2},{duckPercent:120}])
    await assert.rejects(render(patch),/配乐|音量/);
});


test("原声字幕逐句复核时码、文字和音轨，不混入对白字幕",async()=>{
  const {plan}=await inspectScript(input,"plan");
  const clips=edit(clip("S01",0,24),clip("S02",0,24));
  const first={start:0,end:650,text:"你好。"};
  const last={start:1000,end:2000,text:"谢谢。"};
  const check=(originalCaptions,extra={})=>applyTimeline(plan,{...clips,...extra,originalCaptions});
  const cut=check([first,last]);
  assert.deepEqual(cut.timeline.originalCaptions,[first,last]);
  assert.throws(()=>dialogueSources(cut.plan,cut.timeline,{}),{kind:"input"});
  assert.deepEqual(dialogueSources(cut.plan,cut.timeline,{audio:"original.wav"}),[]);
  for(const value of [[],null,[last,first],[first,first],[{...first,text:" "}],[{...first,start:0.5}],
    [{...first,end:0}],[{...last,end:2001}],[{...first,style:"bold"}],[{...first,text:"字".repeat(22000)}]])
    assert.throws(()=>check(value),{kind:"input"});
  assert.throws(()=>check([first],{dialogue:[{slot:"S01",key:"D"+"b".repeat(64),offsetFrames:0,caption:"第二条"}]}),{kind:"input"});
});


test("配乐在成片指定时刻起播，淡入淡出按裁后长度与片尾对齐",async t=>{
  const {root}=await fixture(t);
  ffmpeg("-f","lavfi","-i","anoisesrc=seed=32:d=3:r=48000:a=0.3",join(root,"bed.wav"));
  const render=(patch={})=>produceVideo({script:input.script},{projectDir:root,workDir:join(root,"cache"),
    materials:{music:"bed.wav"},timeline:{...edit(clip("S01",0,36),clip("S02",0,12)),
      mix:{originalPercent:100,dialoguePercent:100,musicStartMs:100,musicOffsetMs:500,musicFadeInMs:500,musicFadeOutMs:500,...patch}}});
  const level=(pcm,ms)=>{
    let sum=0;
    for(let i=ms*48;i<(ms+50)*48;i++)sum+=Math.abs(pcm.readInt16LE(2*i));
    return sum/2400;
  };
  for(const [patch,end] of [[{},2000],[{musicEndMs:1300},1700],[{musicStartMs:1800},1700]]){
    const film=await render(patch);
    const pcm=ffmpeg("-i",film.output,"-map","0:a:0","-ac","1","-ar","48000","-f","s16le","-");
    const full=level(pcm,1080);
    assert.ok(full>1000&&level(pcm,300)<10,JSON.stringify({patch,full,early:level(pcm,300)}));
    for(const point of [575,end-125])assert.ok(level(pcm,point)>full*0.12&&level(pcm,point)<full*0.3);
    if(end<2000)assert.ok(level(pcm,1800)<10);
  }
  for(const patch of [{musicOffsetMs:2000},{musicFadeInMs:-1},{musicFadeOutMs:1.5},{musicStartMs:2200},{musicOffsetMs:1001}])
    await assert.rejects(render(patch),/配乐/);
});

test("自定义字幕仅在确认区间写入画面，位置和颜色随样式改变，默认保留软字幕",async t=>{
  const {root}=await fixture(t);
  ffmpeg("-f","lavfi","-i","anullsrc=r=48000:cl=mono","-t","1",join(root,"line.wav"));
  const key="D"+"e".repeat(64);
  const clips=edit(clip("S01",0,36),clip("S02",0,12));
  const dialogue=[{slot:"S01",offsetFrames:12,key,caption:"新闻 LIVE"}];
  const top={position:"top",size:"large",color:"gold"};
  const render=style=>produceVideo({script:input.script,shots:{S01:{file:"blue.png"},S02:{file:"blue.png"}}},{projectDir:root,workDir:join(root,"cache"),
    materials:{[key]:"line.wav"},
    timeline:{...clips,dialogue,...(style&&{captionStyle:style})}});
  const picture=(film,at)=>ffmpeg("-ss",String(at),"-i",film.output,"-frames:v","1","-vf","scale=640:360","-f","rawvideo","-pix_fmt","rgb24","-");
  const gold=(film,at,half)=>{
    const pixels=picture(film,at);
    let count=0,left=640,right=0;
    for(let i=half*pixels.length*2/3;i<(half*2+1)*pixels.length/3;i+=3){
      if(pixels[i]<=200||pixels[i+1]<=155||pixels[i+2]>=145)continue;
      const x=i/3%640;
      left=Math.min(left,x);
      right=Math.max(right,x);
      count++;
    }
    if(count)assert.ok(Math.abs((left+right)/2-320)<12,JSON.stringify({left,right}));
    return count;
  };
  const plain=await render();
  assert.equal(gold(plain,0.75,0),0);
  const styled=await render(top);
  assert.deepEqual(styled.progress.filter(item=>!item.reused).map(item=>item.step),["film"]);
  const large=gold(styled,0.75,0);
  const small=gold(await render({...top,size:"small"}),0.75,0);
  assert.ok(large>small&&small>10);
  assert.equal(gold(styled,0.75,1),0);
  assert.equal(gold(styled,0.25,0),0);
  assert.equal(gold(styled,1.75,0),0);
  const bottom=await render({...top,position:"bottom"});
  assert.ok(gold(bottom,0.75,1)>10);
  const focus={...top,color:"white",motion:"fade",keyword:"LIVE"};
  const highlighted=await render(focus);
  const pixelsAt=at=>{
    const pixels=picture(highlighted,at);
    let count=0;
    for(let p=0;p<pixels.length/3;p+=3)
      if(pixels[p]>200&&pixels[p+1]>155&&pixels[p+2]<145)count++;
    return count;
  };
  assert.ok(pixelsAt(.85)>30);
  assert.equal(pixelsAt(.5),0);
  assert.equal(pixelsAt(1.46),0);
  assert.equal(pixelsAt(1.75),0);
  for(const patch of [{color:"red"},{position:"left"},{size:"-1"},{filter:"unsafe"},
    {motion:"roll"},{motion:"line",keyword:"absent"},{motion:"fade",keyword:"\n"},{keyword:"LIVE"}])
    await assert.rejects(render({...top,...patch}),/字幕|时间线/);
});


test("音量曲线、拆分停顿及逐字字幕按同一成片时钟输出",async t=>{
  const {root}=await fixture(t);
  const key="D"+"f".repeat(64);
  for(const [name,seconds] of [["track",2],["word",1]])
    ffmpeg("-f","lavfi","-i","anoisesrc=seed=42:d="+seconds+":r=48000:a=0.2",join(root,name+".wav"));
  const point=(atMs,percent)=>({atMs,percent});
  const parts=[{...point(0,100),gapMs:0},{...point(500,50),gapMs:250}];
  const line={slot:"S01",key,offsetFrames:0,caption:"出发",characterMs:[0,750],
    clip:{trimStartMs:0,trimEndMs:0,fadeInMs:0,fadeOutMs:0,parts}};
  const render=(mix,local=line)=>produceVideo({script:input.script,audio:"track.wav"},{projectDir:root,workDir:join(root,"cache"),
    materials:{audio:"track.wav",music:"track.wav",[key]:"word.wav"},
    timeline:{...edit(clip("S01",0,36),clip("S02",0,12)),dialogue:[local],
      mix:{originalPercent:100,dialoguePercent:100,...mix}}});
  const decode=film=>ffmpeg("-i",film.output,"-map","0:a:0","-ac","1","-ar","48000","-f","s16le","-");
  const level=(pcm,ms)=>{
    let sum=0;
    for(let i=ms*48;i<(ms+80)*48;i++)sum+=Math.abs(pcm.readInt16LE(2*i));
    return sum/3840;
  };
  const mute=[point(0,0)];
  const film=await render({keyframes:{original:mute,music:mute,dialogue:[point(0,100),point(1250,100)]}});
  const pcm=decode(film),base=level(pcm,100);
  assert.ok(base>1000&&level(pcm,550)<10&&level(pcm,1400)<10);
  assert.ok(level(pcm,840)>base*.4&&level(pcm,840)<base*.6);
  const srt=ffmpeg("-i",film.output,"-map","0:s","-f","srt","-").toString();
  assert.match(srt,/00:00:00,000 --> 00:00:00,750\s+出/);
  assert.match(srt,/00:00:00,750 --> 00:00:01,250\s+发/);
  const ramp=[point(0,0),point(1000,100),point(1500,100),point(2000,0)];
  for(const track of ["original","music"]){
    const samples=decode(await render({keyframes:{original:mute,music:mute,dialogue:mute,[track]:ramp},duckPercent:0}));
    const full=level(samples,1300);
    assert.ok(full>1000&&level(samples,0)<full*.1,JSON.stringify({track,full,start:level(samples,0),middle:level(samples,460),end:level(samples,1710)}));
    assert.ok(level(samples,460)>full*.4&&level(samples,460)<full*.6);
    assert.ok(level(samples,1710)>full*.4&&level(samples,1710)<full*.6);
  }
  const ducked=decode(await render({keyframes:{original:mute,music:[point(0,100)]},duckPercent:0},
    {...line,clip:{...line.clip,parts:[parts[0],{...parts[1],percent:0}]}}));
  assert.ok(level(ducked,560)>1000&&level(ducked,900)>1000);
  for(const keyframes of [{}, {fake:mute}, {music:[...mute,...mute]}, {dialogue:[point(2001,0)]}, {music:[point(0,-1)]}])
    await assert.rejects(render({keyframes}),/音量|音轨|字段/);
  await assert.rejects(render({}, {...line,characterMs:[0,1250]}),/时码/);
  await assert.rejects(render({}, {...line,clip:{...line.clip,parts:[parts[0],{...parts[1],atMs:1000}]}}),/拆分点/);
  await assert.rejects(render({}, {...line,clip:{...line.clip,parts:[parts[0],{...parts[1],gapMs:800}]}}),/超出镜头/);
});


test("aligned character intervals reject overlap, missing starts and ends outside the decoded source",async t=>{
  const {root}=await fixture(t);
  const key="D"+"8".repeat(64);
  ffmpeg("-f","lavfi","-i","anullsrc=d=1:r=48000",join(root,"cue.wav"));
  const base={slot:"S01",key,offsetFrames:0,caption:"你好",characterMs:[110,510],characterEndMs:[310,960]};
  const render=line=>produceVideo({script:input.script},{projectDir:root,workDir:join(root,"cache"),
    materials:{[key]:"cue.wav"},timeline:{...edit(clip("S01",0,36),clip("S02",0,12)),dialogue:[line]}});
  for(const invalid of [{characterMs:undefined},{characterEndMs:[511,600]},{characterEndMs:[300]},
      {characterEndMs:[110,710]},{characterEndMs:[300,1001]},{characterMs:[-2,500]},{characterEndMs:[300,"900"]}])
    await assert.rejects(render({...base,...invalid}),/字幕|时码/);
  const film=await render(base);
  const srt=ffmpeg("-i",film.output,"-map","0:s","-f","srt","-").toString();
  assert.match(srt,/00:00:00,110 --> 00:00:00,310\s+你/);
  assert.match(srt,/00:00:00,510 --> 00:00:00,960\s+好/);
});

test("streamed gain curves release producers on bad input or cancellation without intermediate files",async t=>{
  const {renderMix}=await import("../src/encoder.ts");
  const {readdir}=await import("node:fs/promises");
  const {root}=await fixture(t);
  const path=join(root,"curve-source.wav");
  ffmpeg("-f","lavfi","-i","anullsrc=d=1:r=48000",path);
  const track={path,demuxer:"wav"};
  const points=[{atMs:0,percent:20},{atMs:600000,percent:100}];
  const mix={originalPercent:30,dialoguePercent:50,musicPercent:60,
    keyframes:{original:points,dialogue:points,music:points}};
  const sources={original:track,dialogue:{...track},music:{...track},musicSamples:48000,mix};
  const run=(signal,original)=>renderMix({root,temp:root,signal},14400,{...sources,original},join(root,"canceled.m4a"));
  await assert.rejects(run(undefined,{...track,path:join(root,"missing.wav")}),/混合/);
  const controller=new AbortController();
  const pending=run(controller.signal,track);
  controller.abort(new Error("stopped by user"));
  await assert.rejects(pending,/stopped by user/);
  assert.ok((await readdir(root)).every(name=>!name.endsWith(".f32")));
});

test("独立片段只读对应区间，按真实解码样本校验原件末尾、裁剪、拆分与单段音量",()=>{
  const cut={range:{fromMs:500},trimStartMs:25,trimEndMs:50,fadeInMs:10,fadeOutMs:20,
    parts:[{atMs:0,gapMs:0,percent:35}]};
  const length=48006;
  const count=425*48+6;
  assert.deepEqual(checkedSegments(length,cut,count),{count,ranges:[{from:525*48,start:0,end:count,percent:35}]});
  assert.throws(()=>checkedSegments(length,cut,count-1),/超出镜头/);
  for(const invalid of [{range:{fromMs:500,toMs:1001}},{range:{fromMs:500,toMs:575}},
    {parts:[...cut.parts,{atMs:510,gapMs:0,percent:100}]},{fadeOutMs:416}])
    assert.throws(()=>checkedSegments(length,{...cut,...invalid},length),{kind:"input"});
});

test("动效字幕中的换行和特殊文字不能增加事件或注入样式",()=>{
  const output=styledTrack([{start:1250,end:1850,text:"{\\pos(1,2)}\nDialogue: 0, ALERT\\N"}],
    {position:"bottom",size:"medium",color:"white",motion:"fade",keyword:"ALERT"});
  assert.equal(output.split("\n").filter(s=>s.startsWith("Dialogue:")).length,1);
  assert.ok(output.includes("0:00:01.25,0:00:01.85"));
  assert.ok(output.includes("{\\fad(180,180)}"));
  assert.ok(!output.includes("{\\pos")&&!output.includes("\\N"));
});
