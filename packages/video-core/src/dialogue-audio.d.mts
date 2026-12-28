export type AudioPart={atMs:number;gapMs:number;percent:number};
export function retainedRange(durationSeconds:number,clip?:DialogueClip):{from:number;to:number};
export type DialogueClip={range?:{fromMs:number;toMs?:number};parts?:AudioPart[];trimStartMs:number;trimEndMs:number;fadeInMs:number;fadeOutMs:number};
export const originalClip:Readonly<DialogueClip>;
export function playbackSeconds(line:{durationSeconds:number;clip?:DialogueClip}):number;
export function clipProblem(durationSeconds:number,clip:unknown):string;
export const maxBinaryPreviewBytes:number;
export const sampleRateCeiling:48000;
export function pcmLayout(bytes:Uint8Array):{rate:number;stride:number;start:number;frames:number};
export function waveDurationMs(durationSeconds:number):number;
export type WaveRange={startMs:number;endMs:number};
export function validWaveRange(range:unknown,durationSeconds:number):range is WaveRange;
export function waveformPeaks(bytes:Uint8Array,range?:WaveRange):number[];

type MusicTiming={musicStartMs?:number;musicEndMs?:number;musicOffsetMs?:number;musicFadeInMs?:number;musicFadeOutMs?:number};
export function musicWindow(mix:MusicTiming,filmMs:number,sourceMs?:number):{
  start:number;offset:number;duration:number;fadeIn:number;fadeOut:number;problem?:string;
};
export function musicGain(window:ReturnType<typeof musicWindow>,filmMs:number):number;


export type DialogueAnchor='previous'|'next'|'shotStart'|'shotEnd';
type AlignedFile={slot:string;dialogue:{slot:string;durationSeconds:number;offsetFrames:number;clip?:DialogueClip}};
export function dialogueAnchors(files:AlignedFile[],lengths:Map<string,number>,fps:number):
  Map<string,Partial<Record<DialogueAnchor,number>>>;
export function musicAnchor(startFrame:number,fps:number):number;

export type GainPoint={atMs:number;percent:number};
export const gainTracks:readonly ['original','dialogue','music'];
export type GainTrack=typeof gainTracks[number];
export type GainCurves=Partial<Record<GainTrack,GainPoint[]>>;
export function gainProblem(curves:unknown,untilMs:number):string;
export function gainAt(points:GainPoint[]|undefined,ms:number):number;
export function partsProblem(durationSeconds:number,clip:DialogueClip):string;
export function partRanges(durationSeconds:number,clip?:DialogueClip):{from:number;to:number;percent:number;start:number;end:number}[];
export type DialogueLayout={align:'start'|'end';gapFrames:number;paddingFrames:number};
export function layoutDialogue(files:AlignedFile[],lengths:Map<string,number>,fps:number,layout:unknown):
  {problem:string;slot?:string;offsets?:undefined}|{problem?:undefined;slot?:undefined;offsets:Map<string,number>};

export type GroupMove={keys:string[];targetSlot:string;offsetFrames:number;snap?:boolean};
type Placement={key:string;slot:string;targetSlot:string;offsetFrames:number};
type ShotClip={shotId:string;inFrame:number;outFrame:number};
export function shiftDialogue(files:AlignedFile[],shots:{slot:string;start:number;end:number}[],fps:number,move:unknown,mode?:'move'|'copy'):
  {positions:Placement[];problem?:undefined}|{positions?:undefined;problem:string};
export function fitDialogue(files:AlignedFile[],shots:{slot:string;id:string;frames:number}[],clips:ShotClip[],options:{fps:number;tailFrames:unknown;allowUnchanged?:boolean}):
  {clips:ShotClip[];problem?:undefined}|{clips?:undefined;problem:string;slot?:string};
