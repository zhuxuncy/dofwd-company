export function suggestedChineseCharacters(durationSeconds: number): number;
export const verbatimNarrationPrefix: string;

export function subtitleTiming(seconds:number,durationSeconds:number):{start:number;end:number};
export function subtitleTimestamp(ms:number):string;
export function serializeSubtitles(cues:{start:number;end:number;text:string}[]):string;

export type CaptionCue={start:number;end:number;text:string};
export function validCaptionCues(cues:unknown,untilMs:number):cues is CaptionCue[];


export type CaptionStyle={motion?:'line'|'fade';keyword?:string;position:'top'|'bottom';size:'small'|'medium'|'large';color:'white'|'gold'|'mint'};
type CaptionSettings={enabled:boolean;style?:CaptionStyle;original?:CaptionCue[];corrections:Record<string,string>};
type CaptionFiles={slot:string;dialogue?:{text:string}}[];
export function captionKeywordProblem(subtitles:CaptionSettings|undefined,files:CaptionFiles):string;
export function retainedCaptions<T extends CaptionSettings|undefined>(subtitles:T,files:CaptionFiles):T;
export function validCaptionStyle(style:unknown):style is CaptionStyle;


export function splitCaptionText(text:string,count:number):[string,string]|undefined;
export function captionUnits(text:string):string[];
export function evenCaptionMs(text:string,durationMs:number):number[];
export function validCharacterMs(text:string,times:unknown,durationMs:number,ends?:unknown):times is number[];
export function timedCaption(cue:CaptionCue,times?:number[],ends?:number[]):CaptionCue[];

export type CharacterAlignment={characterMs:number[];characterEndMs:number[];estimated:boolean};
type Recording={durationSeconds:number;clip?:import('./dialogue-audio.mjs').DialogueClip};
type CaptionSource={slot:string;dialogue?:Recording};
type CharacterTimes={characterMs?:Record<string,number[]>;characterEndMs?:Record<string,number[]>};
export function retimeCaptions<T extends CharacterTimes|undefined>(subtitles:T,previous:CaptionSource[],files:CaptionSource[]):{subtitles:T;problem?:string};
export function alignTranscript(text:string,words:unknown,line:Recording):CharacterAlignment|undefined;
