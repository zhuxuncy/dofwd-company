import { clipProblem, originalClip, partRanges, retainedRange } from './dialogue-audio.mjs';
import { splitCaptionText } from './narration.mjs';

const fields=new Set(['slot','key','atMs','targetSlot','offsetFrames','afterCharacters','afterCaptionCharacters']);

function clipsAt(line,atMs) {
  const {durationSeconds,clip=originalClip}=line;
  const {from,to}=retainedRange(durationSeconds,clip);
  if(!Number.isSafeInteger(atMs)||atMs<=from||atMs>=to)
    return {problem:'请在保留的原录音区间内选择整数毫秒分界。'};
  const ranges=partRanges(durationSeconds,clip);
  const index=ranges.findLastIndex(p=>p.from<=atMs);
  const part=ranges[index];
  // An explicit new start replaces the pause at exactly this boundary.
  // All pauses strictly inside either piece stay attached to their audio.
  const rightStart=part.start+atMs-part.from;
  const leftEnd=part.from===atMs?ranges[index-1].end:rightStart;
  const leftParts=clip.parts?.filter(p=>p.atMs<atMs);
  const rightParts=clip.parts&&[{atMs:0,gapMs:0,percent:part.percent},...clip.parts.filter(p=>p.atMs>atMs)];
  const left={...clip,range:{fromMs:clip.range?.fromMs??0,toMs:atMs},trimEndMs:0,fadeOutMs:0,
    ...(leftParts&&{parts:leftParts})};
  const right={...clip,range:{fromMs:atMs,...(clip.range?.toMs!==undefined&&{toMs:clip.range.toMs})},
    trimStartMs:0,fadeInMs:0,...(rightParts&&{parts:rightParts})};
  const problem=clipProblem(durationSeconds,left)||clipProblem(durationSeconds,right);
  return problem?{problem}:{left,right,leftEnd,rightStart,replacedGapMs:rightStart-leftEnd};
}

function separateText(line,subtitles,input,cut) {
  const {key,afterCharacters,afterCaptionCharacters}=input;
  const corrected=subtitles?.corrections[key];
  const starts=subtitles?.characterMs?.[key];
  const ends=subtitles?.characterEndMs?.[key];
  const timed=starts?.findIndex(ms=>ms>=cut.rightStart);
  if(starts&&(timed<1||(ends?ends[timed-1]>cut.leftEnd:starts[timed]!==cut.rightStart)))
    return {problem:'分界切入逐字字幕，请选字间空白、下一字起点或先校对时码。'};
  if(afterCaptionCharacters!==undefined&&corrected===undefined)
    return {problem:'本句没有单独校对的字幕，请仅指定台词分界。'};
  const count=afterCharacters===undefined&&corrected===undefined?timed:afterCharacters;
  const script=splitCaptionText(line.text,count);
  if(!script)return {problem:'请指定前段台词字数，两段都需保留文字。'};
  const index=corrected===undefined?count:afterCaptionCharacters===undefined?timed:afterCaptionCharacters;
  if(starts&&index!==timed)return {problem:'字数与逐字时码不一致，请按时码分界。'};
  const captions=corrected===undefined?script:splitCaptionText(corrected,index);
  if(!captions)return {problem:'请分别核对台词与校对字幕的前段字数。'};
  return {script,captions,index};
}

function separateSettings(subtitles,ids,words,rightStart) {
  if(!subtitles)return;
  const [key,added]=ids;
  const corrections={...subtitles.corrections};
  for(const [i,id] of ids.entries()){
    if(words.script[i]===words.captions[i])delete corrections[id];
    else corrections[id]=words.captions[i];
  }
  const result={...subtitles,corrections};
  for(const field of ['characterMs','characterEndMs']){
    const values=subtitles[field]?.[key];
    if(values)result[field]={...subtitles[field],[key]:values.slice(0,words.index),
      [added]:values.slice(words.index).map(ms=>ms-rightStart)};
  }
  return result;
}

// The host chooses the new key. Neither a file reference nor replacement
// text can enter this operation. The editor can use a local preview key.
export function separateDialogue(file,subtitles,input,added) {
  const line=file.dialogue;
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!fields.has(k))||
      input.key!==file.slot||input.slot!==line.slot||typeof input.targetSlot!=='string'||!input.targetSlot||
      !Number.isSafeInteger(input.offsetFrames)||input.offsetFrames<0||file.slot===added)
    return {problem:'请核对源对白、目标镜头和非负整数起点帧。'};
  const cut=clipsAt(line,input.atMs);
  if(!cut.left)return cut;
  const words=separateText(line,subtitles,input,cut);
  if(!words.script)return words;
  const [first,last]=words.script;
  const left={...file,dialogue:{...line,text:first,clip:cut.left}};
  const right={...file,slot:added,dialogue:{...line,text:last,clip:cut.right,
    slot:input.targetSlot,offsetFrames:input.offsetFrames}};
  return {left,right,subtitles:separateSettings(subtitles,[file.slot,added],words,cut.rightStart),
    replacedGapMs:cut.replacedGapMs};
}
