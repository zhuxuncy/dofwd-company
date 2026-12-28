import type { GroupMove, DialogueClip, GainCurves } from './dialogue-audio.mjs';
import type { CaptionStyle, CaptionCue } from './narration.mjs';
type Clip={shotId:string;inFrame:number;outFrame:number};
type Line={slot:string;dialogue:{text:string;slot:string;offsetFrames:number;durationSeconds:number;clip?:DialogueClip}};
type Audio={mix?:{keyframes?:GainCurves};subtitles?:{enabled:boolean;corrections:Record<string,string>;
  characterMs?:Record<string,number[]>;characterEndMs?:Record<string,number[]>;original?:CaptionCue[];style?:CaptionStyle}};
type Project={files:{slot:string;dialogue?:Line['dialogue'];unavailable?:boolean}[];plan:{fps:number;shots:{id:string;slot:string;frames:number}[]};
  timeline?:{clips:Clip[]};audioSettings?:Audio};
export type Titles={preset:'clean'|'headline'|'mint';motion:'line'|'fade';keyword?:string};
export type SequencePlan={copy?:GroupMove;pace?:{maxGapFrames:number;tailFrames?:number};titles?:Titles};
export type SequenceReport={beforeFrames:number;afterFrames:number;copied:number;gapFrames:number;pauseMs:number;captionCount:number};
export function sequencePlan<P extends Project>(project:P,input:unknown,keyFor:(key:string)=>string):
  {files:P['files'];audioSettings:P['audioSettings'];clips:Clip[];report:SequenceReport;problem?:undefined}|
  {problem:string;slot?:string;files?:undefined};
export function selectedKeys(lines:Line[],shots:{slot:string;start:number;end:number}[],fps:number,range:unknown):string[]|undefined;
