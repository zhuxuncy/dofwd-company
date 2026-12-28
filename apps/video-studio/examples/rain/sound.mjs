// Original score and ambience. All channels are synthesized locally from deterministic noise and oscillators.
const rate = 48000;
const tau = Math.PI * 2;
const bellNotes = [
  [.55,50],[1.52,57],[2.7,64],[3.5,66],[4.3,69],[5.1,64],
  [6.2,47],[6.75,54],[7.4,59],[8.4,62],[9.45,66],[10.1,71],
  [11.5,43],[12.1,50],[12.7,57],[13.3,62],[14.2,64],[15.4,57],
  [16.7,50],[17.04,57],[17.35,66],[17.8,69],[18.15,76],[18.62,74],
];

function score(samples) {
  const mix = new Float32Array(samples);
  for (const [when, midi] of bellNotes) {
    const start = Math.round(when*rate);
    const omega = tau * 440 * 2 ** ((midi-69)/12);
    for (let i=start; i<Math.min(start+rate*4,samples); i++) {
      const t=(i-start)/rate, phase=t*omega;
      const env = .125 * (1-Math.exp(-t*120)) * Math.exp(-t*(midi>62 ? 1.95:1.25));
      const keys = Math.sin(phase)+.35*Math.sin(phase*1.002)+.22*Math.sin(phase*2.004);
      const tap = Math.exp(-t*9)*.34*Math.sin(phase*3.02);
      mix[i]+=env*(keys+tap);
    }
  }
  return mix;
}

function writeHeader(wav) {
  wav.write("RIFF",0);
  wav.writeUInt32LE(wav.length-8,4);
  wav.write("WAVEfmt ",8);
  wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);
  wav.writeUInt16LE(2,22);
  wav.writeUInt32LE(rate,24);
  wav.writeUInt32LE(rate*4,28);
  wav.writeUInt16LE(4,32);
  wav.writeUInt16LE(16,34);
  wav.write("data",36);
  wav.writeUInt32LE(wav.length-44,40);
}

export function soundtrack(seconds) {
  const samples = rate*seconds;
  const wav = Buffer.alloc(44+samples*4);
  writeHeader(wav);
  const music = score(samples);
  for (let ch=0; ch<2; ch++) {
    let state=1083+ch, rain=0, road=0, phase=0;
    for (let i=0; i<samples; i++) {
      const t=i/rate, pass=Math.exp(-(((t-15.9+ch*.35)/1.4)**2))+.8*Math.exp(-((t/2.4)**2));
      state=(Math.imul(1664525,state)+1013904223)>>>0;
      const noise=state/2147483648-1;
      rain+=(noise-rain)*.34;
      road+=(noise-road)*.033;
      phase+=tau*(t<7 ? 68-3*t : 75-13*Math.tanh(t-15.8))/rate;
      const engine=pass*(road*.38+.08*Math.sin(phase)+.029*Math.sin(phase*2.03));
      const feet=(t>=6.17&&t<=8.5) ? (t-6.17)%.4 : (t>10.7&&t<12.4) ? (t-10.7)%.235 : 2;
      const splash=Math.exp(-feet*22)*(.22*rain+.084*Math.sin(550*feet));
      const ambience=rain*(.095-.048*Math.max(0,t-17)/3)+road*.12+engine+splash;
      const echo=(music[i-9000-ch*3209]??0)*.24+(music[i-21000+ch*5307]??0)*.13;
      const fade=Math.min(1,t*2.7,(seconds-t)/1.05);
      const value=Math.tanh(music[i]+echo+ambience)*fade;
      wav.writeInt16LE(Math.round(32760*value),44+4*i+2*ch);
    }
  }
  return wav;
}
