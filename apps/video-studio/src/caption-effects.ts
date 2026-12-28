import type { CaptionStyle } from "./timeline.ts";

type Cue={start:number;end:number;text:string};

// ASS clock units are centiseconds. Keep each event nonempty after rounding.
function stamp(ticks:number) {
  const pair=(n:number)=>String(Math.floor(n)%100).padStart(2,"0");
  return Math.floor(ticks/360000)+":"+pair(ticks/6000%60)+":"+pair(ticks/100%60)+"."+pair(ticks);
}

// Only the renderer writes override tags. The joiner prevents literal \N,
// \h and escaped backslashes from turning into subtitle instructions.
function literal(text:string) {
  return text.replaceAll("\\","\\\u2060").replace(/[{}]/gu,brace=>"\\"+brace).replace(/[\r\n]+/gu," ");
}

function emphasize(text:string,style:CaptionStyle) {
  const word=style.keyword;
  if(!word)return literal(text);
  const color=style.color==="gold"?"C7F68F":"5BDCFF";
  const focus="{\\b1\\1c&H"+color+"&}"+literal(word)+"{\\b0\\1c}";
  return text.split(word).map(literal).join(focus);
}

export function styledTrack(cues:Cue[],style:CaptionStyle) {
  const color={white:"FFFFFF",gold:"5BDCFF",mint:"C7F68F"}[style.color];
  const size={small:13,medium:17,large:22}[style.size];
  const align=style.position==="top"?8:2;
  const events=cues.map(({start,end,text})=>{
    const from=Math.round(start/10);
    const until=Math.max(from+1,Math.round(end/10));
    const span=Math.min(180,Math.floor((end-start)/3));
    const fade=style.motion==="fade"?"{\\fad("+span+","+span+")}":"";
    return "Dialogue: 0,"+stamp(from)+","+stamp(until)+",Default,,0,0,0,,"+fade+emphasize(text,style);
  });
  return [
    "[Script Info]","ScriptType: v4.00+","PlayResY: 288","ScaledBorderAndShadow: yes","WrapStyle: 0",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Default,Arial,"+size+",&H00"+color+",&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1.2,0,"+align+",15,15,18,1",
    "[Events]","Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",...events,"",
  ].join("\n");
}
