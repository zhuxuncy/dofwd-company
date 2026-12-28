import type { DialogueClip } from './dialogue-audio.mjs';

type Line={slot:string;dialogue:{text:string;slot:string;durationSeconds:number;offsetFrames:number;clip?:DialogueClip}};
type Captions={corrections:Record<string,string>;characterMs?:Record<string,number[]>;characterEndMs?:Record<string,number[]>};
export type Separation={slot:string;key:string;atMs:number;targetSlot:string;offsetFrames:number;
  afterCharacters?:number;afterCaptionCharacters?:number};
export function separateDialogue<F extends Line,S extends Captions|undefined>(file:F,subtitles:S,input:unknown,added:string):
  {problem:string;left?:undefined}|{problem?:undefined;left:F;right:F;subtitles:S;replacedGapMs:number};
