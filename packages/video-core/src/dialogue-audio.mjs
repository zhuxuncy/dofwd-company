// Source length never changes. Only playback, captions and overlap checks use
// the retained portion. Transcription and file identity still use the full WAV.
export const originalClip=Object.freeze({trimStartMs:0,trimEndMs:0,fadeInMs:0,fadeOutMs:0});

// Range endpoints are absolute in the source WAV. Trims move inward from
// those endpoints, so resetting a separated piece cannot reveal its sibling.
export function retainedRange(durationSeconds,clip) {
  return {from:(clip?.range?.fromMs??0)+(clip?.trimStartMs??0),
    to:(clip?.range?.toMs??waveDurationMs(durationSeconds))-(clip?.trimEndMs??0)};
}

export function playbackSeconds({durationSeconds,clip}) {
  const pauses=clip?.parts?.reduce((sum,p)=>sum+p.gapMs,0)??0;
  if(!clip)return durationSeconds;
  const {from,to}=retainedRange(durationSeconds,clip);
  return (to-from+pauses)/1000;
}

export function clipProblem(durationSeconds,clip) {
  if(!clip||typeof clip!=='object'||Array.isArray(clip)||
    Object.keys(clip).some(key=>key!=='parts'&&key!=='range'&&!Object.hasOwn(originalClip,key))||
    Object.keys(originalClip).some(key=>!Number.isSafeInteger(clip[key])||clip[key]<0))
    return '裁剪和淡入淡出请填写非负整数毫秒。';
  const {range}=clip;
  if(range!==undefined&&(!range||typeof range!=='object'||Array.isArray(range)||
    Object.keys(range).some(key=>key!=='fromMs'&&key!=='toMs')||
    !Number.isSafeInteger(range.fromMs)||range.fromMs<0||
    range.toMs!==undefined&&(!Number.isSafeInteger(range.toMs)||range.toMs>waveDurationMs(durationSeconds))))
    return '独立片段的原录音区间无效。';
  const retained=retainedRange(durationSeconds,clip);
  if(retained.to<=retained.from)return '裁剪后须保留可播放的对白。';
  const splitError=partsProblem(durationSeconds,clip);
  if(splitError)return splitError;
  const remaining=playbackSeconds({durationSeconds,clip});
  if(!Number.isFinite(remaining)||remaining<=1e-9)return '裁剪后须保留可播放的对白。';
  if(clip.fadeInMs+clip.fadeOutMs>remaining*1000+1e-9)return '淡入和淡出总时长超过裁后对白。';
  return '';
}

// Same in-memory binary preview budget as the file viewer.
export const maxBinaryPreviewBytes=20*1024*1024;
export const sampleRateCeiling=48000;
const invalid=()=>{throw Error('无效的 PCM WAV 录音。');};

// Parse only the PCM16 layout accepted by the gateway. Skip metadata, never
// count the RIFF header or incomplete frames as sound.
export function pcmLayout(bytes) {
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16=i=>data.getUint16(i,true);
  const u32=i=>data.getUint32(i,true);
  const tag=i=>String.fromCharCode(...bytes.subarray(i,i+4));
  if(bytes.length<46||tag(0)!=='RIFF'||tag(8)!=='WAVE'||u32(4)+8!==bytes.length)invalid();
  let rate=0,stride=0,start=0,frames=0;
  for(let i=12;i<bytes.length;){
    if(i+8>bytes.length)invalid();
    const name=tag(i),length=u32(i+4),at=i+8;
    i=at+length+length%2;
    if(i>bytes.length)invalid();
    if(name==='fmt '&&!rate){
      if(length!==16&&!(length===18&&u16(at+16)===0))invalid();
      rate=u32(at+4);
      stride=u16(at+12);
      if(u16(at)!==1||![1,2].includes(u16(at+2))||u16(at+14)!==16||
        !rate||rate>sampleRateCeiling||stride!==u16(at+2)*2||u32(at+8)!==rate*stride)invalid();
    } else if(name==='data'&&rate&&!frames&&length&&length%stride===0){
      start=at;
      frames=length/stride;
    } else if(name!=='JUNK'&&name!=='LIST')invalid();
  }
  if(!frames)invalid();
  return {rate,stride,start,frames};
}

// Milliseconds name half-open intervals in the original recording. Let
// the final millisecond include a partial tail without reading past EOF.
export function waveDurationMs(durationSeconds) {
  const ms=durationSeconds*1000;
  // Binary rounding on e.g. 2.007 s must not move the final grip past
  // the window. Preserve real partial milliseconds down to the last sample.
  return Math.abs(ms-Math.round(ms))<1e-9?Math.round(ms):ms;
}

export function validWaveRange(range,durationSeconds) {
  return !!range&&typeof range==='object'&&!Array.isArray(range)&&Object.keys(range).length===2&&
    Number.isSafeInteger(range.startMs)&&Number.isSafeInteger(range.endMs)&&
    range.startMs>=0&&range.endMs>range.startMs&&range.endMs<=Math.ceil(waveDurationMs(durationSeconds));
}

// Re-bin the requested samples. Zooming into a quiet interval must not
// magnify unrelated peaks from the full recording.
export function waveformPeaks(bytes,range) {
  const {stride,start,frames,rate}=pcmLayout(bytes);
  if(range!==undefined&&!validWaveRange(range,frames/rate))throw Error('波形区间超出原录音。');
  const first=range?Math.ceil(range.startMs*rate/1000):0;
  const last=range?Math.min(frames,Math.ceil(range.endMs*rate/1000)):frames;
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const peaks=Array(100).fill(0);
  for(let frame=first;frame<last;frame++){
    const bin=Math.floor((frame-first)*peaks.length/(last-first));
    const at=start+stride*frame;
    const peak=Math.max(Math.abs(data.getInt16(at,true)),stride===4?Math.abs(data.getInt16(at+2,true)):0);
    peaks[bin]=Math.max(peaks[bin],peak);
  }
  return peaks.map(level=>Math.round(100*level/32768));
}

// Source in/out and the film clock are independent. Use the earliest end
// for a fade, including a cut at the end of the film.
export function musicWindow(mix,filmMs,sourceMs=Infinity) {
  const {musicStartMs:start=0,musicEndMs:end,musicOffsetMs:offset=0,musicFadeInMs:fadeIn=0,musicFadeOutMs:fadeOut=0}=mix;
  const duration=Math.min(end??Infinity,sourceMs,start+filmMs-offset)-start;
  let problem;
  if(![start,end??0,offset,fadeIn,fadeOut].every(n=>n>=0&&Number.isSafeInteger(n*48)&&Number.isInteger(n))||
      end!==undefined&&end<=start)problem='请使用非负整数毫秒，配乐出点须晚于入点。';
  else if(start>=sourceMs||end!==undefined&&end>sourceMs+1e-6)problem='配乐入点或出点超出源文件时长，请重新选择区间。';
  else if(offset>=filmMs)problem='配乐起点必须在片尾之前。';
  else if(fadeIn+fadeOut>duration+1e-6)problem='淡入与淡出总时长不能超过配乐可播放区间。';
  return {start,offset,duration,fadeIn,fadeOut,problem};
}

export function musicGain(window,filmMs) {
  const {offset,duration,fadeIn,fadeOut}=window;
  const elapsed=filmMs-offset;
  if(elapsed<0||elapsed>=duration||window.problem)return 0;
  return Math.min(1,fadeIn?elapsed/fadeIn:1,fadeOut?(duration-elapsed)/fadeOut:1);
}


// Frame snapping preserves turn order. A fractional last sample occupies
// its entire frame, so adjacent anchors always round away from the speech.
export function dialogueAnchors(files,lengths,fps) {
  const byShot=new Map();
  for(const file of files){
    const slot=file.dialogue.slot;
    if(!byShot.has(slot))byShot.set(slot,[]);
    byShot.get(slot).push(file);
  }
  const result=new Map();
  const frames=file=>Math.ceil(playbackSeconds(file.dialogue)*fps-1e-9);
  for(const [slot,lines] of byShot){
    lines.sort((a,b)=>a.dialogue.offsetFrames-b.dialogue.offsetFrames);
    lines.forEach((file,i)=>{
      const previous=lines[i-1],next=lines[i+1];
      const first=previous?previous.dialogue.offsetFrames+frames(previous):0;
      const last=(next?next.dialogue.offsetFrames:lengths.get(slot))-frames(file);
      if(first>last||!Number.isSafeInteger(last))return;
      result.set(file.slot,{[previous?'previous':'shotStart']:first,[next?'next':'shotEnd']:last});
    });
  }
  return result;
}

export function musicAnchor(startFrame,fps) {
  return Math.round(startFrame*1000/fps);
}


// Positions are on the film clock. The curve scales the track fader,
// keeping a deliberate mute intact. Outside the points hold the nearest value.
export const gainTracks=Object.freeze(['original','dialogue','music']);
export function gainProblem(curves,untilMs) {
  if(curves===undefined)return '';
  if(!curves||typeof curves!=='object'||Array.isArray(curves)||
    Object.keys(curves).some(track=>!gainTracks.includes(track)))return '请核对音量关键帧的音轨。';
  for(const points of Object.values(curves)){
    if(!Array.isArray(points))return '请提供音量关键帧列表。';
    let last=-1;
    for(const point of points){
      if(!point||typeof point!=='object'||Array.isArray(point)||Object.keys(point).length!==2||
        !Number.isSafeInteger(point.atMs)||point.atMs<=last||point.atMs>untilMs||
        !Number.isFinite(point.percent)||point.percent<0||point.percent>100)
        return '关键帧请按成片毫秒从小到大排列，时间不能重复或越界，音量须为 0 至 100%。';
      last=point.atMs;
    }
  }
  return '';
}

export function gainAt(points,ms) {
  if(!points?.length)return 1;
  let low=0,high=points.length;
  while(low<high){
    const mid=Math.floor((low+high)/2);
    if(points[mid].atMs<=ms)low=mid+1;
    else high=mid;
  }
  const a=points[low-1],b=points[low];
  if(!a||!b)return (a??b).percent/100;
  return (a.percent+(b.percent-a.percent)*(ms-a.atMs)/(b.atMs-a.atMs))/100;
}

// The first part starts at the retained head. Later cuts use original
// recording milliseconds, so an outer trim cannot silently shift a cut.
export function partsProblem(durationSeconds,clip) {
  const parts=clip.parts;
  if(parts===undefined)return '';
  if(!Array.isArray(parts)||parts.length<(clip.range?1:2))return '请核对拆分后的片段列表。';
  const {from,to:end}=retainedRange(durationSeconds,clip);
  let last=from;
  let gap=0;
  for(const [index,p] of parts.entries()){
    if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==3||
      !Number.isSafeInteger(p.atMs)||!Number.isSafeInteger(p.gapMs)||p.gapMs<0||
      !Number.isFinite(p.percent)||p.percent<0||p.percent>100||
      (index===0?p.atMs!==0||p.gapMs!==0:p.atMs<=last||p.atMs>=end))
      return '拆分点须在保留区间内依次递增，停顿为非负整数毫秒，音量须为 0 至 100%。';
    if(index)last=p.atMs;
    gap+=p.gapMs;
  }
  return Number.isSafeInteger(gap*48)?'':'请缩短片段间的停顿。';
}

export function partRanges(durationSeconds,clip) {
  const parts=clip?.parts??[{atMs:0,gapMs:0,percent:100}];
  const {from:head,to:tail}=retainedRange(durationSeconds,clip);
  let pause=0;
  return parts.map(({atMs,gapMs,percent},index)=>{
    const from=index?atMs:head;
    const to=parts[index+1]?.atMs??tail;
    pause+=gapMs;
    return {from,to,percent,start:from-head+pause,end:to-head+pause};
  });
}

export function layoutDialogue(files,lengths,fps,layout) {
  if(!layout||typeof layout!=='object'||Array.isArray(layout)||Object.keys(layout).length!==3||
     !['start','end'].includes(layout.align)||![layout.gapFrames,layout.paddingFrames].every(n=>Number.isSafeInteger(n)&&n>=0))
    return {problem:'请选择编排方向，句间和镜头留白须为非负整数帧。'};
  if(!files.length)return {problem:'请先采用逐镜对白。'};
  const offsets=new Map();
  const cursor=new Map();
  const head=layout.align==='start';
  const ordered=[...files].sort((a,b)=>a.dialogue.offsetFrames-b.dialogue.offsetFrames);
  if(!head)ordered.reverse();
  for(const {slot:key,dialogue:line} of ordered){
    const length=lengths.get(line.slot);
    const frames=Math.ceil(playbackSeconds(line)*fps-1e-9);
    const used=cursor.get(line.slot)??layout.paddingFrames;
    if(!length||used+frames>length)return {problem:'有镜头放不下全部对白，请减少留白或缩短录音。',slot:line.slot};
    offsets.set(key,head?used:length-used-frames);
    cursor.set(line.slot,used+frames+layout.gapFrames);
  }
  return {offsets};
}

// Use the visible order, including head trims and reorders. The first
// selected line anchors the move. Every other line keeps its film offset.
export function shiftDialogue(files,shots,fps,move,mode='move') {
  const invalid={problem:'请核对已采用的对白、目标镜头和非负整数起点帧。'};
  if(!move||typeof move!=='object'||Array.isArray(move)||Object.keys(move).some(key=>!['keys','targetSlot','offsetFrames','snap'].includes(key))||
     move.snap!==undefined&&typeof move.snap!=='boolean')return invalid;
  const {keys,targetSlot,offsetFrames}=move;
  if(!Array.isArray(keys)||!keys.length||!Number.isSafeInteger(offsetFrames)||offsetFrames<0)return invalid;
  const selected=new Set(keys);
  const bySlot=new Map(shots.map(shot=>[shot.slot,shot]));
  const target=bySlot.get(targetSlot);
  if(selected.size!==keys.length||!target||offsetFrames>=target.end-target.start)return invalid;
  const lines=files.filter(f=>selected.has(f.slot)).map(({slot,dialogue})=>({
    key:slot,slot:dialogue.slot,frame:bySlot.get(dialogue.slot)?.start+dialogue.offsetFrames,
    frames:Math.ceil(playbackSeconds(dialogue)*fps-1e-9),
  })).sort((a,b)=>a.frame-b.frame);
  if(lines.length!==selected.size||lines.some(l=>!Number.isSafeInteger(l.frame)))return invalid;
  const anchor=move.snap?groupAnchor(files,target,lines,mode==='copy'?new Set():selected,fps,offsetFrames):offsetFrames;
  const delta=target.start+anchor-lines[0].frame;
  const positions=[];
  let index=0;
  for(const {key,slot,frame,frames} of lines){
    const next=frame+delta;
    while(index<shots.length&&shots[index].end<=next)index++;
    const shot=shots[index];
    if(!shot||next<shot.start||next+frames>shot.end)
      return {problem:'移动后有对白跨越镜头边界，请换一个起点。'};
    positions.push({key,slot,targetSlot:shot.slot,offsetFrames:next-shot.start});
  }
  return {positions};
}

// Align the first start or last end to a cut or a neighbouring line.
// For a copy the source is still occupying its place in the target shot.
function groupAnchor(files,target,lines,selected,fps,offset) {
  const span=lines.at(-1).frame+lines.at(-1).frames-lines[0].frame;
  const length=target.end-target.start;
  const candidates=[0,length-span];
  for(const {slot:key,dialogue} of files){
    if(selected.has(key)||dialogue.slot!==target.slot)continue;
    const end=dialogue.offsetFrames+Math.ceil(playbackSeconds(dialogue)*fps-1e-9);
    candidates.push(end,dialogue.offsetFrames-span);
  }
  return candidates.filter(frame=>frame>=0&&frame<length).reduce((best,frame)=>
    Math.abs(frame-offset)<Math.abs(best-offset)?frame:best);
}

// Only change the tail of speaking shots. Never stretch the source video,
// move a head trim, or remove a silent shot to satisfy the requested pause.
export function fitDialogue(files,shots,clips,options) {
  const {fps,tailFrames}=options;
  if(!Number.isSafeInteger(tailFrames)||tailFrames<0)return {problem:'句尾留白须为非负整数帧。'};
  if(!files.length)return {problem:'请先采用逐镜对白。'};
  const ends=new Map();
  for(const {dialogue:line} of files){
    const end=line.offsetFrames+Math.ceil(playbackSeconds(line)*fps-1e-9);
    ends.set(line.slot,Math.max(end,ends.get(line.slot)??0));
  }
  const byId=new Map(shots.map(s=>[s.id,s]));
  const result=[];
  for(const clip of clips){
    const shot=byId.get(clip.shotId);
    const end=ends.get(shot.slot);
    if(end===undefined){result.push(clip);continue;}
    const outFrame=clip.inFrame+end+tailFrames;
    if(outFrame>shot.frames)return {problem:'句尾留白超出原镜头，请减少留白或调整对白。',slot:shot.slot};
    result.push({...clip,outFrame});
  }
  if(!options.allowUnchanged&&result.every((clip,i)=>clip.outFrame===clips[i].outFrame))return {problem:'镜头已符合当前对白时长。'};
  return {clips:result};
}
