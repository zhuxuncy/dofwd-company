import test from "node:test";
import assert from "node:assert/strict";
import { planVideo, ProductionError } from "../src/service.ts";

test("单段分句，多行按行拆分，覆盖逐镜时长且时间码连续", async () => {
  const plan = await planVideo({script: "起风了。帆船出发！", shots: {S01:{seconds:1.25}}});
  assert.equal(plan.modelCalls, 0);
  assert.deepEqual(plan.shots.map(s => [s.id, s.text, s.startFrame, s.frames]), [
    ["S01","起风了。",0,30], ["S02","帆船出发！",30,48],
  ]);
  assert.equal(plan.frames, 78);
  const lines = await planVideo({script:"甲。乙。\r\n  \n丙。"});
  assert.deepEqual(lines.shots.map(s=>s.text), ["甲。乙。","丙。"]);
});

test("拒绝空输入、无效时长、未知模型配置和无对应镜头的设置", async () => {
  for (const bad of [
    null, {script:" \t"}, {script:"a\u0002b"}, {script:"a", format:"???"},
    {script:"a", shots:{S02:{seconds:2}}}, {script:"a", shots:{S01:{seconds:0}}},
    {script:"a", shots:{S01:{seconds:Infinity}}}, {script:"a", models:{music:"x"}},
    {script:"a",shots:{S01:{file:"local.mp4", models:{video:"v"}}}},
    {script:"a",models:{image:" "}}, {script:"a",director:"unbound"},
  ]) await assert.rejects(planVideo(bad), ProductionError);
});

test("平台默认、项目替换、镜头显式停用和原片直用", async () => {
  const {shots} = await planVideo({
    script:"甲\n乙\n丙", models:{video:"project"},
    shots:{S02:{models:{image:null,video:"override"}}, S03:{file:"fixture.png"}},
  }, {defaults:{image:"base", video:"default"}});
  assert.deepEqual(shots.map(s => s.models), [
    {image:"base",video:"project"},{image:null,video:"override"},undefined,
  ]);
});

test("导演只接收原稿，允许合并连续行，保留素材与用户指定时长", async () => {
  const plan=await planVideo({
    director:"synthetic", script:"甲\n乙\n丙", audio:"private.wav",
    shots:{S01:{seconds:1.5, file:"private.png"}},
  },{director:{model:"synthetic", async suggest(request) {
    assert.equal(request.modelId,"synthetic");
    assert.deepEqual(request.data, {lines:["甲","乙","丙"]});
    request.data.lines[0]="不得改变原稿";
    return {cuts:[{through:2,seconds:3},{through:3,seconds:2}]};
  }}});
  assert.equal(plan.modelCalls,1);
  assert.deepEqual(plan.shots.map(s=>[s.text,s.frames]),[["甲\n乙",36],["丙",48]]);
  assert.equal(plan.shots[0].file,"private.png");
});

test("模型无法跳过结尾、重排原稿、指定文件或修改授权", async () => {
  const a={through:1, seconds:1}, b={through:2, seconds:1};
  for (const reply of [
    {}, {cuts:[]}, {cuts:[a]}, {cuts:[b,a]}, {cuts:[a,a,b]},
    {cuts:[{...b,file:"bad"}]}, {cuts:[b],allowRemote:true}, {cuts:[{...b, seconds:-1}]},
  ]) await assert.rejects(planVideo({script:"甲\n乙",director:"test"},
    {director:{model:"test",suggest:async()=>reply}}), ProductionError);
});

test("未授权不调用，超时不重试也不回显上游数据，撤回后丢弃回复", async () => {
  let calls=0;
  const director={model:"allowed",async suggest(){ calls++; throw new Error("secret"); }};
  await assert.rejects(planVideo({script:"a",director:"other"},{director}),{kind:"permission"});
  assert.equal(calls,0);
  const input={script:"a",director:"allowed"};
  await assert.rejects(planVideo(input,{director}), e => e.kind==="model" && !e.message.includes("secret"));
  assert.equal(calls,1);
  const controller=new AbortController();
  director.suggest=async()=>{controller.abort(); return {cuts:[{through:1,seconds:1}]};};
  await assert.rejects(planVideo(input,{director,signal:controller.signal}),{name:"AbortError"});
});

test("资料库镜头沿用视频模型时长，标记不进入字幕或后续提示", async () => {
  const plan = await planVideo({script: "【6s】 开场\n【5s】海面。推近。\n最后。"});
  assert.deepEqual(plan.shots.map(s=>[s.text,s.startFrame,s.frames]), [
    ["开场",0,144],["海面。推近。",144,120],["最后。",264,48]
  ]);
  assert.equal((await planVideo({script:"【6s】一。二。"})).shots.length,1);
  await assert.rejects(planVideo({script:"【6s】 "}),ProductionError);
});
