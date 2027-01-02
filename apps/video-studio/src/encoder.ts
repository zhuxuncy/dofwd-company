import { execFile, spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import type { Writable } from "node:stream";
import { link, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { card } from "./card.ts";
import { dimensions, fps, ProductionError, type Plan, type Shot } from "./director.ts";
import { fitCanvas, layerGraph } from "./layer-filters.ts";
import type { AudioPoint, GainTrack, CaptionStyle, DialogueClip, Mix } from "./timeline.ts";
import type { Artifact, Media, Workspace } from "./artifacts.ts";
import type { BoundLayer } from "./video-layers.ts";

const run = promisify(execFile);
export const pcmRate = 48000;
export const audioFrames = (frames: number) => frames * (pcmRate / fps);
const flags = ["-hide_banner", "-v", "error", "-nostdin", "-xerror"];
export const mediaInput = (asset: Pick<Media, "path" | "demuxer">) =>
  ["-protocol_whitelist", "file", "-f", asset.demuxer, "-i", asset.path];

export async function command(work: Workspace, bin: "ffmpeg" | "ffprobe", args: string[], stage: string) {
  work.signal?.throwIfAborted();
  try {
    const { stdout } = await run(bin, args, { signal: work.signal, cwd: work.temp });
    return stdout;
  } catch (error) {
    work.signal?.throwIfAborted();
    const message = (error as NodeJS.ErrnoException).code === "ENOENT"
      ? `请安装 ${bin} 并检查 PATH。` : `${stage}失败，请核对素材与编码器。`;
    throw new ProductionError(message, "render");
  }
}

type Stream = { codec_type: string; codec_name: string; nb_frames?: string;
  width?: number; height?: number; duration?: string; sample_rate?: string; start_time?: string };

export async function streams(work: Workspace, input: string[], label: string): Promise<Stream[]> {
  const json = await command(work, "ffprobe", ["-v", "error", "-of", "json", "-show_entries",
    "stream=codec_type,codec_name,nb_frames,width,height,duration,sample_rate,start_time", ...input], label);
  try {
    const data = JSON.parse(json);
    if (Array.isArray(data.streams) && data.streams.every((s: Stream) => s && typeof s.codec_type === "string"))
      return data.streams;
  } catch { /* Report only the stage, never tool output or file paths. */ }
  throw new ProductionError(label + "未返回有效媒体信息。", "render");
}

function validatePicture(info: Stream[], size: readonly number[], frames: number, label: string) {
  const video = info.find(s => s.codec_type === "video");
  if (video?.codec_name !== "h264" || Number(video.nb_frames) !== frames ||
    video.width !== size[0] || video.height !== size[1] ||
    !(Math.abs(Number(video.duration) - frames / fps) < 1 / fps))
    throw new ProductionError(label + "画面时长或尺寸不符，请检查片段长度。", "render");
}

export async function checkGenerated(work: Workspace, source: Pick<Media, "path" | "demuxer">,
  shot: Shot, label: string) {
  const input = mediaInput(source);
  const info = await streams(work, input, label);
  const picture = info.find(s => s.codec_type === "video");
  if (!picture || (source.demuxer === "mov" && !(Number(picture.duration) * fps >= shot.frames - 0.001)))
    throw new ProductionError(label + " 未返回足够长的有效画面。", "model");
  await command(work, "ffmpeg", [...flags, ...input, "-map", "0:v:0", "-f", "null", "-"], label + " 解码");
}

export async function renderShot(work: Workspace, plan: Plan, shot: Shot & { overlays?: BoundLayer[] }, media: Media | undefined, output: string) {
  const [w, h] = dimensions[plan.format];
  const isCard = !media;
  if (!media) {
    const path = join(work.temp, shot.id + ".png");
    await writeFile(path, card(shot.text, w, h));
    media = { path, demuxer: "png_pipe", sha256: "" };
  }
  const filters = fitCanvas(dimensions[plan.format]);
  if (media.demuxer === "mov") {
    // Index the normalized frames, including for variable-rate footage, before scaling.
    const trim = shot.trim ? [`trim=start_frame=${shot.trim.inFrame}:end_frame=${shot.trim.inFrame + shot.frames}`,
      "setpts=PTS-STARTPTS"] : [];
    filters.unshift("setpts=PTS-STARTPTS", `fps=${fps}`, ...trim);
  } else {
    const zoom = isCard ? `1.04-0.04*(on+${shot.trim?.inFrame ?? 0})/${shot.trim?.sourceFrames ?? shot.frames}` : "1";
    filters.push(`zoompan=z='${zoom}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=${shot.frames}:fps=${fps}:s=${w}x${h}`);
  }
  const fades: string[] = [];
  if (shot.fade) {
    const { color, incoming, outgoing } = shot.fade;
    if (incoming) fades.push(`fade=t=in:s=0:n=${incoming}:color=${color}`);
    if (outgoing) fades.push(`fade=t=out:s=${shot.frames - outgoing - 1}:n=${outgoing}:color=${color}`);
  }
  let picture = ["-map", "0:v:0", "-vf", [...filters, ...fades].join(",")];
  if (shot.overlays?.length) {
    // Keep long keyframe curves off the command line. The script contains
    // validated numbers and stream indices only, never user file names.
    const path = join(work.temp, shot.id + ".filters");
    await writeFile(path, layerGraph(dimensions[plan.format], filters, shot.overlays, fades));
    picture = [...shot.overlays.flatMap(entry => mediaInput(entry.media)),
      "-filter_complex_script", path, "-map", "[picture]"];
  }
  const stage = shot.id + " 画面制作";
  await command(work, "ffmpeg", [...flags, ...mediaInput(media), ...picture, "-an",
    // Re-state the output rate after setpts. Without it, the final sample of a trimmed MOV can get zero duration.
    "-r", String(fps), "-frames:v", String(shot.frames), "-c:v", "libx264", "-pix_fmt", "yuv420p",
    // Frame reordering gives a negative DTS after a one-frame cut in concat copy mode.
    "-bf", "0", "-preset", "veryfast", "-crf", "17", "-video_track_timescale", "24000", "-map_metadata", "-1", output], stage);
  validatePicture(await streams(work, [output], stage), [w, h], shot.frames, shot.id);
}

export class OriginalSoundTooLong extends ProductionError {
  readonly missingMs: number;
  constructor(missingMs: number) {
    super(`原声比画面长，请再补足 ${missingMs / 1000} 秒画面，避免截断原声。`);
    this.missingMs = missingMs;
  }
}

export async function soundDuration(work: Workspace, media: Pick<Media, "path" | "demuxer">) {
  const track = (await streams(work, mediaInput(media), "读取 audio")).find(s => s.codec_type === "audio");
  if (!track) throw new ProductionError("audio 中没有音轨。");
  const seconds = Number(track.duration);
  if (!Number.isSafeInteger(Math.round(seconds*pcmRate)) || seconds <= 0)
    throw new ProductionError("audio 缺少可核实的时长，请检查原声文件。");
  return seconds;
}

// All production cuts use 48 kHz after decoding, so a millisecond
// corresponds to 48 samples even when the input has a different rate.
export function checkedSegments(source:number,cut:DialogueClip|undefined,limit:number) {
  const end=cut?.range?.toMs===undefined?source:cut.range.toMs*48;
  const head=((cut?.range?.fromMs??0)+(cut?.trimStartMs??0))*48,tail=end-(cut?.trimEndMs??0)*48;
  if(end>source||head>=tail)throw new ProductionError("对白裁剪或片段区间超出原录音。");
  const parts=cut?.parts??[{atMs:0,gapMs:0,percent:100}];
  let count=0;
  const ranges=parts.map(({atMs,gapMs,percent},index)=>{
    const from=index?atMs*48:head;
    const to=index+1<parts.length?parts[index+1].atMs*48:tail;
    if(to<=from||to>tail)throw new ProductionError("对白裁剪后无可播放内容或拆分点越界。");
    const start=count+gapMs*48;
    count=start+to-from;
    return {from,start,end:count,percent};
  });
  if(!Number.isSafeInteger(count)||count>limit)throw new ProductionError("对白超出镜头或与下一句重叠，请调整起点。");
  if(cut&&48*(cut.fadeInMs+cut.fadeOutMs)>count)
    throw new ProductionError("对白裁剪后无可播放内容或淡入淡出重叠。");
  return {count,ranges};
}

export async function checkDialogueLength(work:Workspace,line:{frames:number;file:string;clip?:DialogueClip;characterMs?:number[];characterEndMs?:number[]}) {
  const seconds=await soundDuration(work,{path:line.file,demuxer:"wav"});
  const {count}=checkedSegments(Math.round(seconds*pcmRate),line.clip,audioFrames(line.frames));
  if(line.characterMs&&line.characterMs.at(-1)!>=Math.floor(count/48)||(line.characterEndMs?.at(-1)??0)>Math.floor(count/48))throw new ProductionError("逐字时码超出对白。");
}

export async function checkMusic(work:Workspace,media:Pick<Media,"path"|"demuxer">,frames:number,mix?:Mix) {
  const duration=await soundDuration(work,media);
  if ((mix?.musicStartMs??0)>=duration*1000 || (mix?.musicEndMs??0)>duration*1000+1e-6)
    throw new ProductionError("配乐入点或出点超出源文件时长，请重新选择区间。");
  const remaining=audioFrames(frames)-(mix?.musicOffsetMs??0)*48;
  const selected=(mix?.musicEndMs!==undefined?mix.musicEndMs*48:Math.round(duration*pcmRate))-(mix?.musicStartMs??0)*48;
  const samples=Math.min(remaining,selected);
  if (samples<=0||((mix?.musicFadeInMs??0)+(mix?.musicFadeOutMs??0))*48>samples)
    throw new ProductionError("配乐起点或淡变超出可播放区间。");
  return samples;
}

export async function checkOriginalSound(work: Workspace, frames: number, media: Pick<Media, "path" | "demuxer">) {
  const seconds=await soundDuration(work,media);
  const excessSamples = Math.round(seconds * pcmRate) - audioFrames(frames);
  if (seconds > frames / fps + 1 / pcmRate)
    throw new OriginalSoundTooLong(Math.ceil(excessSamples / (pcmRate / 1000)));
}

function soundInput(media?:Media) {
  return media?.demuxer === "s16le" ? ["-f", "s16le", "-ar", String(pcmRate), "-ac", String(media.channels ?? 1), "-i", media.path] :
    media ? mediaInput(media) : ["-f", "lavfi", "-i", `anullsrc=r=${pcmRate}:cl=stereo`];
}

const soundLength = (frames:number)=>`apad,atrim=end_sample=${audioFrames(frames)},asetpts=N/SR/TB`;

export async function renderSound(work: Workspace, frames: number, media: Media | undefined, output: string) {
  const input=soundInput(media);
  const filter = `aresample=${pcmRate},${soundLength(frames)}`;
  await command(work, "ffmpeg", [...flags, ...input, "-map", "0:a:0", "-vn", "-af", filter,
    "-c:a", "aac", "-b:a", "192k", "-map_metadata", "-1", output], "制作音轨");
}

type Span={start:number;end:number};

// Sample the piecewise-linear curve in one forward pass. The envelope
// stays in a bounded PCM stream, never in a generated filter expression.
function envelope(points:AudioPoint[]=[]){
  let i=0;
  return (sample:number)=>{
    while(i<points.length&&points[i].atMs*48<=sample)i++;
    const a=points[i-1],b=points[i];
    if(!a||!b)return (a??b)?.percent??100;
    return a.percent+(b.percent-a.percent)*(sample-a.atMs*48)/((b.atMs-a.atMs)*48);
  };
}

function* gainTrack(total:number,track:GainTrack,mix:Mix,spans:Span[]) {
  const gain=envelope(mix.keyframes?.[track]);
  const dialogue=envelope(mix.keyframes?.dialogue);
  let active=0;
  for(let from=0;from<total;from+=pcmRate){
    const block=Buffer.allocUnsafe(4*Math.min(total-from,pcmRate));
    for(let i=0;i<block.length/4;i++){
      const sample=from+i;
      while(active<spans.length&&sample>=spans[active].end)active++;
      const duck=track==="music"&&active<spans.length&&sample>=spans[active].start&&dialogue(sample)>0;
      block.writeFloatLE(gain(sample)/100*(duck?(mix.duckPercent??100)/100:1),i*4);
    }
    yield block;
  }
}

// A 10 minute, three-lane edit used 345,600,000 temporary bytes at
// 48 kHz. Feed one pipe per curve instead. Each producer follows FFmpeg's
// backpressure and is cancelled with the job, even for a partial source.
async function mixWithCurves(work:Workspace,args:string[],curves:Iterable<Buffer>[]) {
  work.signal?.throwIfAborted();
  const ffmpeg=spawn("ffmpeg",args,{cwd:work.temp,signal:work.signal,
    stdio:["ignore","ignore","ignore",...curves.map(()=>"pipe" as const)]});
  const stopped=new Promise<void>((resolve,reject)=>{
    ffmpeg.once("error",reject);
    ffmpeg.once("close",code=>code===0?resolve():reject(new Error("encode")));
  });
  const writers=curves.map(async (blocks,index)=>{
    try {
      await pipeline(blocks,ffmpeg.stdio[index+3] as Writable,{signal:work.signal});
    } catch(error) {
      // amultiply may terminate the gain stream when the shorter input
      // finishes. Only accept that case if the encoder itself succeeds.
      const code=(error as NodeJS.ErrnoException).code;
      if(code==="EPIPE"||code==="ERR_STREAM_PREMATURE_CLOSE"||code==="ECONNRESET")return;
      ffmpeg.kill();
      throw error;
    }
  });
  const [processResult,...results]=await Promise.allSettled([stopped,...writers]);
  work.signal?.throwIfAborted();
  if(processResult.status==="rejected"||results.some(r=>r.status==="rejected")){
    const missing=processResult.status==="rejected"&&processResult.reason?.code==="ENOENT";
    throw new ProductionError(missing?"请安装 ffmpeg 并检查 PATH。":"混合音轨失败，请核对素材与编码器。","render");
  }
}

function musicRange(mix:Mix,samples:number) {
  const start=(mix.musicStartMs??0)*48;
  const tail=(mix.musicFadeOutMs??0)*48;
  const filters=[`atrim=start_sample=${start}:end_sample=${start+samples}`,"asetpts=N/SR/TB"];
  if (mix.musicFadeInMs) filters.push(`afade=t=in:ss=0:ns=${mix.musicFadeInMs*48}`);
  if (tail) filters.push(`afade=t=out:ss=${samples-tail}:ns=${tail}`);
  // Apply the delay before multiplying by the full-film dialogue envelope.
  if (mix.musicOffsetMs) filters.push(`adelay=${mix.musicOffsetMs*48}S:all=1`);
  return filters.join(",");
}

// Input gains are validated percentages. Keep the original gain during pauses
// and prevent clipping when voices coincide with loud background sound.
export async function renderMix(work:Workspace,frames:number,
  sources:{original?:Media; dialogue?:Media; music?:Media; musicSamples?:number; spans?:Span[]; mix:Mix},output:string) {
  const {original,dialogue,music,mix}=sources;
  const tracks:{media:Media;gain:number;name:GainTrack}[]=[];
  if (original) tracks.push({name:"original",media:original,gain:mix.originalPercent});
  if (dialogue) tracks.push({name:"dialogue",media:dialogue,gain:mix.dialoguePercent});
  if (music) tracks.push({name:"music",media:music,gain:mix.musicPercent??100});
  if (!tracks.length) return renderSound(work,frames,undefined,output);
  const inputs=tracks.flatMap(({media})=>soundInput(media));
  const duck=music&&mix.dialoguePercent>0&&sources.spans?.length&&(mix.duckPercent??100)<100;
  const filters:string[]=[];
  const curves:Iterable<Buffer>[]=[];
  let index=tracks.length;
  for (const [i,{media,gain,name}] of tracks.entries()) {
    const trim=media===music?musicRange(mix,sources.musicSamples!):`atrim=end_sample=${audioFrames(frames)},asetpts=N/SR/TB`;
    const automate=mix.keyframes?.[name]||media===music&&duck;
    const target=automate?"track"+i:"a"+i;
    filters.push(`[${i}:a:0]aresample=${pcmRate}:ochl=stereo:clev=1,aformat=sample_fmts=fltp,${trim},volume=${gain/100}[${target}]`);
    if(!automate)continue;
    const path="pipe:"+(3+curves.length);
    const spans=media===music&&duck?sources.spans!:[];
    curves.push(gainTrack(audioFrames(frames),name,mix,spans));
    inputs.push("-f","f32le","-ar",String(pcmRate),"-ac","1","-i",path);
    filters.push(`[${index++}:a:0]pan=stereo|c0=c0|c1=c0[amount${i}]`,
      `[${target}][amount${i}]amultiply[a${i}]`);
  }
  const sum=tracks.length>1
    ? tracks.map((_,i)=>`[a${i}]`).join("")+`amix=inputs=${tracks.length}:normalize=0:duration=longest,alimiter=limit=1:level=false:latency=true,`
    : "[a0]";
  filters.push(sum+soundLength(frames)+"[mix]");
  const args=[...flags,...inputs,"-filter_complex",filters.join(";"),"-map","[mix]",
    "-c:a","aac","-b:a","192k","-map_metadata","-1",output];
  if(curves.length)return mixWithCurves(work,args,curves);
  await command(work,"ffmpeg",args,"混合原声与对白");
}

function styledCaptions(style:CaptionStyle) {
  if(style.motion)return ["-vf","ass=filename=captions.ass","-c:v","libx264","-pix_fmt","yuv420p","-bf","0","-c:a","copy"];
  const color={white:"FFFFFF",gold:"5BDCFF",mint:"C7F68F"}[style.color];
  const size={small:13,medium:17,large:22}[style.size];
  // force_style uses the SSA alignment values. Verify the rendered thirds
  // against the actual libass build in the timeline tests.
  const alignment=style.position==="top"?6:2;
  // Only validated style tokens enter this filter. The user text remains in
  // the WebVTT file, separate from filter syntax and command arguments.
  const settings=`Alignment=${alignment},MarginV=18,FontSize=${size},PrimaryColour=&H00${color},Outline=1.2,Shadow=0`;
  return ["-vf",`subtitles=filename=captions.vtt:force_style='${settings}'`,"-c:v","libx264","-pix_fmt","yuv420p","-bf","0","-c:a","copy"];
}

export async function assemble(work: Workspace, plan: Plan,
  assets: { video: Artifact[]; audio: Artifact; captions?: string; style?:CaptionStyle }, output: string) {
  // Only generated identifiers enter the concat file. Source paths never enter filter expressions.
  const entries: string[] = [];
  for (const [index, clip] of assets.video.entries()) {
    const name = plan.shots[index].id + ".mp4";
    await link(clip.path, join(work.temp, "clip-" + name));
    entries.push("file clip-" + name);
  }
  const list = join(work.temp, "cuts.txt");
  await writeFile(list, entries.join("\n") + "\n");
  const captions=join(work.temp,assets.style?.motion?"captions.ass":"captions.vtt");
  const soft=assets.captions&&!assets.style;
  if (assets.captions) await writeFile(captions,assets.captions);
  await command(work, "ffmpeg", [...flags, "-f", "concat", "-safe", "1", "-i", list, "-i", assets.audio.path,
    ...(soft?["-f","webvtt","-c:s","subrip","-i",captions]:[]),
    "-map", "0:v:0", "-map", "1:a:0", ...(soft?["-map","2:s:0"]:[]),
    ...(assets.style?styledCaptions(assets.style):["-c","copy"]),
    ...(soft?["-c:s","mov_text","-disposition:s:0","default"]:[]), "-movflags", "+faststart", output], "合成成片");
  const info = await streams(work, [output], "检查成片");
  validatePicture(info, dimensions[plan.format], plan.frames, "成片");
  if (soft && !info.some(s=>s.codec_type==="subtitle" && s.codec_name==="mov_text"))
    throw new ProductionError("成片未包含已确认的字幕。","render");
  const sound = info.find(s => s.codec_type === "audio");
  if (sound?.codec_name !== "aac" || Number(sound.sample_rate) !== pcmRate ||
    !(Math.abs(Number(sound.duration) - plan.frames / fps) < 1 / fps))
    throw new ProductionError("成片音轨时长或格式不符。", "render");
  await command(work, "ffmpeg", [...flags, "-i", output, "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"], "成片解码");
}
