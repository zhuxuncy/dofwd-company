import { resolve } from "node:path";
import { artifact, digest, publish, snapshot, withWorkspace, type Artifact, type Media, type Workspace } from "./artifacts.ts";
import { planVideo, type Planning, type Plan, type Shot } from "./director.ts";
import { assemble, checkOriginalSound, checkMusic, renderMix, renderShot, renderSound } from "./encoder.ts";
import { generateMedia, selectModels, type Catalog, type Progress } from "./generation.ts";
import { layVoice, narrate, subtitles, type Speech } from "./speech.ts";
import { dialogueTrack, layDialogue, originalSubtitles } from "./dialogue.ts";
import { applyTimeline, type Timeline } from "./timeline.ts";
import { inspectMovies, layMovieSound } from "./source-video.ts";
import { bindLayers } from "./video-layers.ts";

export { planVideo, ProductionError, type Director, type Plan, type Shot, type ModelChoices } from "./director.ts";
export type { MediaModel, Catalog, Progress } from "./generation.ts";
export { macSpeech, macVoices, type Speech } from "./speech.ts";
export { pcmRate } from "./encoder.ts";

export type Production = Planning & {
  timeline?: Timeline;
  materials?: Record<string,string>;
  projectDir: string;
  workDir: string;
  catalog?: Catalog;
  speech?: Speech;
  onProgress?: (event: Progress) => void;
};

async function sources(work: Workspace, dir: string, plan: Plan) {
  const byName = new Map<string, Media>();
  for (const { id, file } of plan.shots) {
    work.signal?.throwIfAborted();
    if (file && !byName.has(file)) byName.set(file, await snapshot(dir, work.temp, file, id));
  }
  const audio = plan.audio ? await snapshot(dir, work.temp, plan.audio, "audio") : undefined;
  if (audio) await checkOriginalSound(work, plan.frames, audio);
  return { byName, audio };
}

async function makeFilm(work: Workspace, plan: Plan, options: Production) {
  const models = selectModels(plan, options.catalog);
  const files = await sources(work, options.projectDir, plan);
  const selected = (shot: Shot) => shot.file ? files.byName.get(shot.file) : undefined;
  const layers = bindLayers(plan, options.timeline?.layers, selected);
  const movieSound = await inspectMovies(work, plan, selected);
  const music=options.materials?.music ? await snapshot(options.projectDir,work.temp,options.materials.music,"music") : undefined;
  const musicSamples=music?await checkMusic(work,music,plan.frames,options.timeline?.mix):undefined;
  const dialogue=await dialogueTrack(work,plan,options);
  const progress: Progress[] = [];
  const report = (event: Progress) => {
    work.signal?.throwIfAborted();
    progress.push(event);
    options.onProgress?.({ ...event });
    work.signal?.throwIfAborted();
  };
  const voice = options.speech && await narrate(work, plan, options.speech, report);
  const voiceKey = voice?.map((clip, i) => [clip.sha256, plan.shots[i].frames]);
  const video: Artifact[] = [];
  for (const shot of plan.shots) {
    const media = shot.file ? files.byName.get(shot.file) :
      await generateMedia({ work, plan, report }, shot, models.get(shot.id)!);
    const source = media ? [media.demuxer, media.sha256] : ["text", shot.text];
    // Version 2 uses the same no-B-frame encoding for every cut, including untrimmed shots.
    const recipe: unknown[] = ["picture-v2", plan.format, plan.fps, shot.frames, source, shot.trim, ...(shot.fade ? [shot.fade] : [])];
    const overlays = layers.get(shot.id);
    if (overlays) recipe.push(["layers-v1", overlays.map(({ layer, media: m }) => [layer, m.demuxer, m.sha256])]);
    const clip = await artifact(work, recipe, ".mp4", out => renderShot(work, plan, { ...shot, overlays }, media, out));
    report({ step: shot.id, sha256: clip.sha256, reused: clip.reused });
    video.push(clip);
  }
  const mix=options.timeline?.mix;
  const originalKey = movieSound?.key ?? files.audio?.sha256;
  const soundKey = mix ? ["mix-v4",originalKey,dialogue?.key,dialogue?.spans,music?.sha256,mix] : dialogue?.key ?? voiceKey ?? originalKey;
  const audio = await artifact(work, ["sound", plan.frames, plan.fps, soundKey], ".m4a", async out => {
    const original = movieSound ? await layMovieSound(work, plan.frames, movieSound.cuts) : files.audio;
    const source = dialogue ? await layDialogue(work,plan,dialogue) : voice ? await layVoice(work, plan, voice) : original;
    if (mix) return renderMix(work,plan.frames,{original,music,musicSamples,dialogue:dialogue?source:undefined,spans:dialogue?.spans,mix},out);
    await renderSound(work, plan.frames, source, out);
  });
  report({ step: "audio", sha256: audio.sha256, reused: audio.reused });
  const original=options.timeline?.originalCaptions;
  const style=options.timeline?.captionStyle;
  const captions=original?originalSubtitles(original,style):dialogue?.captions;
  const recipe=["film",video.map(v=>v.sha256),audio.sha256,...(captions?[digest(captions)]:[]),...(style?[style]:[])];
  const film = await artifact(work, recipe, ".mp4",out=>assemble(work,plan,{video,audio,captions,style},out));
  report({ step: "film", sha256: film.sha256, reused: film.reused });
  return { film, progress };
}

export async function produceVideo(input: unknown, options: Production) {
  const original = await planVideo(input, options);
  const cut=options.timeline===undefined?undefined:applyTimeline(original,options.timeline);
  const plan=cut?.plan??original;
  return withWorkspace(resolve(options.workDir), options.signal, async work => {
    const { film, progress } = await makeFilm(work, plan, {...options,timeline:cut?.timeline});
    const components = progress.map(({ step, sha256, model }) => ({ step, sha256, model }));
    const version = digest({ plan, components });
    const modelCalls = plan.modelCalls + progress.filter(p => p.model && !p.reused).length;
    const usage = { modelCalls, modelCost: modelCalls === 0 ? 0 : null };
    const manifest = { version, plan, components, usage };
    const captions = plan.narration ? await publish(work, version + ".srt", subtitles(plan)) : undefined;
    const receipt = await publish(work, digest({ version, progress }) + ".json",
      JSON.stringify({ ...manifest, progress }, null, 2) + "\n");
    return { ...manifest, receipt, progress, captions, output: film.path };
  });
}
