import { shiftDialogue, fitDialogue, playbackSeconds, clipProblem, gainProblem, musicWindow } from './dialogue-audio.mjs';
import { retimeCaptions, validCaptionStyle, captionKeywordProblem } from './narration.mjs';

const fields=(obj,keys)=>!!obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length>0&&Object.keys(obj).every(key=>keys.includes(key));
const frame=value=>Number.isSafeInteger(value)&&value>=0;
const duration=(line,fps)=>Math.ceil(playbackSeconds(line)*fps-1e-9);
const templates={
  clean:{position:'bottom',size:'medium',color:'white'},
  headline:{position:'top',size:'large',color:'gold'},
  mint:{position:'bottom',size:'large',color:'mint'},
};

function segments(shots,clips){
  const slots=new Map(shots.map(s=>[s.id,s.slot]));
  let end=0;
  return clips.map(clip=>{
    const start=end;
    end+=clip.outFrame-clip.inFrame;
    return {slot:slots.get(clip.shotId),start,end};
  });
}

export function selectedKeys(lines,shots,fps,range){
  if(!fields(range,['fromFrame','toFrame'])||!frame(range.fromFrame)||!frame(range.toFrame)||
      range.fromFrame>=range.toFrame||range.toFrame>shots.at(-1)?.end)return;
  const starts=new Map(shots.map(s=>[s.slot,s.start]));
  return lines.filter(({dialogue})=>{
    const start=starts.get(dialogue.slot)+dialogue.offsetFrames;
    return start<range.toFrame&&start+duration(dialogue,fps)>range.fromFrame;
  }).map(f=>f.slot);
}

function duplicate(state,move,keyFor){
  const {lines,shots,fps}=state;
  const moved=shiftDialogue(lines,shots,fps,move,'copy');
  if(!moved.positions)return moved.problem;
  const byKey=new Map(lines.map(file=>[file.slot,file]));
  const captions=state.subtitles;
  for(const {key,targetSlot,offsetFrames} of moved.positions){
    const file=byKey.get(key);
    const slot=keyFor(key);
    if(byKey.has(slot))return '复制标识已存在，请重新读取当前稿。';
    const copy={...file,slot,dialogue:{...file.dialogue,slot:targetSlot,offsetFrames}};
    lines.push(copy);
    byKey.set(slot,copy);
    for(const field of ['corrections','characterMs','characterEndMs']){
      const map=captions?.[field];
      if(map?.[key]!==undefined)map[slot]=structuredClone(map[key]);
    }
  }
  state.report.copied=moved.positions.length;
}

function shorten(line,limitMs){
  const {clip}=line;
  if(!clip?.parts?.some(p=>p.gapMs>limitMs))return line;
  const parts=clip.parts.map(p=>({...p,gapMs:Math.min(p.gapMs,limitMs)}));
  return {...line,clip:{...clip,parts}};
}

// Cap only intentional part pauses and excess space between consecutive
// lines. Never remove samples based on an inferred gap in spoken content.
function paceLines(state,pace){
  const {lines,fps,report,subtitles}=state;
  const ends=new Map();
  const limit=pace?Math.floor(pace.maxGapFrames*1000/fps):0;
  const revised=[];
  for(const file of [...lines].sort((a,b)=>a.dialogue.offsetFrames-b.dialogue.offsetFrames)){
    const {dialogue:line,slot:key}=file;
    const last=ends.get(line.slot);
    if(last&&line.offsetFrames<last.before)return '对白重叠，请错开播放时间。';
    const before=line.offsetFrames+duration(line,fps);
    if(!pace){ends.set(line.slot,{before});continue;}
    const next=shorten(line,limit);
    if(next!==line){
      if(subtitles?.characterMs?.[key]&&!subtitles.characterEndMs?.[key])
        return '旧字幕只有字首，请先校对字尾再缩短段内停顿。';
      const error=clipProblem(line.durationSeconds,next.clip);
      if(error)return error;
      report.pauseMs+=Math.round((playbackSeconds(line)-playbackSeconds(next))*1000);
    }
    const gap=last?Math.min(pace.maxGapFrames,line.offsetFrames-last.before):0;
    const offsetFrames=last?last.after+gap:line.offsetFrames;
    if(last)report.gapFrames+=line.offsetFrames-last.before-gap;
    revised.push({...file,dialogue:{...next,offsetFrames}});
    ends.set(line.slot,{before,after:offsetFrames+duration(next,fps)});
  }
  if(!pace)return;
  const shifted=retimeCaptions(subtitles,lines,revised);
  if(shifted.problem)return shifted.problem;
  state.subtitles=shifted.subtitles;
  const byKey=new Map(revised.map(file=>[file.slot,file]));
  state.lines=lines.map(file=>byKey.get(file.slot));
}

function setTitles(state,titles){
  if(!fields(titles,['preset','motion','keyword'])||typeof titles.preset!=='string'||
      !Object.hasOwn(templates,titles.preset)||!['fade','line'].includes(titles.motion))
    return '请选择字幕模板和显示方式。';
  const style={...templates[titles.preset],motion:titles.motion,
    ...(titles.keyword!==undefined&&{keyword:titles.keyword})};
  if(!validCaptionStyle(style))return '请用单行非空文字指定高亮词。';
  const previous=state.subtitles;
  const count=previous?.original?.length??state.lines.length;
  if(!count)return '请先采用对白或编写原声字幕。';
  state.report.captionCount=count;
  state.subtitles={corrections:{},...previous,enabled:true,style};
  return captionKeywordProblem(state.subtitles,state.lines);
}

function checkPlan(input){
  if(!fields(input,['copy','pace','titles']))return '请核对时间线计划及参数。';
  const {pace}=input;
  if(Object.hasOwn(input,'pace')&&(!fields(pace,['maxGapFrames','tailFrames'])||
      !frame(pace.maxGapFrames)||pace.tailFrames!==undefined&&!frame(pace.tailFrames)))
    return '停顿上限和句尾留白须为非负整数帧。';
  if(Object.hasOwn(input,'copy')&&!input.copy||Object.hasOwn(input,'titles')&&!input.titles)
    return '请核对时间线计划及参数。';
}

function finalize(state,project,clips,input){
  const {lines,fps,subtitles,report}=state;
  if(input.pace?.tailFrames!==undefined){
    const result=fitDialogue(lines,project.plan.shots,clips,{fps,tailFrames:input.pace.tailFrames,allowUnchanged:true});
    if(!result.clips)return {problem:result.problem,slot:result.slot};
    clips=result.clips;
  }
  report.afterFrames=clips.reduce((sum,c)=>sum+c.outFrame-c.inFrame,0);
  const mix=project.audioSettings?.mix;
  const ms=report.afterFrames*1000/fps;
  if(subtitles?.enabled&&subtitles.original?.at(-1)?.end>Math.round(ms))
    return {problem:'原声字幕与当前时间线不匹配，请先调整或关闭字幕。'};
  const issue=gainProblem(mix?.keyframes,Math.round(ms))||(mix&&musicWindow(mix,ms).problem);
  if(issue)return {problem:issue};
  const files=[...project.files.filter(f=>!f.dialogue),...lines];
  const audioSettings=subtitles?{...project.audioSettings,subtitles}:project.audioSettings;
  return {files,clips,audioSettings,report};
}

// The platform supplies deterministic keys. The browser supplies temporary
// preview keys and submits only the intent with the current revision.
export function sequencePlan(project,input,keyFor){
  const problem=checkPlan(input);
  if(problem)return {problem};
  const {fps,shots}=project.plan;
  const clips=project.timeline?.clips??shots.map(s=>({shotId:s.id,inFrame:0,outFrame:s.frames}));
  const visible=segments(shots,clips);
  const lines=project.files.filter(f=>f.dialogue);
  if(lines.some(f=>f.unavailable))return {problem:'录音已变化，请重新核对。'};
  if(input.pace&&!lines.length)return {problem:'请先采用逐镜对白。'};
  const report={beforeFrames:visible.at(-1).end,afterFrames:0,copied:0,gapFrames:0,pauseMs:0,captionCount:0};
  const state={lines,shots:visible,fps,subtitles:structuredClone(project.audioSettings?.subtitles),report};
  const copy=input.copy&&duplicate(state,input.copy,keyFor);
  if(copy)return {problem:copy};
  const pace=paceLines(state,input.pace);
  if(pace)return {problem:pace};
  const titles=input.titles&&setTitles(state,input.titles);
  if(titles)return {problem:titles};
  return finalize(state,project,clips,input);
}
