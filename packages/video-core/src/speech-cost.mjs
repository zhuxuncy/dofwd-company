// The public tariff never includes a secret or an account identifier. The
// operator supplies the contracted rates. Use integer micro-USD throughout.
export const cloudProvider='azure';
export const cloudModel='azure-neural';
export const recognitionModel='azure-fast-2025-10-15';
// A local OpenAI-compatible server may already advertise "tts-1". Keep
// cloud choices unambiguous and require explicit approval for these IDs.
export const isOpenAiVoice=model=>model==='openai-tts-1'||model==='openai-tts-1-hd';
export const isMiniMaxVoice=model=>model==='minimax-speech-2.8-hd'||model==='minimax-speech-2.8-turbo';
export const cloudSynthesis=model=>isOpenAiVoice(model)||isMiniMaxVoice(model)||model===cloudModel;
export const miniMaxSpeechCharacters=9999;
// MiniMax HTTP T2A, VoiceSetting. Whisper is unavailable on Speech 2.8.
export const emotions=Object.freeze(['happy','sad','angry','fearful','disgusted','surprised','calm','fluent']);
export function validDelivery(value) {
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length>0&&
    Object.keys(value).every(name=>name==='speed'||name==='emotion')&&
    (value.speed===undefined||typeof value.speed==='number'&&value.speed>=0.5&&value.speed<=2)&&
    (value.emotion===undefined||emotions.includes(value.emotion));
}

// An explicit normal speed and automatic emotion have the same request
// identity as the provider defaults, including after a page reload.
export function speechDelivery(value) {
  const speed=value?.speed??1;
  if(speed===1&&!value?.emotion)return;
  return {...(speed!==1&&{speed}),...(value?.emotion&&{emotion:value.emotion})};
}
export const openAiSpeechCharacters=4096;
export const fastAudioBytes=250_000_000;
const characterLimit=model=>isMiniMaxVoice(model)?miniMaxSpeechCharacters:isOpenAiVoice(model)?openAiSpeechCharacters:Infinity;
export function exceedsSpeechLimit(model,source) {
  const limit=characterLimit(model);
  if(typeof source!=='string'||source.length<=limit)return false;
  return Array.from(source.trim()).length>limit;
}
const positive=n=>Number.isSafeInteger(n)&&n>0;

export function validOpenAiTariff(tariff) {
  return isOpenAiVoice(tariff?.model)&&validCharacterTariff(tariff);
}

export function validCharacterTariff(tariff) {
  return !!tariff&&typeof tariff==='object'&&Object.keys(tariff).length===3&&(isOpenAiVoice(tariff.model)||isMiniMaxVoice(tariff.model))&&
    typeof tariff.resource==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(tariff.resource)&&positive(tariff.ttsMicrosPerMillion);
}

export function validTariff(tariff) {
  if(!tariff||typeof tariff!=='object'||Object.keys(tariff).length!==4)return false;
  const {resource,locale,ttsMicrosPerMillion,asrMicrosPerHour}=tariff;
  return typeof resource==='string'&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(resource)&&
    typeof locale==='string'&&/^[a-z]{2,3}-[A-Z]{2}$/.test(locale)&&
    positive(ttsMicrosPerMillion)&&positive(asrMicrosPerHour);
}

// Microsoft Speech and MiniMax price Chinese characters as two units.
// OpenAI counts one per code point. Include internal spaces and punctuation.
const doubleHan=chars=>chars.reduce((total,c)=>total+(/\p{Script=Han}/u.test(c)?2:1),0);
export function speechQuote(tariff,source) {
  if(validCharacterTariff(tariff)){
    if(typeof source!=='string')return;
    const chars=Array.from(source.trim());
    if(!chars.length||chars.length>characterLimit(tariff.model))return;
    const units=isMiniMaxVoice(tariff.model)?doubleHan(chars):chars.length;
    const {model,resource,ttsMicrosPerMillion:rate}=tariff;
    const estimatedMicros=Number((BigInt(units)*BigInt(rate)+999999n)/1000000n);
    if(positive(estimatedMicros))return {model,resource,units,rate,estimatedMicros};
    return;
  }
  if(!validTariff(tariff))return;
  const synthesis=typeof source==='string';
  const units=synthesis ? doubleHan(Array.from(source.trim()))
    : Math.ceil(source*1000);
  if(!positive(units))return;
  const {resource,locale,ttsMicrosPerMillion,asrMicrosPerHour}=tariff;
  const rate=synthesis?ttsMicrosPerMillion:asrMicrosPerHour;
  const divisor=synthesis?1000000n:3600000n;
  const estimatedMicros=Number((BigInt(units)*BigInt(rate)+divisor-1n)/divisor);
  if(!positive(estimatedMicros))return;
  return {model:synthesis?cloudModel:recognitionModel,resource,locale,units,rate,estimatedMicros};
}
