const seq = (length, draw) => Array.from({ length }, (_, i) => draw(i)).join("");
const noise = i => (Math.sin(i * 927.32 + 8) * 9854.733) % 1 + 1;
const rand = i => noise(i) % 1;
export const ease = n => (n = Math.min(1, Math.max(0, n)), n * n * (3 - 2 * n));
export const rect = (x,y,w,h,c,r=0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}"/>`;
export const path = (d,c) => `<path d="${d}" fill="${c}"/>`;
export const oval = (x,y,rx,ry,c) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${c}"/>`;
export const line = (d,c,w) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round"/>`;
export const group = (transform,body,opacity=1) => `<g transform="${transform}" opacity="${opacity}">${body}</g>`;
export const at = (x,y,s=1) => `translate(${x},${y}) scale(${s})`;
const grad = (id,...colors) => `<linearGradient id="${id}" x2="0%" y2="100%">${colors.map((c,i) =>
  `<stop offset="${i/(colors.length-1)}" stop-color="${c}"/>`).join("")}</linearGradient>`;
const glow = (id,c) => `<radialGradient id="${id}"><stop stop-color="${c}" stop-opacity=".88"/>
  <stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>`;

export const defs = `<defs>${grad("sky","#133445","#377481","#dcab88")}
  ${grad("ground","#1a3a47","#366570","#152e40")}
  ${grad("glass","#2b4654","#65807c","#bb8c65")}
  ${grad("gold","#fff192","#ffc139","#f78d24")}
  ${grad("coat","#33505c","#163049")}
  ${glow("light","#ffce73")}${glow("white","#fff3bc")}${glow("tail","#ff7042")}
  </defs>`;

const skyline = seq(36, i => {
  const h = 42+151*rand(i*8);
  return group(at(-85+i*43,424-h), rect(0,0,42+32*rand(i*14),h,"#305664")+
    rect(12,-13,20,23,"#305664")+seq(8,j => rect(7+12*(j%3),12+15*Math.floor(j/3),7,9,
      rand(i*20+j)>.64 ? "#efbc7d":"#3d6670")));
});
const distant = seq(36, i => {
  const x=rand(i)*1530-120, y=362+rand(i+133)*70;
  return oval(x,y,24,24,"url(#light)")+oval(x,y,4,4,"#ffdc9c");
});
const reflections = seq(90, i => {
  const x=rand(i*6)*1600-180, y=rand(i+111)*261+458;
  return rect(x,y,rand(i+5)*100,rand(i+56)*4,"#8dcacc",2);
});

export function street(t,pan,lights) {
  return rect(0,0,1280,720,"url(#sky)")+oval(344,270,478,346,"url(#light)")+
    path("M0 299Q115 183 260 239T556 246T960 188Q1111 118 1280 143V448H0Z","#527678")+
    group(at(pan,0),skyline,.68)+
    path("M0 360L163 320L328 371L491 356L785 369L967 331L1280 358V460H0Z","#224652")+
    rect(0,402,1280,65,"#193846")+group(at(pan*2,0),distant,.72)+
    rect(0,451,1280,300,"url(#ground)")+rect(0,460,1280,4,"#61827f")+
    rect(0,564,1280,12,"#102b3c")+rect(0,575,1280,2,"#bca88b")+
    oval(800,533,595,74,"url(#light)")+
    group(at(pan*2,0),reflections,.18)+
    group(at(pan,0),line("M-100 32Q460 223 1390 -25 M-100 53Q680 192 1390 -48","#183544",3)+
      line("M157 444V67M128 67H188","#173447",8)+line("M157 164L177 112L200 105","#163446",6)+
      rect(191,103,40,9,"#ffcf8d",4)+oval(211,113,78,61,"url(#light)"))+
    (lights < -660 || lights > 1940 ? "" :
      group(at(lights,0),oval(0,423,660,326,"url(#white)")+oval(0,597,339,128,"url(#light)"),.68))+
    group(at(0,0),seq(17,i => {
      const a=(t*.95+rand(i+547))%1;
      return group(at(1280*rand(10*i),580+140*rand(i+43)),`<ellipse rx="${a*46+1}" ry="${a*6}" fill="none" stroke="#bce3dc" stroke-width="1.7"/>`,.65*(1-a));
    }));
}

const windows = seq(7,i => group(at(19+i*138,-235),
  rect(0,0,127,118,"url(#glass)",5)+rect(0,28,127,5,"#1d3842")+
  path("M14 110V84Q14 70 25 70H40V102H58V87Q58 73 65 70A16 16 0 1 1 88 68Q99 73 99 109V115H14Z","#2d464e")+
  path("M60 0H82L33 118H10Z","#ffffff16")+rect(12,2,104,4,"#ffe2aa",2)));

export function bus(x,y,scale) {
  const wheels= [134,834].map(cx => group(at(cx,-42),
    oval(0,0,54,54,"#0d1d2b")+oval(0,0,30,30,"#45616a")+oval(0,0,22,22,"#1c3545")+
    group(`rotate(${x*1.1})`,line("M0 -17V17M-17 0H17","#789296",6)))).join("");
  return group(at(x,y,scale),
    oval(515,2,559,24,"#0c2030")+
    rect(0,-276,1000,246,"#143545",17)+rect(75,-287,680,13,"#163948",2)+
    rect(0,-266,998,22,"#417071",5)+rect(0,-106,1000,65,"#a64330")+
    rect(0,-101,1000,9,"#ffc276")+rect(0,-87,1000,3,"#ffd499")+
    windows+wheels+rect(972,-116,24,33,"#ff8652",4)+rect(984,-113,14,21,"#ffeab1",3)+
    oval(996,-100,81,95,"url(#tail)")+oval(990,36,102,64,"url(#tail)"));
}

export function shelter() {
  const legs = [-315,334].map(x=>rect(x,-400,19,400,"#112b39")+rect(x+16,-400,3,398,"#a7946f")).join("");
  const seat = [-176,62].map(x=>line(`M${x} 0l13 -77h19l9 77`,"#192d34",10)).join("");
  return oval(0,0,414,29,"#1b3440")+
    group(at(0,0),rect(-296,-345,630,295,"#9fb8ab"),.16)+
    legs+rect(-345,-379,718,19,"#122d3a")+
    path("M-404 -384L-366 -417H380L416 -384Z","#0e2735")+
    rect(-404,-386,820,5,"#89a59b")+rect(-344,-363,673,6,"#fff6c2")+
    oval(0,-357,535,132,"url(#light)")+
    rect(-285,-303,90,118,"#c6bb91",3)+rect(-278,-293,76,19,"#bc5632")+
    seq(7,i=>rect(-274,-259+i*10,35+rand(i)*30,4,"#7f8473"))+
    rect(226,-355,89,72,"#1c3941",2)+rect(231,-351,79,63,"#d08c4b",2)+
    line("M246 -334L254 -341V-302 M271 -341H295L276 -302","#fff5c8",6)+
    seat+rect(-195,-142,282,28,"#71392f",4)+rect(-195,-142,282,7,"#e39c5c")+
    rect(-199,-89,289,21,"#633c34",4)+rect(-199,-89,289,7,"#e29355");
}

export function rain(t,count,layer) {
  const opacity = layer === 1 ? .38 : .18;
  const drops = seq(count,i=>{
    const v=(t*(.81+rand(i)*.5)*layer+rand(i+3482))%1;
    const x=Math.round((rand(i+144)*1440+1440-v*164)%1440), y=Math.round(v*832-70);
    return `M${x} ${y}l${-3*layer} ${16*layer}`;
  });
  return group(at(0,0),line(drops,"#d0eeee",layer),opacity);
}
