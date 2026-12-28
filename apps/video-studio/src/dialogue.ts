import { styledTrack } from "./caption-effects.ts";
import { open, stat, writeFile } from "node:fs/promises";
import { artifact, snapshot, type Artifact, type Workspace } from "./artifacts.ts";
import { ProductionError, type Plan } from "./director.ts";
import { checkedSegments, audioFrames, command, pcmRate } from "./encoder.ts";
import { placePcm, timestamp } from "./speech.ts";
import { visibleUnits, dialogueSources, type DialogueClip, type Timeline } from "./timeline.ts";

// Materialize edits without rewriting, duplicating or uploading the source
// WAV. The verified shot length bounds both the inserted silence and output.
async function* segmentedPcm(source:Artifact,clip:DialogueClip,segments:ReturnType<typeof checkedSegments>) {
  const fd=await open(source.path,"r");
  const attack=clip.fadeInMs*48,release=clip.fadeOutMs*48;
  let cursor=0;
  try {
    for(const {from,start,end,percent} of segments.ranges){
      while(cursor<start){
        const count=Math.min(start-cursor,pcmRate);
        yield Buffer.alloc(count*2);
        cursor+=count;
      }
      while(cursor<end){
        const count=Math.min(end-cursor,pcmRate);
        const data=Buffer.allocUnsafe(count*2);
        const {bytesRead}=await fd.read(data,0,data.length,2*(from+cursor-start));
        if(bytesRead!==data.length)throw new ProductionError("拆分对白时录音长度变化。");
        for(let i=0;i<count;i++){
          const time=cursor+i;
          const fade=time<attack?time/attack:time>segments.count-release?(segments.count-time)/release:1;
          data.writeInt16LE(Math.round(data.readInt16LE(2*i)*percent/100*fade),2*i);
        }
        yield data;
        cursor+=count;
      }
    }
  } finally {await fd.close();}
}

// Trim after resampling so each millisecond is exactly 48 samples. Derive
// the end and fade positions from the checked PCM, never a client duration.
async function editRecording(work:Workspace,source:Artifact,clip:DialogueClip) {
  const {size}=await stat(source.path);
  const samples=(ms:number)=>ms*pcmRate/1000;
  const start=samples(clip.trimStartMs);
  const end=size/2-samples(clip.trimEndMs);
  const fadeIn=samples(clip.fadeInMs);
  const fadeOut=samples(clip.fadeOutMs);
  if (size%2 || start>=end || fadeIn+fadeOut>end-start)
    throw new ProductionError("对白裁剪后无可播放内容或淡入淡出重叠。");
  const filters=[`atrim=start_sample=${start}:end_sample=${end}`,"asetpts=PTS-STARTPTS"];
  if (fadeIn) filters.push(`afade=t=in:ss=0:ns=${fadeIn}`);
  if (fadeOut) filters.push(`afade=t=out:ss=${end-start-fadeOut}:ns=${fadeOut}`);
  const edited=await artifact(work,["dialogue-cut",source.sha256,pcmRate,clip],".pcm",async out=>{
    await command(work,"ffmpeg",["-v","error","-nostdin","-xerror","-protocol_whitelist","file",
      "-f","s16le","-ar",String(pcmRate),"-ac","1","-i",source.path,"-af",filters.join(","),"-f","s16le",out],
      "裁剪逐镜对白");
  });
  if ((await stat(edited.path)).size!==(end-start)*2) throw new ProductionError("裁剪后的对白时长不符。");
  return edited;
}
function vttCue(start:number,end:number,caption:string) {
  // One WebVTT packet per line avoids SRT demuxer line splitting. The
  // SubRip decoder preserves literal braces. Break only formatting tokens
  // with an invisible word joiner so they cannot style or hide the line.
  const text=caption.split(/[\r\n]+/u).map(part=>part.trim()).filter(Boolean).join(" ")
    .replace(/<(?=[\x21-\x7e])/gu,"<\u2060").replace(/\{(?=\\|[a-z]:)/giu,"{\u2060")
    .replace(/\\(?=[nh])/giu,"\\\u2060");
  const time=(ms:number)=>timestamp(ms,1000).replace(",",".");
  return [time(start)+" --> "+time(end),text,""].join("\n");
}

export function originalSubtitles(cues:NonNullable<Timeline["originalCaptions"]>,style?:Timeline["captionStyle"]) {
  if(style?.motion)return styledTrack(cues,style);
  return "WEBVTT\n\n"+cues.map(({start,end,text})=>vttCue(start,end,text)).join("\n");
}

export async function dialogueTrack(work:Workspace,plan:Plan,options:{
  projectDir:string;timeline?:Timeline;materials?:Record<string,string>
}) {
  const lines=dialogueSources(plan,options.timeline,options.materials);
  if (!lines.length) return;
  const clips:(Artifact & {startFrame:number})[]=[];
  const spans:{start:number;end:number}[]=[];
  const captions:string[]=[];
  const style=options.timeline?.captionStyle;
  const phrases:{start:number;end:number;text:string}[]=[];
  for (const [index,line] of lines.entries()) {
    const source=await snapshot(options.projectDir,work.temp,line.file,"audio",index);
    const decoded=await artifact(work,["dialogue-pcm",source.sha256,pcmRate],".pcm",async out=>{
      await command(work,"ffmpeg",["-v","error","-nostdin","-xerror","-protocol_whitelist","file",
        "-f","wav","-i",source.path,"-map","0:a:0","-vn","-ar",String(pcmRate),"-ac","1","-f","s16le",out],
        "解码逐镜对白");
    });
    const sourceSize=(await stat(decoded.path)).size;
    const segments=checkedSegments(sourceSize/2,line.clip,audioFrames(line.frames));
    const cut=line.clip;
    const clip=cut&&(cut.parts||cut.range)?await artifact(work,["dialogue-parts",decoded.sha256,pcmRate,cut],".pcm",out=>
      writeFile(out,segmentedPcm(decoded,cut,segments),{signal:work.signal})):
      cut?await editRecording(work,decoded,cut):decoded;
    const {size}=await stat(clip.path);
    if (!size || size%2 || size/2>audioFrames(line.frames))
      throw new ProductionError("对白录音无效、重叠或超出镜头，请重新核对时间线。");
    clips.push({...clip,startFrame:line.startFrame});
    const at=audioFrames(line.startFrame);
    for(const range of segments.ranges)if(range.percent>0)spans.push({start:at+range.start,end:at+range.end});
    if (line.caption!==undefined) {
      const start=Math.round(audioFrames(line.startFrame)*1000/pcmRate);
      const end=Math.max(start+1,Math.round((audioFrames(line.startFrame)+size/2)*1000/pcmRate));
      const times=line.characterMs;
      if(times&&(start+times.at(-1)!>=end||start+(line.characterEndMs?.at(-1)??0)>end))
        throw new ProductionError("逐字时码超出对白。");
      if(style?.motion)phrases.push({start:start+(times?.[0]??0),end:start+(line.characterEndMs?.at(-1)??end-start),text:line.caption});
      else if(!times)captions.push(vttCue(start,end,line.caption));
      else {
        visibleUnits(line.caption).forEach((unit,i)=>{
          const until=line.characterEndMs?.[i]??times[i+1]??(end-start);
          captions.push(vttCue(start+times[i],start+until,unit));
        });
      }
    }
  }
  const vtt=captions.length?"WEBVTT\n\n"+captions.join("\n"):undefined;
  const track=style?.motion&&phrases.length?styledTrack(phrases,style):vtt;
  return {clips,spans,captions:track,key:["dialogue",...clips.map(clip=>[clip.sha256,clip.startFrame])]};
}

export function layDialogue(work:Workspace,plan:Plan,track:NonNullable<Awaited<ReturnType<typeof dialogueTrack>>>) {
  return placePcm(work,plan.frames,track.clips);
}
