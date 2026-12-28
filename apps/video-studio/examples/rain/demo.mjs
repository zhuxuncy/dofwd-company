import { spawn } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { artifact, digest, withWorkspace } from "../../src/artifacts.ts";
import { fps } from "../../src/director.ts";
import { produceVideo } from "../../src/service.ts";
import { frame } from "./animation.mjs";
import { soundtrack } from "./sound.mjs";

const repo = resolve(import.meta.dirname, "../../../..");
const root = join(repo, ".local/video-studio/rain");
const assets = join(root, "assets");
const exportDir = join(repo, "output/video");
const seconds = [6, 7, 7];
const script = [
  "公交车开走了，小岚还站在雨里。",
  "小岚把黄伞留在站台，转身跑进雨里。",
  "下一班车到站时，伞下多了一双小雨靴。",
].join("\n");

async function animate(index, color, target) {
  const child=spawn("ffmpeg", ["-hide_banner","-loglevel","error","-nostdin",
    "-f","rawvideo","-pix_fmt","rgba","-s","1280x720","-r",String(fps),"-i","pipe:0",
    "-an","-c:v","libx264","-pix_fmt","yuv420p","-crf","14","-preset","veryfast",target],
    {stdio:["pipe","ignore","inherit"]});
  const done=new Promise((accept,reject)=>{
    child.on("error",reject);
    child.on("close",code=>code===0 ? accept() : reject(new Error("动画素材制作失败。")));
  });
  async function *frames() {
    for (let i=0;i<seconds[index]*fps;i++)
      yield frame(index,i/fps,seconds[index],color).pixels;
  }
  await Promise.all([done,pipeline(frames(),child.stdin)]);
}

async function revision(names) {
  return digest(await Promise.all(names.map(name=>readFile(join(import.meta.dirname,name),"utf8"))));
}

async function prepare(work) {
  const version = await revision(["animation.mjs","action.mjs","street.mjs"]);
  const pictures=[];
  for (const [i, duration] of seconds.entries()) {
    const color=i === 2 ? "#308ed9" : null;
    const result=await artifact(work,[version,i,duration,fps,color],".mp4",path=>animate(i,color,path));
    pictures.push(basename(result.path));
  }
  const audioVersion=await revision(["sound.mjs"]);
  const total=seconds.reduce((a,b)=>a+b);
  const audio=await artifact(work,[audioVersion,total],".wav",path=>writeFile(path,soundtrack(total)));
  const red="#ed4c2e";
  const changed=await artifact(work,[version,2,seconds[2],fps,red],".mp4",path=>animate(2,red,path));
  return {pictures, red:basename(changed.path), audio:basename(audio.path)};
}

const sources=await withWorkspace(assets,undefined,prepare);
await mkdir(exportDir,{recursive:true});
for (const color of ["蓝","红"]) {
  const files=[...sources.pictures];
  if (color==="红") files[2]=sources.red;
  const shots=Object.fromEntries(files.map((file,i)=>["S0"+(i+1),{file, seconds:seconds[i]}]));
  const result=await produceVideo({script,shots,audio:sources.audio},{
    projectDir: assets, workDir:join(root,"renders"),
    onProgress:({step,reused})=>console.log(color+"靴",step,reused?"复用":"已制作"),
  });
  const filename="雨中的黄伞-"+color+"靴-"+result.version.slice(0,8);
  await copyFile(result.output,join(exportDir,filename+".mp4"));
  await copyFile(result.receipt,join(exportDir,filename+".json"));
  console.log("成片",join(exportDir,filename+".mp4"));
}
