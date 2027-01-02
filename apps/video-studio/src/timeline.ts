import { ProductionError, type Plan, type Shot } from "./director.ts";
import { audioFrames } from "./encoder.ts";
import { readLayers, type VideoLayer } from "./video-layers.ts";

type Clip = Pick<Shot, "sourceVideo" | "keepAudio"> & { slot: string; inFrame: number; outFrame: number };
export type AudioPoint={atMs:number;percent:number};
export type GainTrack="original"|"dialogue"|"music";
export type DialogueClip = {range?:{fromMs:number;toMs?:number};parts?:(AudioPoint & {gapMs:number})[];trimStartMs:number; trimEndMs:number; fadeInMs:number; fadeOutMs:number};
type Dialogue = {slot:string; key:string; offsetFrames:number; characterMs?:number[]; characterEndMs?:number[]; caption?:string; clip?:DialogueClip};
export type Mix = {keyframes?:Partial<Record<GainTrack,AudioPoint[]>>;originalPercent:number; dialoguePercent:number; musicPercent?:number; musicStartMs?:number; musicEndMs?:number; musicOffsetMs?:number; musicFadeInMs?:number; musicFadeOutMs?:number; duckPercent?:number};
export type CaptionStyle={motion?:"line"|"fade";keyword?:string;position:"top"|"bottom";size:"small"|"medium"|"large";color:"white"|"gold"|"mint"};
export type Transition={color:"black"|"white";frames:number};
export type Timeline = { captionStyle?:CaptionStyle; version: 1; fps: number; clips: Clip[]; layers?:VideoLayer[]; dialogue?:Dialogue[]; originalCaptions?:{start:number;end:number;text:string}[]; mix?:Mix; transition?:Transition };
export const isDialogueKey=(key:unknown):key is string=>typeof key==="string" && /^D[a-f0-9]{64}$/.test(key);

function fields(value: unknown, names: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !names.includes(key)))
    throw new ProductionError("请核对时间线字段。");
  return value as Record<string, unknown>;
}

function readPoints(value:unknown,untilMs:number,kind:"curve"|"parts") {
  const parts=kind==="parts";
  if(!Array.isArray(value)||!value.length)
    throw new ProductionError("请核对音量关键帧或拆分片段列表。");
  let last=-1;
  return value.map((entry,index)=>{
    const {atMs,percent,gapMs}=fields(entry,parts?["atMs","percent","gapMs"]:["atMs","percent"]);
    if(typeof atMs!=="number"||!Number.isSafeInteger(atMs)||atMs<=last||atMs>untilMs||
        typeof percent!=="number"||!Number.isFinite(percent)||percent<0||percent>100)
      throw new ProductionError("音轨时间或片段音量无效。");
    last=atMs;
    if(!parts)return {atMs,percent};
    if(typeof gapMs!=="number"||!Number.isSafeInteger(gapMs)||gapMs<0||!Number.isSafeInteger(gapMs*48)||
        index===0&&(gapMs!==0||atMs!==0))throw new ProductionError("请核对片段停顿或初始位置。");
    return {atMs,percent,gapMs};
  });
}

function readCurves(value:unknown,untilMs:number) {
  if(value===undefined)return;
  const entries=Object.entries(fields(value,["original","dialogue","music"]));
  if(!entries.length)throw new ProductionError("请指定关键帧音轨。");
  return Object.fromEntries(entries.map(([track,points])=>[track,readPoints(points,untilMs,"curve")]));
}

function readMix(value:unknown,untilMs:number):Mix {
  const {keyframes,originalPercent,dialoguePercent,musicPercent,musicStartMs,musicEndMs,musicOffsetMs,musicFadeInMs,musicFadeOutMs,duckPercent}=
    fields(value,["keyframes","originalPercent","dialoguePercent","musicPercent","musicStartMs","musicEndMs","musicOffsetMs","musicFadeInMs","musicFadeOutMs","duckPercent"]);
  const valid=(p:unknown):p is number=>typeof p==="number" && Number.isFinite(p) && p>=0 && p<=100;
  const point=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0&&Number.isSafeInteger(n*48);
  if ((musicStartMs!==undefined&&!point(musicStartMs))||(musicEndMs!==undefined&&!point(musicEndMs))||
      (musicEndMs!==undefined&&musicEndMs<=(musicStartMs??0))) throw new ProductionError("请核对配乐入点和出点。");
  if ((musicOffsetMs!==undefined&&!point(musicOffsetMs))||(musicFadeInMs!==undefined&&!point(musicFadeInMs))||
      (musicFadeOutMs!==undefined&&!point(musicFadeOutMs))) throw new ProductionError("配乐位置与淡变必须是非负整数毫秒。");
  if ((duckPercent!==undefined&&!valid(duckPercent))||!valid(originalPercent) || !valid(dialoguePercent) || (musicPercent!==undefined&&!valid(musicPercent)))
    throw new ProductionError("请核对混音的各轨音量。");
  const curves=readCurves(keyframes,untilMs);
  return {originalPercent,dialoguePercent,...(curves&&{keyframes:curves}),...(musicOffsetMs!==undefined&&{musicOffsetMs}),
    ...(musicFadeInMs!==undefined&&{musicFadeInMs}),...(musicFadeOutMs!==undefined&&{musicFadeOutMs}),...(musicPercent!==undefined&&{musicPercent}),...(musicStartMs!==undefined&&{musicStartMs}),
    ...(musicEndMs!==undefined&&{musicEndMs}),...(duckPercent!==undefined&&{duckPercent})};
}

function readClip(value:unknown):DialogueClip {
  const names=["trimStartMs","trimEndMs","fadeInMs","fadeOutMs"];
  const clip=fields(value,[...names,"parts","range"]);
  if(clip.range!==undefined){
    const {fromMs,toMs}=fields(clip.range,["fromMs","toMs"]);
    if(typeof fromMs!=="number"||!Number.isSafeInteger(fromMs)||fromMs<0||
      toMs!==undefined&&(typeof toMs!=="number"||!Number.isSafeInteger(toMs)||toMs<=fromMs))
      throw new ProductionError("请核对独立片段的原录音区间。");
  }
  if (names.some(name=>typeof clip[name]!=="number" || !Number.isSafeInteger(clip[name]) || clip[name]<0))
    throw new ProductionError("对白裁剪及淡变参数必须是非负整数毫秒。");
  if(clip.parts!==undefined){
    const parts=readPoints(clip.parts,Number.MAX_SAFE_INTEGER,"parts");
    if(!clip.range&&parts.length<2)throw new ProductionError("请核对拆分片段列表。");
  }
  return clip as DialogueClip;
}

const segmenter=new Intl.Segmenter("zh",{granularity:"grapheme"});
export function visibleUnits(text:string) {
  return Array.from(segmenter.segment(text),item=>item.segment).filter(s=>s.trim());
}

function dialogueCues(value:unknown,plan:Plan,mix?:Mix):Dialogue[] {
  if (!Array.isArray(value) || !value.length || (plan.audio && !mix))
    throw new ProductionError("请单独提交逐镜对白，不可同时指定全片原声。");
  const shots=new Map(plan.shots.map(shot=>[shot.id,shot.frames]));
  const seen=new Set<string>();
  const cues=value.map(item=>{
    const {slot,key,offsetFrames,caption,clip,characterMs,characterEndMs}=fields(item,["slot","key","offsetFrames","caption","clip","characterMs","characterEndMs"]);
    if (caption!==undefined && (typeof caption!=="string" || !caption.trim() ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(caption)))
      throw new ProductionError("请检查逐镜字幕的文字。");
    if (typeof slot!=="string" || !isDialogueKey(key) || seen.has(key) ||
        typeof offsetFrames!=="number" || !Number.isSafeInteger(offsetFrames) ||
        offsetFrames<0 || offsetFrames>=(shots.get(slot)??0))
      throw new ProductionError("对白镜号、起始帧或录音标识无效。");
    // The tx3g sample starts with a 16-bit UTF-8 byte count.
    if (caption!==undefined && Buffer.byteLength(caption)>0xffff)
      throw new ProductionError("单句字幕超过 MP4 文本轨容量，请缩短后再确认。");
    if(characterEndMs!==undefined&&(!Array.isArray(characterMs)||!Array.isArray(characterEndMs)||
        characterEndMs.length!==characterMs.length||characterEndMs.some((end,i)=>!Number.isSafeInteger(end)||
          end<=characterMs[i]||i+1<characterMs.length&&end>characterMs[i+1])))
      throw new ProductionError("逐字字幕的起止时码不匹配。");
    if(characterMs!==undefined&&(!caption||!Array.isArray(characterMs)||characterEndMs===undefined&&characterMs[0]!==0||
        characterMs.length!==visibleUnits(caption).length||
        characterMs.some((n,i)=>!Number.isSafeInteger(n)||n<0||i>0&&n<=characterMs[i-1])))
      throw new ProductionError("请逐字核对字幕文字和时码。");
    seen.add(key);
    return {slot,key,offsetFrames,...(characterMs&&{characterMs}),...(characterEndMs&&{characterEndMs}),...(clip!==undefined && {clip:readClip(clip)}),...(caption!==undefined && {caption})};
  });
  if (cues.some(cue=>cue.caption!==undefined) && cues.some(cue=>cue.caption===undefined))
    throw new ProductionError("请完整提交所有对白的字幕。");
  return cues;
}

// Recompute absolute positions on confirmation and queue recovery. A line
// must end before the next line in its shot, even if another shot is silent.
export function dialogueSources(plan:Plan,timeline?:Timeline,materials:Record<string,string>={}) {
  const cameraSound=plan.shots.some(shot=>shot.keepAudio);
  if (cameraSound && (plan.audio || materials.audio))
    throw new ProductionError("原片同期声和全片原声只能选择一种。");
  if (cameraSound && timeline?.dialogue && !timeline.mix)
    throw new ProductionError("同时使用原片同期声和对白时请先启用混音。");
  if (timeline?.originalCaptions&&!materials.audio&&!plan.audio) throw new ProductionError("原声字幕需要已确认的原声。");
  if (materials.music && !timeline?.mix) throw new ProductionError("背景音乐需要混音时间线。");
  if (!materials.music&&(timeline?.mix?.musicStartMs!==undefined||timeline?.mix?.musicEndMs!==undefined||
      timeline?.mix?.musicOffsetMs!==undefined||timeline?.mix?.musicFadeInMs!==undefined||timeline?.mix?.musicFadeOutMs!==undefined||
      timeline?.mix?.duckPercent!==undefined)) throw new ProductionError("配乐剪辑需要已确认的背景音乐。");
  const remaining=new Set(Object.keys(materials).filter(isDialogueKey));
  const shots=new Map(plan.shots.map(shot=>[shot.id,shot]));
  const lines=(timeline?.dialogue??[]).map(({slot,key,offsetFrames,caption,clip,characterMs,characterEndMs})=>{
    const shot=shots.get(slot);
    if (!shot || !remaining.delete(key) || !materials[key]?.endsWith(".wav") || (!timeline?.mix && (materials.audio || plan.audio)))
      throw new ProductionError("请核对逐镜对白和已确认的录音清单。");
    return {file:materials[key],...(characterMs&&{characterMs}),...(characterEndMs&&{characterEndMs}),...(clip && {clip}),...(caption!==undefined && {caption}),startFrame:shot.startFrame+offsetFrames,frames:shot.frames-offsetFrames};
  }).sort((a,b)=>a.startFrame-b.startFrame);
  if (remaining.size) throw new ProductionError("录音清单中有未定位的对白。");
  for (const [index,line] of lines.entries()) {
    const next=lines[index+1];
    if (next) line.frames=Math.min(line.frames,next.startFrame-line.startFrame);
    if (line.frames<=0) throw new ProductionError("多句对白的起点重复。");
  }
  return lines;
}

// Re-check the same bounds when accepting a cut and when resuming a queued job.
// The original slot stays attached to its text, source file and progress entry.
function originalCues(value:unknown,plan:Plan) {
  if (!Array.isArray(value)||!value.length) throw new ProductionError("请核对原声字幕。");
  const until=Math.round(plan.frames*1000/plan.fps);
  let previous=0;
  return value.map(item=>{
    const {start,end,text}=fields(item,["start","end","text"]);
    if (typeof start!=="number"||typeof end!=="number"||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||
        start<previous||end<=start||end>until||typeof text!=="string"||!text.trim()||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cs}]/u.test(text)||Buffer.byteLength(text)>0xffff)
      throw new ProductionError("请核对原声字幕的起止时间和文字。");
    previous=end;
    return {start,end,text};
  });
}

function readCaptionStyle(value:unknown):CaptionStyle {
  const {position,size,color,motion,keyword}=fields(value,["position","size","color","motion","keyword"]);
  if(motion!==undefined&&motion!=="line"&&motion!=="fade")throw new ProductionError("请核对动态字幕方式。");
  if(keyword!==undefined&&(!motion||typeof keyword!=="string"||!keyword.trim()||/[\p{Cc}\p{Cs}]/u.test(keyword)))
    throw new ProductionError("请核对字幕高亮词。");
  if ((position!=="top"&&position!=="bottom")||(size!=="small"&&size!=="medium"&&size!=="large")||
      (color!=="white"&&color!=="gold"&&color!=="mint")) throw new ProductionError("请核对字幕字号、颜色和位置。");
  return {position,size,color,...(motion&&{motion}),...(keyword&&{keyword})};
}

function readCut(clip: unknown, remaining: Map<string, Shot>): Clip {
  const { slot, inFrame, outFrame, sourceVideo, keepAudio } =
    fields(clip, ["slot", "inFrame", "outFrame", "sourceVideo", "keepAudio"]);
  if (typeof slot !== "string" || !remaining.has(slot))
    throw new ProductionError("时间线中的镜头不存在或重复。");
  if ((sourceVideo !== undefined && sourceVideo !== true) ||
      (keepAudio !== undefined && (keepAudio !== true || !sourceVideo)))
    throw new ProductionError(slot + " 的原片选段或同期声选项无效。");
  if (typeof inFrame !== "number" || !Number.isSafeInteger(inFrame) || inFrame < 0 ||
      typeof outFrame !== "number" || !Number.isSafeInteger(outFrame) || inFrame >= outFrame)
    throw new ProductionError(slot + " 的入帧和出帧应为非负整数，且至少保留一帧。");
  if (!sourceVideo && outFrame > remaining.get(slot)!.frames)
    throw new ProductionError(slot + " 的入帧和出帧必须在原镜头内，且至少保留一帧。");
  return { slot, inFrame, outFrame, ...(sourceVideo && { sourceVideo }), ...(keepAudio && { keepAudio }) };
}

function applyTransition(shots:Shot[],value:unknown):Transition {
  const {color,frames}=fields(value,["color","frames"]);
  if((color!=="black"&&color!=="white")||typeof frames!=="number"||!Number.isSafeInteger(frames)||frames<2)
    throw new ProductionError("请选择淡黑或淡白，转场总帧数须为不小于 2 的整数。");
  if(shots.length<2)throw new ProductionError("电影转场至少需要两个镜头。");
  const out=Math.floor(frames/2);
  shots.forEach((shot,index)=>{
    const incoming=index>0?frames-out:0;
    const outgoing=index<shots.length-1?out:0;
    if(shot.frames<=incoming+outgoing)
      throw new ProductionError(shot.id+" 的转场需至少保留一帧完整画面，请缩短转场或关闭。");
    shot.fade={color,incoming,outgoing};
  });
  return {color,frames};
}

export function applyTimeline(original: Plan, value: unknown): { plan: Plan; timeline: Timeline } {
  const { version, fps, clips, layers, dialogue, mix, originalCaptions, captionStyle, transition } =
    fields(value, ["version", "fps", "clips","layers","dialogue","mix","originalCaptions","captionStyle","transition"]);
  if (version !== 1 || fps !== original.fps) throw new ProductionError("时间线版本或帧率与分镜不符。");
  if (!Array.isArray(clips) || clips.length !== original.shots.length)
    throw new ProductionError("时间线应包含全部镜头，每镜一次。");
  if (original.narration || original.shots.some(shot => shot.models))
    throw new ProductionError("时间线剪辑仅支持已有素材和文字画面。");
  const remaining = new Map(original.shots.map(shot => [shot.id, shot]));
  const timeline: Timeline = { version, fps, clips: [] };
  let frames = 0;
  const shots = clips.map((value: unknown) => {
    const clip = readCut(value, remaining);
    const { slot, inFrame, outFrame, ...options } = clip;
    const shot = remaining.get(slot)!;
    remaining.delete(slot);
    timeline.clips.push(clip);
    const startFrame = frames;
    frames += outFrame - inFrame;
    if (!Number.isSafeInteger(frames) || !Number.isSafeInteger(audioFrames(Math.max(frames, outFrame))))
      throw new ProductionError(slot + " 的剪辑超出可精确表示的音频采样范围。");
    const trim = clip.sourceVideo ? { inFrame } :
      outFrame === shot.frames && inFrame === 0 ? undefined : { inFrame, sourceFrames: shot.frames };
    return { ...shot, ...options, startFrame, frames: outFrame - inFrame, trim };
  });
  const plan={...original,shots,frames};
  if (layers !== undefined) timeline.layers = readLayers(layers, plan);
  if (transition !== undefined) timeline.transition = applyTransition(shots, transition);
  if (mix!==undefined) timeline.mix=readMix(mix,Math.round(frames*1000/plan.fps));
  if (dialogue!==undefined) timeline.dialogue=dialogueCues(dialogue,plan,timeline.mix);
  if (originalCaptions!==undefined) {
    if (timeline.dialogue?.some(line=>line.caption!==undefined)) throw new ProductionError("请选择一种字幕来源。");
    timeline.originalCaptions=originalCues(originalCaptions,plan);
  }
  if (captionStyle!==undefined) {
    if (!timeline.originalCaptions&&!timeline.dialogue?.some(line=>line.caption!==undefined))
      throw new ProductionError("应用样式前请先确认字幕内容。");
    timeline.captionStyle=readCaptionStyle(captionStyle);
    const {keyword}=timeline.captionStyle;
    if(keyword&&!timeline.originalCaptions?.some(c=>c.text.includes(keyword))&&
        !timeline.dialogue?.some(line=>line.caption?.includes(keyword)))throw new ProductionError("字幕中没有指定的高亮词。");
  }
  return {plan,timeline};
}
