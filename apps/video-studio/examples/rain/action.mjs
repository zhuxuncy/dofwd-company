import { at, group, ease, line, oval, path, rect } from "./street.mjs";

function boot(x,y,c) {
  return group(at(x,y), path("M-13 -73H18V-21Q39 -20 41 -6L38 -2H-15Z",c)+
    rect(-17,-75,38,10,"#fff1bc",2)+line("M13 -60V-24Q14 -17 24 -16","#ffe5a2",3)+
    rect(-16,-7,58,7,"#112533",2)+oval(6,-45,5,6,"#fbe9a1"));
}

export function boots(color) {
  return group(at(222,0),oval(0,0,96,9,"#162932")+boot(-37,-4,color)+boot(16,0,color));
}

function umbrella(x,y,angle) {
  return group(at(x,y)+` rotate(${angle})`,
    line("M0 -204V13Q0 37 -16 33Q-27 30 -25 19","#302b27",6)+
    line("M2 -196V14","#efb749",2)+
    path("M-164 -93Q-125 -113 -91 -97Q-41 -119 0 -98Q44 -118 89 -96Q126 -114 164 -93Q139 -203 0 -205Q-138 -202 -164 -93Z","url(#gold)")+
    path("M0 -204Q-71 -185 -91 -97Q-123 -112 -164 -93Q-133 -201 0 -204Z","#e99425")+
    path("M0 -204Q72 -180 89 -96Q128 -113 164 -93Q129 -197 0 -204Z","#e58824")+
    path("M0 -204Q81 -183 89 -96Q44 -116 0 -98Z","#ffb62b")+
    line("M-164 -95Q-138 -202 0 -205Q139 -202 164 -94","#fff4ab",3)+
    line("M0 -212V-205","#372f28",5)+line("M-95 -168Q-60 -190 -17 -192","#ffe28b",4));
}

function leg(stride,side) {
  const x = side*stride, y = -6 * Math.abs(stride/42) + Math.min(0,x/3);
  return group(at(0,0),line(`M0 -94L${x*.5+8} -53 L${x} ${y-8}`,"#152633",15)+
    group(at(x,y),path("M-8 -24H9V-12L23 -6V-2H-8Z","#833c31")+rect(-9,-4,34,4,"#12212c")));
}

// Distinct hip, knees, shoulder and wrist positions keep the grip attached as the umbrella is lowered.
function traveler(x,jog,direction,t,handX,handY) {
  const stride = Math.sin(t)*jog;
  const sway = Math.sin(t*.7);
  const scarf = `M-8 -183Q-52 ${ -187+6*sway} -88 ${-157+9*sway}L-75 ${-146+9*sway}Q-44 -171 -4 -162Z`;
  const reach = handX === undefined ? -stride : (handX-x)*direction;
  const armY = handY ?? (-102+stride*.55);
  return group(`translate(${x} 0) scale(${direction} 1)`,
    oval(0,0,53,6,"#112a36")+leg(stride,1)+leg(stride,-1)+
    path(scarf,"#e15d38")+
    path("M-13 -178Q-32 -161 -32 -139L-46 -72Q-5 -60 34 -74L24 -142Q25 -172 13 -179Z","url(#coat)")+
    line("M17 -145L29 -81","#608082",2)+
    line("M8 -175L-26 -111","#b57844",6)+
    rect(-43,-117,46,43,"#9f502d",7)+path("M-43 -111H3L0 -93H-40Z","#d67a37")+
    oval(-18,-91,3,3,"#efb65b")+
    oval(3,-203,24,29,"#ebac77")+
    path("M-34 -176Q-40 -238 -5 -239Q24 -240 29 -211Q9 -215 1 -221L-6 -196Q-7 -179 -23 -174Z","#0b2130")+
    path("M-24 -224Q-49 -235 -55 -209Q-56 -190 -68 -189Q-37 -181 -35 -213Z","#102430")+
    oval(16,-201,2.1,3.2,"#152634")+rect(-26,-185,51,19,"#d84f2f",9)+
    line(`M-2 -157L${reach*.48+2} ${armY+12}L${reach} ${armY}`,"#345766",20)+
    oval(reach,armY,9,8,"#fac694"));
}

export function action(index,t) {
  if (index === 2) return umbrella(240,-38,-7);
  const walk = index === 1 ? ease(t/2.7) : 0;
  const lower = index === 1 ? ease((t-2.65)/1.3) : 0;
  const flee = index === 1 ? ease((t-4.45)/2.45) : 0;
  const x = -237 + 398*walk - 29*lower - 816*flee;
  const handX = -162 + 398*walk + 4*lower;
  const height = -153 + lower*115;
  const released = index === 1 && t>=4.25;
  const handY = height-93*lower;
  const stride = flee ? 49 : 34*Math.sin(Math.PI*walk);
  const person = traveler(x,stride,released ? -1:1,t*(flee ? 14 : 10),
    released ? undefined : handX, released ? undefined : handY);
  return person + umbrella(handX,height,-7*lower+Math.sin(t*2)*2*(1-lower));
}
