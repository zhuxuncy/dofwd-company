import { Resvg } from "@resvg/resvg-js";
import { action, boots } from "./action.mjs";
import { at, bus, defs, ease, group, oval, rain, rect, shelter, street } from "./street.mjs";

const header = '<svg width="1280" height="720" xmlns="http://www.w3.org/2000/svg">';
const title = new Resvg(header + `<text x="218" y="222" font-family="Songti SC, Noto Serif CJK SC, serif"
  letter-spacing="10" font-size="69" fill="#122d3a">雨中的黄伞</text></svg>`)
  .toString().replace(/^[\s\S]*?<svg[^>]*>|<\/svg>/g,"");
const stop = shelter();
const camera = [
  t => at(865+16*t,543+9*t,.68+.065*t),
  t => at(610-76*t,574+13*t,1.18+.055*t),
  t => at(292-157*t,551+35*t,1.96+.28*t),
];

function scene(index,t,duration,bootsColor) {
  const p = t/duration;
  const time = [0,6,13][index]+t;
  const lights = index === 2 ? 1980-t*514 : 3300;
  const city = street(time,-p*14,lights)+rain(time,315,1);
  const rig = camera[index](p);
  const reveal = index===2 && t>2.5;
  const stage = group(rig,stop+action(index,t)+(reveal ? boots(bootsColor) : ""));
  let foreground = "";
  if (index === 0) {
    foreground = bus(-106-172*t-66*t*t,582,1.12)+
      group(at(0,0),title,ease((t-2.25)/.8)*(1-ease((t-4.8)/.7)));
  } else if (index === 2) {
    const x = 2780-1150*t;
    foreground = oval(x-66,475,515,288,"url(#white)") + bus(x,697,2.51);
  }
  const fade = index === 0 ? 1-ease(t/.72) : index === 2 ? ease((t-duration+.93)/.93) : 0;
  return header+defs+city+stage+foreground+rain(time,112,2)+
    group(at(0,0),rect(0,0,1280,720,"#071b29"),fade)+"</svg>";
}

export function frame(index,seconds,duration,color) {
  return new Resvg(scene(index,seconds,duration,color), { font: { loadSystemFonts: false } }).render();
}
